package game

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sync"

	"arena/server/internal/sim"
)

// A match is kept as its seed and the buttons that were pressed. That is all:
// the rules turn them into the same match again.

type Name struct {
	Tick int    `json:"tick"`
	Slot int    `json:"slot"`
	Name string `json:"name"`
	Bot  bool   `json:"bot"`
}

type Score struct {
	Slot   int    `json:"slot"`
	Name   string `json:"name"`
	Bot    bool   `json:"bot"`
	Score  int    `json:"score"`
	KOs    int    `json:"kos"`
	Deaths int    `json:"deaths"`
}

type Header struct {
	ID     string  `json:"id"`
	Time   int64   `json:"time"`
	Seed   uint32  `json:"seed"`
	Ticks  int     `json:"ticks"`
	Hash   uint32  `json:"hash"` // of the last state
	Names  []Name  `json:"names"`
	Scores []Score `json:"scores"`
}

type recorder struct {
	last [sim.Slots]sim.Input
	data []byte
}

// add writes one step: which slots changed their buttons, and to what.
func (r *recorder) add(in *[sim.Slots]sim.Input) {
	at := len(r.data)
	r.data = append(r.data, 0)
	for i, v := range in {
		if v != r.last[i] {
			r.data[at] |= 1 << i
			r.data = append(r.data, v.Buttons, v.Aim, v.Lag)
		}
	}
	r.last = *in
}

// Play runs a recorded match to the end.
func Play(h Header, data []byte) (*sim.State, error) {
	s, _, err := replay(h, data)
	return s, err
}

// replay also returns the last buttons, to go on from there.
func replay(h Header, data []byte) (*sim.State, [sim.Slots]sim.Input, error) {
	s := sim.New(h.Seed)
	var in [sim.Slots]sim.Input
	for range h.Ticks {
		if len(data) == 0 {
			return nil, in, errors.New("the record is too short")
		}
		mask := data[0]
		data = data[1:]
		for i := range in {
			if mask&(1<<i) != 0 {
				if len(data) < 3 {
					return nil, in, errors.New("the record is too short")
				}
				in[i] = sim.Input{Buttons: data[0], Aim: data[1], Lag: data[2]}
				data = data[3:]
			}
		}
		s.Step(&in)
	}
	return s, in, nil
}

const keep = 200

// Archive is a folder with one file for a match: a line of JSON, then buttons.
type Archive struct {
	dir  string
	mu   sync.Mutex
	list []Header // oldest first
}

func OpenArchive(dir string) (*Archive, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	a := &Archive{dir: dir}
	names, err := filepath.Glob(filepath.Join(dir, "*.match"))
	if err != nil {
		return nil, err
	}
	slices.Sort(names)
	for _, name := range names {
		data, err := os.ReadFile(name)
		if err != nil {
			return nil, err
		}
		line, _, _ := bytes.Cut(data, []byte("\n"))
		var h Header
		if json.Unmarshal(line, &h) == nil {
			a.list = append(a.list, h)
		}
	}
	return a, nil
}

func (a *Archive) Save(h Header, data []byte) error {
	line, err := json.Marshal(h)
	if err != nil {
		return err
	}
	path := a.path(h.ID)
	if err := os.WriteFile(path+".tmp", slices.Concat(line, []byte("\n"), data), 0o644); err != nil {
		return err
	}
	if err := os.Rename(path+".tmp", path); err != nil {
		return err
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	a.list = append(a.list, h)
	for len(a.list) > keep {
		err = errors.Join(err, os.Remove(a.path(a.list[0].ID)))
		a.list = a.list[1:]
	}
	return err
}

func (a *Archive) path(id string) string { return filepath.Join(a.dir, id+".match") }

// Last lists matches, newest first.
func (a *Archive) Last(n int) []Header {
	a.mu.Lock()
	defer a.mu.Unlock()
	out := slices.Clone(a.list[max(0, len(a.list)-n):])
	slices.Reverse(out)
	return out
}

var validID = regexp.MustCompile(`^\d{13}-\d{1,4}$`)

func (a *Archive) File(id string) (string, bool) {
	if !validID.MatchString(id) {
		return "", false
	}
	_, err := os.Stat(a.path(id))
	return a.path(id), err == nil
}

func matchID(ms int64, room int) string { return fmt.Sprintf("%013d-%d", ms, room) }
