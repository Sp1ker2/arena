//go:build js && wasm

// Browser is the server of the game inside a page. It lives in a web worker
// and has no network and no disk: the worker carries messages and keeps files.
//
// The worker puts "host" next to it: seconds, files, send(line, data),
// closed(line, status), changed(name, data) and started(). In return it gets
// "arena": open(line), message(line, data), close(line) and hold(stop).
package main

import (
	"context"
	"errors"
	"log"
	"syscall/js"

	"arena/server/internal/game"
)

var host = js.Global().Get("host")

func toGo(v js.Value) []byte {
	b := make([]byte, v.Length())
	js.CopyBytesToGo(b, v)
	return b
}

func toJS(b []byte) js.Value {
	v := js.Global().Get("Uint8Array").New(len(b))
	js.CopyBytesToJS(v, b)
	return v
}

type message struct {
	text bool
	data []byte
}

// line is a connection with the page.
type line struct {
	id     int
	in     chan message
	ctx    context.Context
	cancel context.CancelFunc
}

var errClosed = errors.New("closed")

func (l *line) Read(ctx context.Context) (bool, []byte, error) {
	select {
	case m := <-l.in:
		return m.text, m.data, nil
	case <-l.ctx.Done():
		return false, nil, errClosed
	case <-ctx.Done():
		return false, nil, ctx.Err()
	}
}

func (l *line) Write(_ context.Context, text bool, data []byte) error {
	if l.ctx.Err() != nil {
		return errClosed
	}
	if text {
		host.Call("send", l.id, string(data))
	} else {
		host.Call("send", l.id, toJS(data))
	}
	return nil
}

func (l *line) Close(status int, _ string) {
	if l.ctx.Err() == nil {
		l.cancel()
		host.Call("closed", l.id, status)
	}
}

func main() {
	files := map[string][]byte{}
	for names, i := js.Global().Get("Object").Call("keys", host.Get("files")), 0; i < names.Length(); i++ {
		name := names.Index(i).String()
		files[name] = toGo(host.Get("files").Get(name))
	}
	archive, err := game.NewArchive(game.NewMemory(files, func(name string, data []byte) {
		if data == nil {
			host.Call("changed", name, js.Null())
		} else {
			host.Call("changed", name, toJS(data))
		}
	}))
	if err != nil {
		log.Fatal(err)
	}
	archive.Keep = 20
	seconds := host.Get("seconds").Int()
	if len(archive.Last(1)) == 0 {
		archive.Rehearse(min(seconds, 60))
	}
	lobby := game.NewLobby(context.Background(), archive, seconds)

	lines := map[int]*line{}
	function := func(f func(args []js.Value)) js.Func {
		return js.FuncOf(func(_ js.Value, args []js.Value) any { f(args); return nil })
	}
	var release func()
	js.Global().Set("arena", map[string]any{
		"open": function(func(args []js.Value) {
			ctx, cancel := context.WithCancel(context.Background())
			l := &line{id: args[0].Int(), in: make(chan message, 128), ctx: ctx, cancel: cancel}
			lines[l.id] = l
			go func() {
				lobby.Talk(ctx, l)
				l.Close(1000, "")
			}()
		}),
		"message": function(func(args []js.Value) {
			l := lines[args[0].Int()]
			if l == nil {
				return
			}
			m := message{text: args[1].Type() == js.TypeString}
			if m.text {
				m.data = []byte(args[1].String())
			} else {
				m.data = toGo(args[1])
			}
			select {
			case l.in <- m:
			default: // nobody reads: the page must not be held up
			}
		}),
		"close": function(func(args []js.Value) {
			if l := lines[args[0].Int()]; l != nil {
				l.cancel()
				delete(lines, l.id)
			}
		}),
		"hold": function(func(args []js.Value) {
			if stop := args[0].Bool(); stop && release == nil {
				release = lobby.Hold()
			} else if !stop && release != nil {
				release()
				release = nil
			}
		}),
	})
	host.Call("started")
	select {}
}
