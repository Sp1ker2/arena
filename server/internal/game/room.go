// Package game runs rooms: people, bots, matches and what is sent over the net.
package game

import (
	"cmp"
	"context"
	crand "crypto/rand"
	"crypto/subtle"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"arena/server/internal/sim"
)

const (
	sendEvery = 2 // steps between two pictures of the world
	fillTo    = 6 // bots come until there are so many players
	pause     = 9 * sim.Rate
	queueMax  = 4 // more would mean that the hand is far from the screen
	idle      = 60 * sim.Rate
	hold      = 20 * sim.Rate // a lost player may come back to the same place
)

var botNames = []string{"Кучугура", "Пінгвін Гриць", "Крижинка", "Хуртовина", "Валянок", "Сніговик", "Іній", "Шалик", "Бурулька", "Дід Буревій"}

type input struct {
	seq, view uint32
	buttons   uint8
	aim       uint8
}

// Client is a connected browser. Until it joins, it only watches.
type Client struct {
	out   chan []byte // text begins with '{', all the rest is binary
	slot  int         // -1 for a watcher
	name  string
	queue []input
	last  input
	quiet int // steps without any input
}

type seat struct {
	client *Client
	bot    *bot
	name   string
	enter  bool
	leave  bool
	ticket string // whoever shows it gets this place back
	held   int    // steps to wait for the player who has lost the connection
}

func (s *seat) taken() bool { return s.client != nil || s.bot != nil || s.held > 0 }

type Room struct {
	number  int
	do      chan func()
	clients map[*Client]struct{}
	seats   [sim.Slots]seat
	state   *sim.State
	record  recorder
	header  Header
	resting int // steps until the next match
	inputs  [sim.Slots]sim.Input
	events  []sim.Event
	tiles   [sim.W * sim.H]uint8 // as it was sent last time
	rng     *rand.Rand
	archive *Archive
	humans  int
	saving  sync.WaitGroup
	writing atomic.Bool // the match that goes on is being saved
	resumes int         // how many times this match has outlived a server
	length  int         // steps in a match
	spent   []time.Duration
}

func NewRoom(number int, archive *Archive) *Room {
	r := &Room{number: number, do: make(chan func(), 256), clients: map[*Client]struct{}{}, archive: archive, length: sim.Length, rng: rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64()))}
	for i := range fillTo {
		r.seatBot(i)
	}
	r.begin()
	return r
}

// Run is the only goroutine that touches the room.
func (r *Room) Run(ctx context.Context) {
	tick := time.NewTicker(time.Second / sim.Rate)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			r.saving.Wait() // or an older moment could be written over the last one
			if err := r.pause(); err != nil {
				slog.Error("pause the match", "err", err)
			}
			for c := range r.clients {
				r.drop(c)
			}
			return
		case f := <-r.do:
			f()
		case <-tick.C:
			if len(r.clients) == 0 {
				continue // nobody looks: the match waits
			}
			started := time.Now()
			r.step()
			r.spent = append(r.spent[max(0, len(r.spent)-300):], time.Since(started))
		}
	}
}

// Rehearse plays a match of bots at once, so that the archive is not empty.
func (a *Archive) Rehearse(seconds int) {
	r := NewRoom(1, a)
	r.length = seconds * sim.Rate
	for r.resting == 0 {
		r.step()
	}
	r.saving.Wait()
}

func (r *Room) begin() {
	seed := r.rng.Uint32()
	now := time.Now().UnixMilli()
	r.state = sim.New(seed)
	r.record = recorder{}
	r.resumes = 0
	r.header = Header{ID: matchID(now, r.number), Time: now, Seed: seed}
	r.inputs = [sim.Slots]sim.Input{}
	r.events = nil
	for i := range r.seats {
		if s := &r.seats[i]; s.taken() {
			s.enter, s.leave = true, false
			r.named(i)
		}
	}
	r.tiles = r.state.Tiles
	for c := range r.clients {
		r.welcome(c)
	}
}

func (r *Room) named(i int) {
	s := &r.seats[i]
	r.header.Names = append(r.header.Names, Name{r.state.Tick, i, s.name, s.bot != nil})
}

func (r *Room) seatBot(i int) {
	taken := map[string]bool{}
	for _, s := range r.seats {
		taken[s.name] = true
	}
	name := botNames[r.rng.IntN(len(botNames))]
	for taken[name] {
		name = botNames[r.rng.IntN(len(botNames))]
	}
	r.seats[i] = seat{bot: newBot(rand.New(rand.NewPCG(r.rng.Uint64(), 1))), name: name, enter: true}
}

