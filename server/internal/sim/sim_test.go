package sim

import (
	"encoding/json"
	"flag"
	"math/rand/v2"
	"os"
	"testing"
)

var update = flag.Bool("update", false, "write testdata/matches.json anew")

const file = "../../../testdata/matches.json"

type recorded struct {
	Seed   uint32   `json:"seed"`
	Inputs []int    `json:"inputs"` // step, slot, buttons, aim, lag for each change
	Hashes []uint32 `json:"hashes"` // every 50 steps
}

func run(t *testing.T, m recorded, check func(step int, s *State)) *State {
	s := New(m.Seed)
	var in [Slots]Input
	next := 0
	for step := range 1500 {
		for ; next < len(m.Inputs) && m.Inputs[next] == step; next += 5 {
			in[m.Inputs[next+1]] = Input{uint8(m.Inputs[next+2]), uint8(m.Inputs[next+3]), uint8(m.Inputs[next+4])}
		}
		s.Step(&in)
		for i := range in {
			in[i].Buttons &^= Enter | Leave
		}
		check(step, s)
	}
	return s
}

func random(seed uint64) recorded {
	r := rand.New(rand.NewPCG(seed, 5))
	m := recorded{Seed: r.Uint32()}
	for step := range 1500 {
		for slot := range Slots {
			b := uint8(r.IntN(64))
			switch {
			case step == slot*3, step > 100 && r.IntN(900) == 0:
				b |= Enter
			case r.IntN(3000) == 0:
				b |= Leave
			case r.IntN(12) > 0:
				continue
			}
			if r.IntN(3) > 0 {
				b |= Fire
			}
			m.Inputs = append(m.Inputs, step, slot, int(b), r.IntN(256), r.IntN(MaxLag+2))
		}
	}
	return m
}

// The browser runs the same matches: web/src/sim/sim.test.ts.
func TestSameAsInTheBrowser(t *testing.T) {
	if *update {
		var all []recorded
		for seed := range uint64(6) {
			m := random(seed)
			run(t, m, func(step int, s *State) {
				if step%50 == 49 {
					m.Hashes = append(m.Hashes, s.Hash())
				}
			})
			all = append(all, m)
		}
		data, _ := json.Marshal(all)
		if err := os.WriteFile(file, data, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	data, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	var all []recorded
	if err := json.Unmarshal(data, &all); err != nil {
		t.Fatal(err)
	}
	for n, m := range all {
		run(t, m, func(step int, s *State) {
			if step%50 == 49 && s.Hash() != m.Hashes[step/50] {
				t.Fatalf("match %d differs at step %d", n, step)
			}
		})
	}
}

func TestRules(t *testing.T) {
	kos, broken := 0, 0
	for seed := range uint64(40) {
		s := run(t, random(seed+100), func(step int, s *State) {
			for i, p := range s.Players {
				if !p.On {
					continue
				}
				for _, c := range [4][2]int{{-Radius, -Radius}, {Radius, -Radius}, {-Radius, Radius}, {Radius, Radius}} {
					if s.Solid(p.X+c[0], p.Y+c[1]) {
						t.Fatalf("seed %d step %d: player %d is inside a wall", seed, step, i)
					}
				}
				if (p.HP <= 0) != (p.Frozen > 0) || p.HP > FullHP {
					t.Fatalf("player %d: %+v", i, p)
				}
			}
		})
		for i, p := range s.Players {
			kos += p.KOs
			if x := i; p.Score < p.KOs*3 && x >= 0 {
				t.Fatal("a KO is three points", p)
			}
		}
		for i, tile := range New(random(seed + 100).Seed).Tiles {
			if tile != s.Tiles[i] {
				broken++
			}
		}
	}
	if kos < 20 || broken < 100 {
		t.Fatal("too quiet to prove anything:", kos, broken)
	}
}

// duel puts a thrower and a target 200 pixels to the right of each other.
func duel() *State {
	s := New(1)
	s.Tiles = [W * H]uint8{}
	for i := range 2 {
		s.Players[i] = Player{On: true, HP: FullHP, X: centre(5) + i*200*256, Y: centre(12)}
	}
	return s
}

func TestThrowerHitsWhatWasSeen(t *testing.T) {
	const lag = 6
	for _, compensated := range []bool{true, false} {
		s := duel()
		var in [Slots]Input
		in[1].Buttons = Down | Dash // the target runs out of the line
		for range 30 {
			s.Step(&in)
		}
		// Aim at the place where the target was `lag` steps ago and will be
		// seen by a slow connection, at the ball's flying distance.
		seen := s.past[(s.Tick-lag+1)%(MaxLag+1)][1]
		p := &s.Players[0]
		p.X, p.Y = seen[0]-30*256, seen[1]
		in[0] = Input{Buttons: Fire, Aim: 0}
		if compensated {
			in[0].Lag = lag
		}
		s.Step(&in)
		in[0].Buttons = 0
		for range 3 {
			s.Step(&in)
		}
		if hit := s.Players[1].HP < FullHP; hit != compensated {
			t.Fatalf("compensated %v, hit %v", compensated, hit)
		}
	}
}

func BenchmarkStep(b *testing.B) {
	m := random(1)
	for b.Loop() {
		run(nil, m, func(int, *State) {})
	}
}
