package game

import (
	"bytes"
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
	return NewRoom(1, a)
}

func join(r *Room, name string) *Client {
	c := &Client{out: make(chan []byte, 100_000)}
	r.add(c)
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

func TestNames(t *testing.T) {
	for in, want := range map[string]string{"  Петя ": "Петя", "": "Без имени", "\x00\n": "Без имени", "Очень-очень длинное имя": "Очень-очень длин"} {
		if got := cleanName(in); got != want {
			t.Errorf("%q: %q", in, got)
		}
	}
}
