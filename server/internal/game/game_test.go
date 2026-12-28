package game

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"testing"
	"time"

	"arena/server/internal/sim"
)

func room(t *testing.T) *Room {
	t.Helper()
	a, err := OpenArchive(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	r := NewRoom(1, a)
	t.Cleanup(r.saving.Wait) // the folder is deleted after this
	return r
}

func join(r *Room, name string) *Client {
	c := &Client{out: make(chan []byte, 100_000)}
	r.add(c, "")
	r.sit(c, name)
	return c
}

func TestRecordedMatchPlaysTheSame(t *testing.T) {
	r := room(t)
	r.length = 2400
	c := join(r, "Аня")
	seq := uint32(0)
	for step := 0; r.resting == 0; step++ {
		if step == 900 {
			r.drop(c)
		}
		if step == 1200 {
			c = join(r, "Боря")
		}
		seq++
		c.queue = append(c.queue, input{seq, uint32(max(0, r.state.Tick-step%12)), uint8(step/20*7) % 64, uint8(step)})
		r.step()
	}
	var list []Header
	for range 100 {
		if list = r.archive.Last(5); len(list) == 1 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	path, ok := r.archive.File(list[0].ID)
	if !ok {
		t.Fatal("no file")
	}
	data, _ := os.ReadFile(path)
	line, record, _ := bytes.Cut(data, []byte("\n"))
	var h Header
	if err := json.Unmarshal(line, &h); err != nil {
		t.Fatal(err)
	}
	s, err := Play(h, record)
	if err != nil {
		t.Fatal(err)
	}
	if s.Hash() != h.Hash || h.Ticks != 2400 {
		t.Fatal("the record shows another match")
	}
	total := 0
	for _, score := range h.Scores {
		total += score.Score
	}
	if len(h.Scores) != fillTo || total < 20 {
		t.Fatal("bots must fight:", h.Scores)
	}
	t.Logf("%d bytes for %d seconds, scores %v", len(data), h.Ticks/sim.Rate, h.Scores)
}

func TestSpeedDoesNotDependOnTheNumberOfMessages(t *testing.T) {
	far := func(perStep int) int {
		r := room(t)
		for i := range r.seats {
			r.seats[i] = seat{}
		}
		c := join(r, "Быстрый")
		r.step()
		p := &r.state.Players[c.slot]
		r.state.Tiles = [sim.W * sim.H]uint8{}
		from := p.X
		button := sim.Right
		if from > sim.W*sim.Tile/2 {
			button = sim.Left
		}
		for range 40 {
			for range perStep {
				c.queue = append(c.queue, input{buttons: button})
			}
			r.step()
		}
		return abs(p.X - from)
	}
	if honest, cheat := far(1), far(10); honest != cheat || honest == 0 {
		t.Fatal(honest, cheat)
	}
}

func TestPlacesOfPeopleAndBots(t *testing.T) {
	r := room(t)
	count := func() (people, bots int) {
		for _, s := range r.seats {
			if s.client != nil {
				people++
			}
			if s.bot != nil {
				bots++
			}
		}
		return
	}
	var all []*Client
	for i := range 9 {
		c := join(r, "x")
		if (c.slot < 0) != (i == 8) {
			t.Fatal("eight can play, the ninth watches", i, c.slot)
		}
		all = append(all, c)
		r.step()
		if people, bots := count(); people+bots < fillTo || people < min(i+1, 8) {
			t.Fatal(i, people, bots)
		}
	}
	for i, c := range all {
		r.drop(c)
		for s := range r.seats {
			r.seats[s].held = min(r.seats[s].held, 1) // the time to come back is over
		}
		r.step()
		r.step()
		if people, bots := count(); people+bots < fillTo || people != max(0, 7-i) {
			t.Fatal(i, people, bots)
		}
	}
	for i, s := range r.seats {
		if on := r.state.Players[i].On; on != (s.bot != nil) {
			t.Fatal("somebody plays without a seat", i)
		}
	}
}

func TestPlayerWhoWentAwayGivesThePlace(t *testing.T) {
	r := room(t)
	c := join(r, "Соня")
	for range idle + 2 {
		r.step()
	}
	if c.slot >= 0 || r.humans != 0 {
		t.Fatal("still plays")
	}
}

func TestALostPlayerComesBackToTheSamePlace(t *testing.T) {
	r := room(t)
	c := join(r, "Рита")
	r.step()
	slot, ticket := c.slot, r.seats[c.slot].ticket
	r.state.Players[slot].Score = 7
	r.drop(c)
	for range hold - 1 {
		r.step()
	}
	thief := &Client{out: make(chan []byte, 100)}
	r.add(thief, "AAAAAAAAAAAAAAAAAAAAAAAAAA")
	if thief.slot >= 0 {
		t.Fatal("somebody has come with a wrong ticket")
	}
	back := &Client{out: make(chan []byte, 100)}
	r.add(back, ticket)
	r.step()
	if back.slot != slot || back.name != "Рита" || r.state.Players[slot].Score < 7 || r.humans != 1 {
		t.Fatal("another place", back.slot, slot, r.state.Players[slot].Score)
	}
	// The old connection can still hang when the new one is here.
	again := &Client{out: make(chan []byte, 100)}
	r.add(again, ticket)
	if _, here := r.clients[back]; here || back.slot != -1 || again.slot != slot || r.humans != 1 {
		t.Fatal("two people have one place")
	}
	r.drop(again)
	for range hold + 1 {
		r.step()
	}
	late := &Client{out: make(chan []byte, 100)}
	if r.add(late, ticket); late.slot >= 0 || r.humans != 0 {
		t.Fatal("the place was kept for ever")
	}
	leaves := join(r, "Уходит")
	ticket = r.seats[leaves.slot].ticket
	r.stand(leaves)
	if r.add(late, ticket); late.slot >= 0 {
		t.Fatal("whoever leaves does not keep the place")
	}
}

func TestALostPlayerGivesWayToThoseWhoAreHere(t *testing.T) {
	r := room(t)
	var all []*Client
	for range sim.Slots {
		all = append(all, join(r, "x"))
	}
	r.drop(all[3])
	if c := join(r, "Новый"); c.slot != 3 {
		t.Fatal("no place for a new person", c.slot)
	}
}

func TestAMatchGoesOnAfterARestart(t *testing.T) {
	a, err := OpenArchive(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	r := NewRoom(3, a) // the rooms before it were empty
	c := join(r, "Лёва")
	for step := range 700 {
		c.queue = append(c.queue, input{uint32(step + 1), uint32(r.state.Tick), uint8(step/20*7) % 64, uint8(step)})
		r.step()
	}
	hash, ticket, slot := r.state.Hash(), r.seats[c.slot].ticket, c.slot
	r.saving.Wait()
	if err := r.pause(); err != nil {
		t.Fatal(err)
	}

	ctx, cancel := context.WithCancel(t.Context())
	l := NewLobby(ctx, a, 40)
	_, next := l.enter(3)
	back := &Client{out: make(chan []byte, 100_000)}
	done := make(chan struct{})
	next.do <- func() {
		defer close(done)
		if next.state.Tick != 700 || next.state.Hash() != hash {
			t.Error("another match", next.state.Tick)
		}
		if next.add(back, ticket); back.slot != slot || back.name != "Лёва" {
			t.Error("another place", back.slot)
		}
		for next.resting == 0 {
			next.step()
		}
	}
	<-done
	cancel()
	l.Wait()
	list := a.Last(5)
	if len(list) != 1 || list[0].Ticks != 1200 {
		t.Fatal("the match has not come to the end", list)
	}
	path, _ := a.File(list[0].ID)
	data, _ := os.ReadFile(path)
	_, record, _ := bytes.Cut(data, []byte("\n"))
	if s, err := Play(list[0], record); err != nil || s.Hash() != list[0].Hash {
		t.Fatal("the record is broken by the restart", err)
	}
	if again := a.resumed(); len(again) != 0 {
		t.Fatal("a paused match is used twice")
	}

	// A record that does not lead to the same place is not used.
	if err := a.pause(paused{Header: Header{Seed: 1, Ticks: 5, Hash: 1}, Room: 1, At: time.Now().UnixMilli()}, make([]byte, 5)); err != nil {
		t.Fatal(err)
	}
	if err := a.pause(paused{Room: 2, At: 1}, nil); err != nil {
		t.Fatal(err)
	}
	if again := a.resumed(); len(again) != 0 {
		t.Fatal("a broken or an old match is used")
	}
}

func TestACrashCostsTwoSeconds(t *testing.T) {
	r := room(t)
	c := join(r, "Лёва")
	hashes := map[int]uint32{}
	run := func(steps int) {
		for range steps {
			c.queue = append(c.queue, input{uint32(r.state.Tick), uint32(r.state.Tick), uint8(r.state.Tick/20*7) % 64, uint8(r.state.Tick)})
			r.step()
			r.saving.Wait()
			hashes[r.state.Tick] = r.state.Hash()
		}
	}
	run(700)
	ticket, slot := r.seats[c.slot].ticket, c.slot

	// Nobody has called pause: the server has just disappeared. And again, and again.
	for crash := range maxResumes {
		next := r.archive.resumed()[1]
		if next == nil {
			t.Fatal("the match is lost after a crash", crash)
		}
		if at := next.state.Tick; r.state.Tick-at >= saveEvery || next.state.Hash() != hashes[at] {
			t.Fatal("not the same match", at, r.state.Tick)
		}
		c = &Client{out: make(chan []byte, 100_000)}
		if next.add(c, ticket); c.slot != slot {
			t.Fatal("another place", c.slot)
		}
		r = next
		run(90)
	}
	if len(r.archive.resumed()) != 0 {
		t.Fatal("a match that breaks the server would break it for ever")
	}
}

func TestAFinishedMatchDoesNotGoOnAfterACrash(t *testing.T) {
	r := room(t)
	r.length = 200
	join(r, "Лёва")
	for r.resting == 0 {
		r.step()
	}
	r.saving.Wait()
	if len(r.archive.Last(5)) != 1 || len(r.archive.resumed()) != 0 {
		t.Fatal("a finished match goes on")
	}
}

func BenchmarkCheckpoint(b *testing.B) {
	a, err := OpenArchive(b.TempDir())
	if err != nil {
		b.Fatal(err)
	}
	r := NewRoom(1, a)
	join(r, "Лёва")
	for range 4000 {
		r.step()
	}
	for b.Loop() {
		r.checkpoint() // what the game waits for
	}
	r.saving.Wait()
}

func TestNames(t *testing.T) {
	for in, want := range map[string]string{"  Петя ": "Петя", "": "Без имени", "\x00\n": "Без имени", "Очень-очень длинное имя": "Очень-очень длин"} {
		if got := cleanName(in); got != want {
			t.Errorf("%q: %q", in, got)
		}
	}
}
