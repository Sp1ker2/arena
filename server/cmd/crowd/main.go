// Crowd fills the rooms with players who press buttons 30 times a second, and
// measures how evenly the server answers everybody.
package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"math/rand/v2"
	"net/http"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
)

type player struct {
	gaps   []time.Duration
	bytes  int
	played bool
	err    error
}

func (p *player) play(ctx context.Context, url, name string) error {
	conn, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(url, "http")+"/api/live", nil)
	if err != nil {
		return err
	}
	defer conn.CloseNow()
	conn.SetReadLimit(1 << 20)
	if err := conn.Write(ctx, websocket.MessageText, []byte(`{"t":"join","name":"`+name+`"}`)); err != nil {
		return err
	}
	go func() {
		tick := time.NewTicker(time.Second / 30)
		defer tick.Stop()
		var b [10]byte
		for seq := uint32(1); ; seq++ {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
			}
			binary.LittleEndian.PutUint32(b[:], seq)
			if seq%15 == 0 {
				b[8], b[9] = byte(rand.IntN(64)), byte(rand.IntN(256))
			}
			if conn.Write(ctx, websocket.MessageBinary, b[:]) != nil {
				return
			}
		}
	}()
	var last time.Time
	for {
		kind, data, err := conn.Read(ctx)
		if ctx.Err() != nil {
			return nil
		}
		if err != nil {
			return err
		}
		p.bytes += len(data)
		if kind == websocket.MessageText {
			var m struct {
				T    string `json:"t"`
				Slot int    `json:"slot"`
			}
			_ = json.Unmarshal(data, &m)
			p.played = p.played || m.T == "welcome" && m.Slot >= 0
			if m.T == "over" {
				last = time.Time{} // a pause between matches
			}
			continue
		}
		now := time.Now()
		if !last.IsZero() {
			p.gaps = append(p.gaps, now.Sub(last))
		}
		last = now
	}
}

func main() {
	url := flag.String("url", "http://server:8000", "address of the server")
	n := flag.Int("n", 200, "players")
	seconds := flag.Int("seconds", 20, "how long")
	flag.Parse()
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(*seconds)*time.Second)
	defer cancel()
	players := make([]player, *n)
	var all sync.WaitGroup
	for i := range players {
		all.Go(func() {
			time.Sleep(time.Duration(rand.IntN(1500)) * time.Millisecond)
			players[i].err = players[i].play(ctx, *url, fmt.Sprint("Гість ", i+1))
		})
	}
	time.Sleep(time.Duration(*seconds-1) * time.Second)
	var health struct {
		Rooms  int                `json:"rooms"`
		People int                `json:"people"`
		Step   map[string]float64 `json:"step_ms"`
	}
	res, err := http.Get(*url + "/api/health")
	if err != nil {
		log.Fatal(err)
	}
	if err := json.NewDecoder(res.Body).Decode(&health); err != nil {
		log.Fatal(err)
	}
	all.Wait()
	var gaps []time.Duration
	lost, idle, bytes := 0, 0, 0
	for _, p := range players {
		gaps = append(gaps, p.gaps...)
		bytes += p.bytes
		if p.err != nil {
			lost++
			log.Print(p.err)
		}
		if !p.played {
			idle++
		}
	}
	if len(gaps) == 0 {
		log.Fatal("no pictures came")
	}
	slices.Sort(gaps)
	at := func(q float64) time.Duration { return gaps[int(q*float64(len(gaps)-1))].Round(time.Millisecond) }
	fmt.Printf("players %d in %d rooms, connections lost %d, did not get a place %d\n", *n, health.Rooms, lost, idle)
	fmt.Printf("between pictures (must be 67ms): p50 %v, p99 %v\n", at(.5), at(.99))
	fmt.Printf("one step of a room: p50 %.2f ms, p99 %.2f ms of 33 ms\n", health.Step["p50"], health.Step["p99"])
	fmt.Printf("traffic to one player: %.1f KB/s\n", float64(bytes)/float64(*n)/float64(*seconds)/1024)
	if lost+idle > 0 || at(.99) > 150*time.Millisecond {
		fmt.Println("CHECK FAILED")
		os.Exit(1)
	}
	fmt.Println("CHECK PASSED")
}
