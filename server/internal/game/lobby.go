package game

import (
	"context"
	"encoding/json"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"arena/server/internal/sim"
)

const (
	maxRooms   = 40
	maxInRoom  = 60  // people who play and who watch
	maxMessage = 256 // bytes
	perSecond  = 90  // messages from one browser; an honest one sends 30
)

type Lobby struct {
	ctx     context.Context
	length  int // steps in a match
	mu      sync.Mutex
	rooms   []*Room
	counts  []int
	wg      sync.WaitGroup
	Archive *Archive
}

func NewLobby(ctx context.Context, archive *Archive, seconds int) *Lobby {
	if seconds <= 0 {
		seconds = sim.Length / sim.Rate
	}
	l := &Lobby{ctx: ctx, Archive: archive, length: seconds * sim.Rate}
	saved := archive.resumed()
	for left := len(saved); left > 0; {
		n := len(l.rooms) + 1
		r := saved[n]
		if r == nil {
			r = NewRoom(n, archive) // was empty, but the numbers are in the tickets
		} else {
			left--
		}
		l.open(r)
	}
	return l
}

// Wait returns when all matches are saved; cancel the context first.
func (l *Lobby) Wait() {
	l.mu.Lock() // no rooms are opened after this
	l.mu.Unlock()
	l.wg.Wait()
}

func (l *Lobby) open(r *Room) {
	r.length = l.length
	l.rooms, l.counts = append(l.rooms, r), append(l.counts, 0)
	l.wg.Go(func() { r.Run(l.ctx) })
}

// enter finds a room with a place to play. People gather in the first rooms,
// and those who come back go to the room that is on their ticket.
func (l *Lobby) enter(room int) (int, *Room) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.ctx.Err() != nil {
		return 0, nil
	}
	if room > 0 && room <= len(l.rooms) && l.counts[room-1] < maxInRoom {
		l.counts[room-1]++
		return room - 1, l.rooms[room-1]
	}
	for i, r := range l.rooms {
		if l.counts[i] < sim.Slots {
			l.counts[i]++
			return i, r
		}
	}
	if len(l.rooms) < maxRooms {
		r := NewRoom(len(l.rooms)+1, l.Archive)
		l.open(r)
		l.counts[r.number-1]++
		return r.number - 1, r
	}
	least := slices.Index(l.counts, slices.Min(l.counts))
	if l.counts[least] >= maxInRoom {
		return 0, nil
	}
	l.counts[least]++
	return least, l.rooms[least]
}

// Hold stops the clocks of all rooms until release is called.
func (l *Lobby) Hold() (release func()) {
	l.mu.Lock()
	defer l.mu.Unlock()
	wait := make(chan struct{})
	for _, r := range l.rooms {
		go func() { r.do <- func() { <-wait } }()
	}
	return func() { close(wait) }
}

func (l *Lobby) exit(i int) {
	l.mu.Lock()
	l.counts[i]--
	l.mu.Unlock()
}

func cleanName(s string) string {
	s = strings.TrimSpace(strings.Map(func(c rune) rune {
		if !unicode.IsPrint(c) {
			return -1
		}
		return c
	}, s))
	if s == "" {
		return "Без імені"
	}
	return string([]rune(s)[:min(16, len([]rune(s)))])
}

// Line is a connection with one browser. What closes it, ends its Read.
type Line interface {
	Read(context.Context) (text bool, data []byte, err error)
	Write(ctx context.Context, text bool, data []byte) error
	Close(status int, reason string)
}

// Statuses of a closed WebSocket.
const (
	tooFast   = 1008
	comeAgain = 1013
)

// Talk serves one browser until it goes away.
func (l *Lobby) Talk(ctx context.Context, conn Line) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	// The first message tells if the person has already been here. The ticket is
	// not in the address, so it does not get into logs.
	greeting, stop := context.WithTimeout(ctx, 10*time.Second)
	text, data, err := conn.Read(greeting)
	stop()
	if err != nil {
		return
	}
	var hello struct {
		T      string `json:"t"`
		Ticket string `json:"ticket"`
	}
	known := text && json.Unmarshal(data, &hello) == nil && hello.T == "hello"
	number, ticket, _ := strings.Cut(hello.Ticket, ".")
	wanted, _ := strconv.Atoi(number)
	n, room := l.enter(wanted)
	if room == nil {
		conn.Close(comeAgain, "full")
		return
	}
	defer l.exit(n)
	c := &Client{out: make(chan []byte, 60), slot: -1}
	room.do <- func() { room.add(c, ticket) }
	defer func() { room.do <- func() { room.drop(c) } }()

	go func() {
		defer cancel()
		window, count := time.Now(), 0
		for first := !known; ; first = false {
			if !first { // otherwise it is still in our hands
				var err error
				if text, data, err = conn.Read(ctx); err != nil {
					return
				}
			}
			if time.Since(window) > time.Second {
				window, count = time.Now(), 0
			}
			if count++; count > perSecond {
				conn.Close(tooFast, "too fast")
				return
			}
			if !text {
				if len(data) != 10 {
					return
				}
				in := input{le.Uint32(data), le.Uint32(data[4:]), data[8], data[9]}
				room.do <- func() {
					if c.slot >= 0 {
						c.queue = append(c.queue, in)
					}
				}
				continue
			}
			var m struct {
				T    string `json:"t"`
				Name string `json:"name"`
			}
			if json.Unmarshal(data, &m) != nil {
				return
			}
			switch m.T {
			case "join":
				room.do <- func() { room.sit(c, cleanName(m.Name)) }
			case "leave":
				room.do <- func() { room.stand(c) }
			case "ping":
				// Measures the way there and back.
				room.do <- func() { room.to(c, []byte(`{"t":"pong"}`)) }
			}
		}
	}()
	for {
		select {
		case <-ctx.Done():
			return
		case data, ok := <-c.out:
			if !ok {
				conn.Close(comeAgain, "again")
				return
			}
			limited, done := context.WithTimeout(ctx, 5*time.Second)
			err := conn.Write(limited, data[0] == '{', data)
			done()
			if err != nil {
				return
			}
		}
	}
}
