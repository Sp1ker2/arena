package game

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"os"
	"path/filepath"
	"slices"
	"time"

	"arena/server/internal/sim"
)

// Every two seconds, and when the server stops, the matches that go on are
// written like finished ones: the seed and the buttons. The next server plays
// them again up to the same step and goes on, and people come back to their
// places by their tickets. So even a crash costs two seconds of the game.

const (
	forgetAfter = 10 * time.Minute // nobody waits for so long
	saveEvery   = 2 * sim.Rate
	maxResumes  = 3 // perhaps it is this match that breaks the server
)

type pausedSeat struct {
	Slot   int    `json:"slot"`
	Name   string `json:"name"`
	Bot    bool   `json:"bot"`
	Ticket string `json:"ticket,omitempty"`
}

type paused struct {
	Header  Header       `json:"header"`
	Room    int          `json:"room"`
	At      int64        `json:"at"`
	Resumes int          `json:"resumes"`
	Seats   []pausedSeat `json:"seats"`
}

// pause saves a match that somebody plays or watches. The server is stopping.
func (r *Room) pause() error {
	if p, ok := r.now(); ok {
		return r.archive.pause(p, r.record.data)
	}
	return nil
}

// checkpoint does the same while the match goes on. The disk must not hold up
// the game: it is written aside, and if the last time is not over yet, not at all.
func (r *Room) checkpoint() {
	p, ok := r.now()
	if !ok || !r.writing.CompareAndSwap(false, true) {
		return
	}
	data := r.record.data // only grows, so this part of it does not change any more
	r.saving.Go(func() {
		defer r.writing.Store(false)
		if err := r.archive.pause(p, data); err != nil {
			slog.Error("save the match that goes on", "err", err)
		}
	})
}

// now describes the match at this step, if it is worth keeping.
func (r *Room) now() (paused, bool) {
	needed := len(r.clients) > 0
	p := paused{Header: r.header, Room: r.number, At: time.Now().UnixMilli(), Resumes: r.resumes}
	for i, s := range r.seats {
		if s.taken() {
			needed = needed || s.held > 0
			p.Seats = append(p.Seats, pausedSeat{i, s.name, s.bot != nil, s.ticket})
		}
	}
	if !needed || r.resting > 0 || r.state.Tick == 0 {
		return p, false
	}
	p.Header.Ticks, p.Header.Hash = r.state.Tick, r.state.Hash()
	return p, true
}

// resume makes the room as it was before the server stopped.
func resume(p paused, data []byte, archive *Archive) (*Room, error) {
	state, last, err := replay(p.Header, data)
	if err != nil {
		return nil, err
	}
	if state.Hash() != p.Header.Hash {
		return nil, errors.New("the rules have changed: the match goes another way")
	}
	r := NewRoom(p.Room, archive)
	r.resumes = p.Resumes + 1
	r.state, r.header = state, p.Header
	r.header.Ticks, r.header.Hash = 0, 0
	r.record = recorder{last: last, data: data}
	r.inputs, r.tiles, r.seats = last, state.Tiles, [sim.Slots]seat{}
	for _, s := range p.Seats {
		if s.Slot < 0 || s.Slot >= sim.Slots {
			return nil, errors.New("no such slot")
		}
		if s.Bot {
			r.seats[s.Slot] = seat{bot: newBot(rand.New(rand.NewPCG(r.rng.Uint64(), 1))), name: s.Name}
		} else {
			r.seats[s.Slot] = seat{name: s.Name, ticket: s.Ticket, held: hold}
		}
	}
	return r, nil
}

func (a *Archive) pause(p paused, data []byte) error {
	line, err := json.Marshal(p)
	if err != nil {
		return err
	}
	// Tickets are inside: nobody else may read it.
	path := filepath.Join(a.dir, fmt.Sprintf("%04d.paused", p.Room))
	if err := os.WriteFile(path+".tmp", slices.Concat(line, []byte("\n"), data), 0o600); err != nil {
		return err
	}
	return os.Rename(path+".tmp", path)
}

// resumed returns the rooms that were saved, by their numbers. The files are
// used once: a match that breaks the server must not break it for ever.
func (a *Archive) resumed() map[int]*Room {
	out := map[int]*Room{}
	names, _ := filepath.Glob(filepath.Join(a.dir, "*.paused"))
	for _, name := range names {
		data, err := os.ReadFile(name)
		if err = errors.Join(err, os.Remove(name)); err != nil {
			slog.Error("read a paused match", "err", err)
			continue
		}
		line, record, _ := bytes.Cut(data, []byte("\n"))
		var p paused
		if err := json.Unmarshal(line, &p); err != nil || p.Room < 1 || p.Room > maxRooms || time.Since(time.UnixMilli(p.At)) > forgetAfter {
			slog.Warn("a paused match is dropped", "file", filepath.Base(name), "err", err)
			continue
		}
		if _, over := a.File(p.Header.ID); over || p.Resumes >= maxResumes {
			slog.Warn("a paused match is dropped", "file", filepath.Base(name), "over", over, "resumes", p.Resumes)
			continue
		}
		room, err := resume(p, record, a)
		if err != nil {
			slog.Warn("a paused match is dropped", "file", filepath.Base(name), "err", err)
			continue
		}
		out[p.Room] = room
	}
	return out
}
