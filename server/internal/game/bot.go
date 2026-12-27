package game

import (
	"math"
	"math/rand/v2"

	"arena/server/internal/sim"
)

// bot plays with the same buttons as people. It sees the whole field, but is
// slow to react and does not aim perfectly.
type bot struct {
	rng     *rand.Rand
	miss    float64 // how far from the target it aims, in 1/256 of a turn
	patient int     // steps between seeing somebody and throwing
	target  int
	seen    int
	side    int // which way it circles around the target
	turnAt  int
	field   [sim.W * sim.H]int16 // steps to the goal
	fieldAt int
	aim     uint8
}

func newBot(rng *rand.Rand) *bot {
	return &bot{rng: rng, miss: 3 + rng.Float64()*8, patient: 4 + rng.IntN(14), side: 1, target: -1, fieldAt: -100}
}

func (b *bot) think(s *sim.State, me int) sim.Input {
	p := &s.Players[me]
	if !p.On || p.Frozen > 0 {
		b.seen = 0
		return sim.Input{Aim: b.aim}
	}
	b.choose(s, me)
	if s.Tick >= b.turnAt {
		b.side, b.turnAt = -b.side, s.Tick+15+b.rng.IntN(40)
	}
	var dx, dy float64
	var buttons uint8
	if goal, ok := b.goal(s, p); ok {
		if s.Tick-b.fieldAt > 12 {
			b.fill(s, goal)
			b.fieldAt = s.Tick
		}
		dx, dy = b.follow(p)
	}
	if b.target >= 0 {
		t := &s.Players[b.target]
		tx, ty := float64(t.X-p.X), float64(t.Y-p.Y)
		far := math.Hypot(tx, ty) / 256
		if clear(s, p.X, p.Y, t.X, t.Y) {
			b.seen++
			if far < 260 && p.HP > 1 {
				// Circles around at a comfortable distance.
				in := (far - 170) / 90
				dx, dy = tx/far*in-ty/far*float64(b.side), ty/far*in+tx/far*float64(b.side)
			}
			if b.seen > b.patient && far < 330 && t.Safe == 0 {
				flight := far / 10
				b.aim = sim.Direction(t.X+int(float64(t.VX)*flight*0.7)-p.X, t.Y+int(float64(t.VY)*flight*0.7)-p.Y) + uint8(int8(b.rng.NormFloat64()*b.miss))
				buttons |= sim.Fire
			}
		} else {
			b.seen = 0
			b.aim = sim.Direction(t.X-p.X, t.Y-p.Y)
			if far < 200 && b.rng.IntN(25) == 0 {
				buttons |= sim.Fire // breaks the snow between them
			}
		}
	}
	for _, ball := range s.Balls {
		if ball.Owner == me {
			continue
		}
		rx, ry := float64(p.X-ball.X), float64(p.Y-ball.Y)
		vx, vy := float64(ball.VX), float64(ball.VY)
		ahead := (rx*vx + ry*vy) / (vx*vx + vy*vy) // steps until the closest point
		if ahead < 0 || ahead > 9 || math.Hypot(rx-vx*ahead, ry-vy*ahead) > 26*256 {
			continue
		}
		side := math.Copysign(1, vx*ry-vy*rx)
		dx, dy = -vy*side, vx*side
		if b.rng.IntN(int(b.miss)*3) == 0 {
			buttons |= sim.Dash
		}
	}
	return sim.Input{Buttons: buttons | towards(dx, dy), Aim: b.aim}
}

// choose keeps the target for a while, or else it would run back and forth.
func (b *bot) choose(s *sim.State, me int) {
	if b.target >= 0 {
		if t := s.Players[b.target]; t.On && t.Frozen == 0 && b.rng.IntN(90) > 0 {
			return
		}
	}
	best := math.Inf(1)
	b.target = -1
	for i, t := range s.Players {
		if i == me || !t.On || t.Frozen > 0 {
			continue
		}
		p := s.Players[me]
		if d := math.Hypot(float64(t.X-p.X), float64(t.Y-p.Y)) * (0.7 + b.rng.Float64()*0.6); d < best {
			best, b.target, b.seen = d, i, 0
		}
	}
}

func (b *bot) goal(s *sim.State, p *sim.Player) (int, bool) {
	near := 220.0 * 256
	goal, ok := 0, false
	for _, item := range s.Items {
		if item.Kind == sim.Heart && p.HP == sim.FullHP {
			continue
		}
		d := math.Hypot(float64(item.X-p.X), float64(item.Y-p.Y))
		if item.Kind == sim.Heart && p.HP == 1 {
			d /= 5
		}
		if d < near {
			near, goal, ok = d, item.Y/sim.Tile*sim.W+item.X/sim.Tile, true
		}
	}
	if !ok && b.target >= 0 {
		t := s.Players[b.target]
		return t.Y/sim.Tile*sim.W + t.X/sim.Tile, true
	}
	return goal, ok
}

var around = [4]int{1, -1, sim.W, -sim.W}

// fill counts steps from every tile to the goal.
func (b *bot) fill(s *sim.State, goal int) {
	for i := range b.field {
		b.field[i] = -1
	}
	queue := make([]int, 1, 512)
	queue[0], b.field[goal] = goal, 0
	for len(queue) > 0 {
		at := queue[0]
		queue = queue[1:]
		for _, d := range around {
			if next := at + d; next >= 0 && next < len(b.field) && b.field[next] < 0 && s.Tiles[next] == sim.Ice {
				b.field[next] = b.field[at] + 1
				queue = append(queue, next)
			}
		}
	}
}

func (b *bot) follow(p *sim.Player) (dx, dy float64) {
	at := p.Y/sim.Tile*sim.W + p.X/sim.Tile
	best, to := b.field[at], at
	for _, d := range around {
		if v := b.field[at+d]; v >= 0 && (best < 0 || v < best) {
			best, to = v, at+d
		}
	}
	return float64(to%sim.W*sim.Tile + sim.Tile/2 - p.X), float64(to/sim.W*sim.Tile + sim.Tile/2 - p.Y)
}

func clear(s *sim.State, x1, y1, x2, y2 int) bool {
	n := max(abs(x2-x1), abs(y2-y1))/(sim.Tile/3) + 1
	for i := range n {
		if s.Solid(x1+(x2-x1)*i/n, y1+(y2-y1)*i/n) {
			return false
		}
	}
	return true
}

func abs(v int) int { return max(v, -v) }

// towards is the closest of 8 directions.
func towards(dx, dy float64) (b uint8) {
	n := math.Hypot(dx, dy)
	if n < 1 {
		return 0
	}
	if dx/n > 0.38 {
		b |= sim.Right
	} else if dx/n < -0.38 {
		b |= sim.Left
	}
	if dy/n > 0.38 {
		b |= sim.Down
	} else if dy/n < -0.38 {
		b |= sim.Up
	}
	return b
}
