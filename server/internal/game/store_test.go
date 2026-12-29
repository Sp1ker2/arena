package game

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"
)

func TestBothStoresAreTheSame(t *testing.T) {
	copied := map[string][]byte{}
	for name, s := range map[string]Store{
		"folder": Folder(t.TempDir()),
		"memory": NewMemory(map[string][]byte{}, func(name string, data []byte) {
			if copied[name] = data; data == nil {
				delete(copied, name)
			}
		}),
	} {
		a, err := NewArchive(s)
		if err != nil {
			t.Fatal(name, err)
		}
		a.Keep = 2
		a.Rehearse(5)
		first := a.Last(1)[0]
		if data, ok := a.File(first.ID); !ok || first.Ticks != 150 {
			t.Error(name, "no record", first)
		} else if _, record, _ := bytes.Cut(data, []byte("\n")); record == nil {
			t.Error(name, "the record is empty")
		} else if end, err := Play(first, record); err != nil || end.Hash() != first.Hash {
			t.Error(name, "another match", err)
		}
		for _, id := range []string{"9000000000001-1", "9000000000002-1"} {
			if err := a.Save(Header{ID: id}, nil); err != nil {
				t.Error(name, err)
			}
		}
		if _, ok := a.File(first.ID); ok || len(a.Last(9)) != 2 {
			t.Error(name, "the oldest match is not removed")
		}
		if err := a.pause(paused{Room: 7}, []byte{1}); err != nil {
			t.Error(name, err)
		}
		if names, _ := s.List(pausedFile); len(names) != 1 || names[0] != "0007.paused" {
			t.Error(name, names)
		}
		if again, err := NewArchive(s); err != nil || len(again.Last(9)) != 2 {
			t.Error(name, "matches are not found again", err)
		}
		if _, err := s.Read("no"); err == nil {
			t.Error(name, "a file from nowhere")
		}
	}
	if again, _ := NewArchive(NewMemory(copied, func(string, []byte) {})); len(again.Last(9)) != 2 {
		t.Error("changes are not told", len(copied))
	}
}

// wire is a Line without a network, as in the browser version.
type wire struct {
	in     chan any // string or []byte
	out    chan []byte
	status chan int
}

func (w *wire) Read(ctx context.Context) (bool, []byte, error) {
	select {
	case m, ok := <-w.in:
		if s, text := m.(string); text {
			return true, []byte(s), nil
		}
		if !ok {
			return false, nil, errors.New("closed")
		}
		return false, m.([]byte), nil
	case <-ctx.Done():
		return false, nil, ctx.Err()
	}
}
func (w *wire) Write(_ context.Context, _ bool, data []byte) error { w.out <- data; return nil }
func (w *wire) Close(status int, _ string)                         { w.status <- status }

func TestTalkWithoutANetwork(t *testing.T) {
	a, _ := NewArchive(NewMemory(map[string][]byte{}, func(string, []byte) {}))
	ctx, cancel := context.WithCancel(t.Context())
	l := NewLobby(ctx, a, 40)
	w := &wire{in: make(chan any, 200), out: make(chan []byte, 1000), status: make(chan int, 1)}
	gone := make(chan struct{})
	go func() { l.Talk(ctx, w); close(gone) }()
	w.in <- `{"t":"hello"}`
	w.in <- `{"t":"join","name":"Остап"}`
	hears := func(what string, ok func(m map[string]any, picture bool) bool) {
		t.Helper()
		late := time.After(5 * time.Second)
		for {
			select {
			case data := <-w.out:
				var m map[string]any
				_ = json.Unmarshal(data, &m)
				if ok(m, data[0] == 1) {
					return
				}
			case <-late:
				t.Fatal("no ", what)
			}
		}
	}
	hears("place", func(m map[string]any, _ bool) bool { s, ok := m["slot"].(float64); return ok && s >= 0 })
	hears("picture", func(_ map[string]any, picture bool) bool { return picture })

	release := l.Hold()
	time.Sleep(100 * time.Millisecond)
	for len(w.out) > 0 {
		<-w.out
	}
	time.Sleep(200 * time.Millisecond)
	if len(w.out) > 0 {
		t.Error("the game goes on while it is held")
	}
	release()
	hears("picture after a pause", func(_ map[string]any, picture bool) bool { return picture })

	for range perSecond + 1 {
		w.in <- make([]byte, 10)
	}
	select {
	case s := <-w.status:
		if s != tooFast {
			t.Error("closed with", s)
		}
	case <-time.After(5 * time.Second):
		t.Error("a flood is allowed")
	}
	<-gone
	cancel()
	l.Wait()
}