func (r *Room) step() {
	if r.resting > 0 {
		if r.resting--; r.resting == 0 {
			r.begin()
		}
		return
	}
	for i := range r.seats {
		r.inputs[i] = r.press(i)
	}
	r.record.add(&r.inputs)
	r.state.Step(&r.inputs)
	r.events = append(r.events, r.state.Events...)
	if r.state.Tick%sendEvery == 0 {
		r.send()
	}
	if r.state.Tick >= r.length {
		r.finish()
	} else if r.state.Tick%saveEvery == 0 {
		r.checkpoint()
	}
}

// press decides what buttons of the slot are down on this step.
func (r *Room) press(i int) sim.Input {
	s := &r.seats[i]
	in := sim.Input{Aim: r.inputs[i].Aim}
	switch {
	case s.held > 0:
		if s.held--; s.held == 0 {
			r.free(i)
		}
	case s.bot != nil:
		in = s.bot.think(r.state, i)
	case s.client != nil:
		c := s.client
		var missed uint8
		for len(c.queue) > queueMax {
			// The clock of the browser is fast. Its presses are not lost.
			missed |= c.queue[0].buttons & (sim.Fire | sim.Dash)
			c.queue = c.queue[1:]
		}
		if len(c.queue) > 0 {
			c.last, c.queue = c.queue[0], c.queue[1:]
			c.quiet = 0
			lag := max(0, min(r.state.Tick-int(c.last.view), sim.MaxLag))
			in = sim.Input{Buttons: c.last.buttons | missed, Aim: c.last.aim, Lag: uint8(lag)}
		} else {
			// Late: goes on running, but does not throw by itself.
			in = sim.Input{Buttons: c.last.buttons &^ (sim.Fire | sim.Dash), Aim: c.last.aim}
			if c.quiet++; c.quiet > idle {
				r.stand(c)
			}
		}
		in.Buttons &= sim.Enter - 1
	}
	if s.enter {
		in.Buttons |= sim.Enter
	}
	if s.leave {
		in = sim.Input{Buttons: sim.Leave}
	}
	s.enter, s.leave = false, false
	return in
}

func (r *Room) finish() {
	h := &r.header
	h.Ticks, h.Hash = r.state.Tick, r.state.Hash()
	for i, p := range r.state.Players {
		if p.On {
			h.Scores = append(h.Scores, Score{i, r.seats[i].name, r.seats[i].bot != nil, p.Score, p.KOs, p.Deaths})
		}
	}
	slices.SortStableFunc(h.Scores, func(a, b Score) int { return cmp.Compare(b.Score, a.Score) })
	header, data := *h, r.record.data
	r.say(map[string]any{"t": "over", "id": h.ID, "scores": h.Scores, "next": pause / sim.Rate})
	r.resting = pause
	r.saving.Go(func() {
		if err := r.archive.Save(header, data); err != nil {
			slog.Error("save match", "err", err)
		}
	})
}

// --- people

func (r *Room) add(c *Client, ticket string) {
	c.slot = -1
	r.clients[c] = struct{}{}
	r.back(c, ticket)
	r.welcome(c)
}

// back gives a person the place that was lost together with the connection.
func (r *Room) back(c *Client, ticket string) {
	if ticket == "" {
		return
	}
	for i := range r.seats {
		s := &r.seats[i]
		if subtle.ConstantTimeCompare([]byte(s.ticket), []byte(ticket)) != 1 {
			continue
		}
		old := s.client // the server may not know yet that it is lost
		if old == nil {
			r.humans++
		}
		c.slot, c.name, s.client, s.held = i, s.name, c, 0
		if old != nil {
			old.slot = -1
			r.drop(old)
		}
		return
	}
}

// sit gives the place of a bot or a free one.
func (r *Room) sit(c *Client, name string) {
	if c.slot >= 0 {
		return
	}
	free, playing := -1, 0
	for i, s := range r.seats {
		if s.taken() {
			playing++
		}
		if s.client == nil && s.held == 0 && (free < 0 || r.seats[free].bot == nil && s.bot != nil && playing >= fillTo) {
			free = i
		}
	}
	if free < 0 { // whoever is here goes before those who are not
		for i, s := range r.seats {
			if s.held > 0 && (free < 0 || s.held < r.seats[free].held) {
				free = i
			}
		}
	}
	if free < 0 {
		return
	}
	c.slot, c.name, c.queue, c.last, c.quiet = free, name, nil, input{}, 0
	r.seats[free] = seat{client: c, name: name, enter: true, ticket: crand.Text()}
	r.humans++
	r.named(free)
	r.welcome(c)
	r.names()
}

func (r *Room) stand(c *Client) {
	if c.slot < 0 {
		return
	}
	i := c.slot
	c.slot = -1
	r.humans--
	r.free(i)
	if _, here := r.clients[c]; here {
		r.welcome(c)
	}
}

func (r *Room) free(i int) {
	r.seats[i] = seat{leave: true}
	n := 0
	for _, s := range r.seats {
		if s.taken() {
			n++
		}
	}
	if n < fillTo {
		r.seatBot(i)
		r.named(i)
	}
	r.names()
}

