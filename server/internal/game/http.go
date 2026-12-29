//go:build !js

package game

import (
	"bytes"
	"context"
	"net/http"
	"slices"
	"time"

	"github.com/coder/websocket"

	"arena/server/internal/web"
)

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
		data, ok := l.Archive.File(r.PathValue("id"))
		if !ok {
			http.Error(w, "no such match", http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(data))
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

// socket is a Line over the network.
type socket struct{ *websocket.Conn }

func (s socket) Read(ctx context.Context) (bool, []byte, error) {
	kind, data, err := s.Conn.Read(ctx)
	return kind == websocket.MessageText, data, err
}

func (s socket) Write(ctx context.Context, text bool, data []byte) error {
	if text {
		return s.Conn.Write(ctx, websocket.MessageText, data)
	}
	return s.Conn.Write(ctx, websocket.MessageBinary, data)
}

func (s socket) Close(status int, reason string) { s.Conn.Close(websocket.StatusCode(status), reason) }

func (l *Lobby) live(w http.ResponseWriter, r *http.Request) {
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{CompressionMode: websocket.CompressionDisabled})
	if err != nil {
		return
	}
	defer conn.CloseNow()
	conn.SetReadLimit(maxMessage)
	l.Talk(r.Context(), socket{conn})
}
