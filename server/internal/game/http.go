package game

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/coder/websocket"

	"arena/server/internal/sim"
	"arena/server/internal/web"
)

const (
	maxRooms  = 40
	maxInRoom = 60 // people who play and who watch
	perSecond = 90 // messages from one browser; an honest one sends 30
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

func (l *Lobby) exit(i int) {
	l.mu.Lock()
	l.counts[i]--
	l.mu.Unlock()
}

func (l *Lobby) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("ok")) })
	mux.HandleFunc("GET /api/live", l.live)
	mux.Handle("GET /api/matches", web.Handler(func(*http.Request) (int, any, error) {
		list := l.Archive.Last(12)
		if list == nil {
			list = []Header{}
		}
		return 200, list, nil
	}))
	mux.HandleFunc("GET /api/matches/{id}", func(w http.ResponseWriter, r *http.Request) {
		path, ok := l.Archive.File(r.PathValue("id"))
		if !ok {
			http.Error(w, "no such match", http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		http.ServeFile(w, r, path)
	})
	mux.Handle("GET /api/health", web.Handler(l.health))
	return mux
}

// health shows how much time a step takes: 33 ms are available.
func (l *Lobby) health(*http.Request) (int, any, error) {
	l.mu.Lock()
	rooms := slices.Clone(l.rooms)
	l.mu.Unlock()
	var all []time.Duration
	people := 0
	for _, r := range rooms {
		done := make(chan struct{})
		r.do <- func() {
			all = append(all, r.spent...)
			people += len(r.clients)
			close(done)
		}
		<-done
	}
	slices.Sort(all)
	at := func(q float64) float64 {
		if len(all) == 0 {
			return 0
		}
		return float64(all[int(q*float64(len(all)-1))].Microseconds()) / 1000
	}
	return 200, map[string]any{"rooms": len(rooms), "people": people, "step_ms": map[string]float64{"p50": at(.5), "p99": at(.99), "max": at(1)}}, nil
}

func cleanName(s string) string {
	s = strings.TrimSpace(strings.Map(func(c rune) rune {
		if !unicode.IsPrint(c) {
			return -1
		}
		return c
	}, s))
	if s == "" {
		return "Без имени"
	}
	return string([]rune(s)[:min(16, len([]rune(s)))])
}

func (l *Lobby) live(w http.ResponseWriter, r *http.Request) {
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{CompressionMode: websocket.CompressionDisabled})
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(256)
	// The first message tells if the person has already been here. The ticket is
	// not in the address, so it does not get into logs.
	greeting, stop := context.WithTimeout(r.Context(), 10*time.Second)
	kind, data, err := conn.Read(greeting)
	stop()
	if err != nil {
		return
	}
	var hello struct {
		T      string `json:"t"`
		Ticket string `json:"ticket"`
	}
	known := kind == websocket.MessageText && json.Unmarshal(data, &hello) == nil && hello.T == "hello"
	number, ticket, _ := strings.Cut(hello.Ticket, ".")
	wanted, _ := strconv.Atoi(number)
	n, room := l.enter(wanted)
	if room == nil {
		conn.Close(websocket.StatusTryAgainLater, "full")
		return
	}
	defer l.exit(n)
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	c := &Client{out: make(chan []byte, 60), slot: -1}
	room.do <- func() { room.add(c, ticket) }
	defer func() { room.do <- func() { room.drop(c) } }()

	go func() {
		defer cancel()
		window, count := time.Now(), 0
		for first := !known; ; first = false {
			if !first { // otherwise it is still in our hands
				var err error
				if kind, data, err = conn.Read(ctx); err != nil {
					return
				}
			}
			if time.Since(window) > time.Second {
				window, count = time.Now(), 0
			}
			if count++; count > perSecond {
				conn.Close(websocket.StatusPolicyViolation, "too fast")
				return
			}
			if kind == websocket.MessageBinary {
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
				conn.Close(websocket.StatusTryAgainLater, "again")
				return
			}
			kind := websocket.MessageBinary
			if data[0] == '{' {
				kind = websocket.MessageText
			}
			limited, done := context.WithTimeout(ctx, 5*time.Second)
			err := conn.Write(limited, kind, data)
			done()
			if err != nil {
				return
			}
		}
	}
}