func (r *Room) drop(c *Client) {
	if _, ok := r.clients[c]; ok {
		delete(r.clients, c)
		if c.slot >= 0 {
			s := &r.seats[c.slot]
			s.client, s.held = nil, hold
			c.slot = -1
			r.humans--
		}
		close(c.out)
	}
}

// --- what is sent

func (r *Room) welcome(c *Client) {
	tiles := make([]int, len(r.tiles)) // []uint8 would become base64
	for i, t := range r.tiles {
		tiles[i] = int(t)
	}
	r.to(c, encode(map[string]any{"t": "welcome", "slot": c.slot, "tiles": tiles, "names": r.list(), "length": r.length, "room": r.number, "ticket": r.ticket(c)}))
}

// ticket tells only the player's own one. The number is of the room.
func (r *Room) ticket(c *Client) string {
	if c.slot < 0 {
		return ""
	}
	return fmt.Sprintf("%d.%s", r.number, r.seats[c.slot].ticket)
}

func (r *Room) list() []Name {
	out := []Name{}
	for i, s := range r.seats {
		if s.taken() {
			out = append(out, Name{0, i, s.name, s.bot != nil})
		}
	}
	return out
}

func (r *Room) names() { r.say(map[string]any{"t": "names", "names": r.list()}) }

func (r *Room) say(v any) {
	data := encode(v)
	for c := range r.clients {
		r.to(c, data)
	}
}

func (r *Room) to(c *Client, data []byte) {
	select {
	case c.out <- data:
	default:
		// The net is stuck. It will connect again and start from now.
		go func() { r.do <- func() { r.drop(c) } }()
	}
}

func encode(v any) []byte {
	data, err := json.Marshal(v)
	if err != nil {
		panic(err) // only own types come here
	}
	return data
}

var le = binary.LittleEndian

// send tells everybody how the world looks. The beginning is personal: which
// input was the last one taken into account, and the player's own timers.
func (r *Room) send() {
	common := r.picture()
	for c := range r.clients {
		b := make([]byte, 0, 13+len(common))
		b = append(b, 1)
		b = le.AppendUint32(b, c.last.seq)
		b = append(b, byte(len(c.queue)))
		var p sim.Player
		if c.slot >= 0 {
			p = r.state.Players[c.slot]
		}
		b = append(b, byte(p.Reload), byte(p.Dash), byte(p.Frozen), byte(p.Safe), byte(p.Big), byte(p.Triple), byte(p.Fast))
		r.to(c, append(b, common...))
	}
}

func (r *Room) picture() []byte {
	s := r.state
	b := le.AppendUint32(nil, uint32(s.Tick))
	flag := func(n int, bit byte) byte {
		if n > 0 {
			return bit
		}
		return 0
	}
	var on byte
	for i, p := range s.Players {
		if p.On {
			on |= 1 << i
		}
	}
	b = append(b, on)
	for i, p := range s.Players {
		if !p.On {
			continue
		}
		b = append(b, flag(p.Frozen, 1)|flag(p.Safe, 2)|flag(p.Big, 4)|flag(p.Triple, 8)|flag(p.Fast, 16), byte(p.HP), r.inputs[i].Aim)
		b = le.AppendUint32(b, uint32(p.X))
		b = le.AppendUint32(b, uint32(p.Y))
		b = le.AppendUint16(b, uint16(int16(p.VX)))
		b = le.AppendUint16(b, uint16(int16(p.VY)))
		b = le.AppendUint16(b, uint16(p.Score))
	}
	place := func(x, y int) {
		b = le.AppendUint16(b, uint16(x>>4))
		b = le.AppendUint16(b, uint16(y>>4))
	}
	n := min(len(s.Balls), 255)
	b = append(b, byte(n))
	for _, ball := range s.Balls[:n] {
		b = le.AppendUint16(b, uint16(ball.ID))
		owner := byte(ball.Owner)
		if ball.Big {
			owner |= 128
		}
		b = append(b, owner)
		place(ball.X, ball.Y)
	}
	b = append(b, byte(len(s.Items)))
	for _, item := range s.Items {
		b = append(b, byte(item.Kind))
		place(item.X, item.Y)
	}
	at := len(b)
	b = append(b, 0)
	for i, t := range s.Tiles {
		if t != r.tiles[i] && b[at] < 255 {
			b = le.AppendUint16(b, uint16(i))
			b = append(b, t)
			r.tiles[i] = t
			b[at]++
		}
	}
	n = min(len(r.events), 255)
	b = append(b, byte(n))
	for _, e := range r.events[:n] {
		b = append(b, byte(e.Kind), byte(e.A), byte(e.B))
		place(e.X, e.Y)
	}
	r.events = r.events[:0]
	return b
}
