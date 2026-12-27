// Package sim has the rules of the game. The same rules are written in
// TypeScript in web/src/sim/sim.ts, and both must agree to the last bit:
// that is why everything is a whole number and nothing depends on time.
// One pixel is 256 units; one step is 1/30 of a second.
package sim

const (
	Rate    = 30
	Length  = 150 * Rate // one match
	W, H    = 40, 24     // tiles
	Tile    = 32 * 256
	Radius  = 11 * 256
	Slots   = 8
	MaxLag  = 8 // steps; what is older is not taken into account
	FullHP  = 3
	reload  = 10
	dashing = 60
	frozen  = 75
	safe    = 45
	life    = 36 // of a snowball
)

const (
	Up uint8 = 1 << iota
	Down
	Left
	Right
	Fire
	Dash
	Enter // a new person takes the slot
	Leave
)

// Input is everything a player can do. Lag is filled by the server.
type Input struct{ Buttons, Aim, Lag uint8 }

const (
	Ice  = 0
	Rock = 9 // 1..3 is a snow wall and its strength
)

type Player struct {
	On                     bool
	X, Y, VX, VY           int
	HP, Score, KOs, Deaths int
	Reload, Dash           int // steps until ready
	Frozen, Safe           int // steps left
	Big, Triple, Fast      int // snowballs, snowballs, steps
}

type Ball struct {
	ID, Owner, X, Y, VX, VY, Life int
	Big                           bool
}

type Item struct{ X, Y, Kind int }

const (
	Heart = iota
	BigBalls
	TripleBalls
	Skates
)

// Event is for pictures and sounds; the rules do not use it.
type Event struct {
	Kind, A, B, X, Y int
}

const (
	Threw = iota
	HitWall
	HitPlayer // A threw, B was hit
	KO        // the same
	Took
	Appeared
)

type State struct {
	Tick    int
	rng     uint32
	Players [Slots]Player
	Balls   []Ball
	Items   []Item
	Tiles   [W * H]uint8
	nextID  int
	past    [MaxLag + 1][Slots][2]int // where players were
	Events  []Event
}

var Spawns = [Slots][2]int{{2, 2}, {37, 21}, {37, 2}, {2, 21}, {19, 2}, {20, 21}, {2, 11}, {37, 12}}

func New(seed uint32) *State {
	s := &State{rng: seed}
	for y := range H {
		for x := range W {
			if x == 0 || y == 0 || x == W-1 || y == H-1 {
				s.Tiles[y*W+x] = Rock
			}
		}
	}
	// A quarter is random, the rest mirrors it, so nobody has a better corner.
	put := func(x, y int, t uint8) {
		for _, p := range [4][2]int{{x, y}, {W - 1 - x, y}, {x, H - 1 - y}, {W - 1 - x, H - 1 - y}} {
			s.Tiles[p[1]*W+p[0]] = t
		}
	}
	for range 5 {
		put(3+s.random(8)*2, 3+s.random(4)*2, Rock)
	}
	for range 7 {
		x, y, n, down := 3+s.random(16), 3+s.random(8), 2+s.random(4), s.random(2)
		for i := range n {
			tx, ty := min(x+i*(1-down), W/2-1), min(y+i*down, H/2-1)
			if s.Tiles[ty*W+tx] != Rock {
				put(tx, ty, 3)
			}
		}
	}
	for _, p := range Spawns {
		for dy := -1; dy <= 1; dy++ {
			for dx := -1; dx <= 1; dx++ {
				s.Tiles[(p[1]+dy)*W+p[0]+dx] = Ice
			}
		}
	}
	// Clearing the corners of the map must not make a hole in its border.
	for x := range W {
		s.Tiles[x], s.Tiles[(H-1)*W+x] = Rock, Rock
	}
	for y := range H {
		s.Tiles[y*W], s.Tiles[y*W+W-1] = Rock, Rock
	}
	return s
}

// random is mulberry32.
func (s *State) random(n int) int {
	s.rng += 0x6D2B79F5
	t := s.rng
	t = (t ^ t>>15) * (t | 1)
	t ^= t + (t^t>>7)*(t|61)
	return int((t ^ t>>14) % uint32(n))
}

func centre(tile int) int { return tile*Tile + Tile/2 }

func (s *State) Solid(x, y int) bool { return s.Tiles[y/Tile*W+x/Tile] != Ice }

func (s *State) event(kind, a, b, x, y int) { s.Events = append(s.Events, Event{kind, a, b, x, y}) }

// Step moves the world one step on.
func (s *State) Step(in *[Slots]Input) {
	s.Tick++
	s.Events = s.Events[:0]
	for i := range s.Players {
		p := &s.Players[i]
		if in[i].Buttons&Leave != 0 {
			*p = Player{}
		}
		if in[i].Buttons&Enter != 0 {
			*p = Player{On: true}
			s.appear(i)
		}
		if !p.On {
			continue
		}
		if p.Frozen > 0 {
			if p.Frozen--; p.Frozen == 0 {
				s.appear(i)
			}
			continue
		}
		Move(p, in[i], &s.Tiles)
		if p.Safe > 0 {
			p.Safe--
		}
	}
	s.bump()
	// The past must have this step before anybody throws.
	for i, p := range s.Players {
		s.past[s.Tick%(MaxLag+1)][i] = [2]int{p.X, p.Y}
	}
	kept := s.Balls[:0]
	for _, b := range s.Balls {
		if s.fly(&b, 0) {
			kept = append(kept, b)
		}
	}
	s.Balls = kept
	for i := range s.Players {
		s.throw(i, in[i])
	}
	s.items()
}

// Move is all that a player does alone. The browser runs it at once, without
// waiting for the server.
func Move(p *Player, in Input, tiles *[W * H]uint8) {
	dx, dy := 0, 0
	if in.Buttons&Left != 0 {
		dx--
	}
	if in.Buttons&Right != 0 {
		dx++
	}
	if in.Buttons&Up != 0 {
		dy--
	}
	if in.Buttons&Down != 0 {
		dy++
	}
	full := 1024
	if dx != 0 && dy != 0 {
		full = 724
	}
	push := 114
	if p.Fast > 0 {
		push = 158
		p.Fast--
	}
	p.VX = (p.VX + dx*full*push/1024) * 236 / 256
	p.VY = (p.VY + dy*full*push/1024) * 236 / 256
	if p.Dash > 0 {
		p.Dash--
	}
	if in.Buttons&Dash != 0 && p.Dash == 0 && (dx != 0 || dy != 0) {
		p.VX, p.VY, p.Dash = dx*full*3400/1024, dy*full*3400/1024, dashing
	}
	if p.Reload > 0 {
		p.Reload--
	}
	slide(p, tiles)
}

func slide(p *Player, tiles *[W * H]uint8) {
	x := p.X + p.VX
	edge := x + Radius
	if p.VX < 0 {
		edge = x - Radius
	}
	if p.VX != 0 && (tiles[(p.Y-Radius)/Tile*W+edge/Tile] != Ice || tiles[(p.Y+Radius)/Tile*W+edge/Tile] != Ice) {
		if p.VX > 0 {
			x = edge/Tile*Tile - Radius - 1
		} else {
			x = (edge/Tile+1)*Tile + Radius
		}
		p.VX = -p.VX / 4
	}
	p.X = x
	y := p.Y + p.VY
	edge = y + Radius
	if p.VY < 0 {
		edge = y - Radius
	}
	if p.VY != 0 && (tiles[edge/Tile*W+(p.X-Radius)/Tile] != Ice || tiles[edge/Tile*W+(p.X+Radius)/Tile] != Ice) {
		if p.VY > 0 {
			y = edge/Tile*Tile - Radius - 1
		} else {
			y = (edge/Tile+1)*Tile + Radius
		}
		p.VY = -p.VY / 4
	}
	p.Y = y
}

// bump makes players push each other. Speeds change, places do not, so nobody
// can be pushed into a wall.
func (s *State) bump() {
	for i := range s.Players {
		a := &s.Players[i]
		if !a.On || a.Frozen > 0 {
			continue
		}
		for j := i + 1; j < Slots; j++ {
			b := &s.Players[j]
			if !b.On || b.Frozen > 0 {
				continue
			}
			dx, dy := b.X-a.X, b.Y-a.Y
			if dx*dx+dy*dy < 4*Radius*Radius {
				px, py := dx/16, dy/16
				a.VX, a.VY, b.VX, b.VY = a.VX-px, a.VY-py, b.VX+px, b.VY+py
			}
		}
	}
}

func (s *State) appear(i int) {
	best, far := 0, -1
	for n, spawn := range Spawns {
		near := 1 << 50
		for j, p := range s.Players {
			if j != i && p.On && p.Frozen == 0 {
				dx, dy := p.X-centre(spawn[0]), p.Y-centre(spawn[1])
				near = min(near, dx*dx+dy*dy)
			}
		}
		if near > far {
			best, far = n, near
		}
	}
	p := &s.Players[i]
	p.X, p.Y, p.VX, p.VY = centre(Spawns[best][0]), centre(Spawns[best][1]), 0, 0
	p.HP, p.Frozen, p.Safe, p.Reload, p.Dash, p.Big, p.Triple, p.Fast = FullHP, 0, safe, 0, 0, 0, 0, 0
	s.event(Appeared, i, i, p.X, p.Y)
}

func (s *State) throw(i int, in Input) {
	p := &s.Players[i]
	if in.Buttons&Fire == 0 || !p.On || p.Frozen > 0 || p.Reload > 0 {
		return
	}
	p.Reload, p.Safe = reload, 0
	aims := []uint8{in.Aim}
	if p.Triple > 0 {
		p.Triple--
		aims = []uint8{in.Aim, in.Aim - 9, in.Aim + 9}
	}
	big := p.Big > 0
	if big {
		p.Big--
	}
	lag := min(int(in.Lag), MaxLag, s.Tick-1)
	for _, aim := range aims {
		s.nextID++
		b := Ball{ID: s.nextID, Owner: i, X: p.X, Y: p.Y, VX: Cos[aim] * 5 / 2, VY: Sin[aim] * 5 / 2, Life: life, Big: big}
		s.event(Threw, i, s.nextID, b.X, b.Y)
		// The thrower saw the others where they were `lag` steps ago. The ball
		// flies through those steps at once and hits what the thrower saw.
		alive := true
		for back := lag; back >= 0 && alive; back-- {
			alive = s.fly(&b, back)
		}
		if alive {
			s.Balls = append(s.Balls, b)
		}
	}
}

// fly moves a ball one step among the players of `back` steps ago.
func (s *State) fly(b *Ball, back int) bool {
	if b.Life--; b.Life < 0 {
		return false
	}
	size := 5 * 256
	if b.Big {
		size = 10 * 256
	}
	places := &s.past[(s.Tick-back)%(MaxLag+1)]
	for range 2 {
		b.X += b.VX / 2
		b.Y += b.VY / 2
		at := b.Y/Tile*W + b.X/Tile
		if t := s.Tiles[at]; t != Ice {
			if t != Rock {
				s.Tiles[at] = t - 1
				if b.Big {
					s.Tiles[at] = 0
				}
			}
			s.event(HitWall, b.Owner, at, b.X, b.Y)
			return false
		}
		for i := range s.Players {
			p := &s.Players[i]
			if i == b.Owner || !p.On || p.Frozen > 0 || p.Safe > 0 {
				continue
			}
			dx, dy := places[i][0]-b.X, places[i][1]-b.Y
			if reach := size + Radius; dx*dx+dy*dy > reach*reach {
				continue
			}
			s.hit(b, i)
			return false
		}
	}
	return true
}

func (s *State) hit(b *Ball, i int) {
	p, thrower := &s.Players[i], &s.Players[b.Owner]
	strength := 1
	if b.Big {
		strength = 2
	}
	p.HP -= strength
	p.VX += b.VX / 3 * strength
	p.VY += b.VY / 3 * strength
	thrower.Score++
	if p.HP > 0 {
		s.event(HitPlayer, b.Owner, i, b.X, b.Y)
		return
	}
	p.HP, p.Frozen = 0, frozen
	p.Deaths++
	thrower.KOs++
	thrower.Score += 2
	s.event(KO, b.Owner, i, p.X, p.Y)
}

func (s *State) items() {
	if s.Tick%200 == 0 && len(s.Items) < 5 {
		for range 8 {
			x, y, kind := s.random(W), s.random(H), s.random(4)
			if s.Tiles[y*W+x] == Ice {
				s.Items = append(s.Items, Item{centre(x), centre(y), kind})
				break
			}
		}
	}
	kept := s.Items[:0]
	for _, item := range s.Items {
		if !s.take(item) {
			kept = append(kept, item)
		}
	}
	s.Items = kept
}

func (s *State) take(item Item) bool {
	for i := range s.Players {
		p := &s.Players[i]
		dx, dy, reach := p.X-item.X, p.Y-item.Y, Radius+10*256
		if !p.On || p.Frozen > 0 || dx*dx+dy*dy > reach*reach {
			continue
		}
		switch item.Kind {
		case Heart:
			p.HP = min(FullHP, p.HP+1)
		case BigBalls:
			p.Big = 4
		case TripleBalls:
			p.Triple = 6
		case Skates:
			p.Fast = 8 * Rate
		}
		s.event(Took, i, item.Kind, item.X, item.Y)
		return true
	}
	return false
}

// Hash is equal only for equal states.
func (s *State) Hash() uint32 {
	h := uint32(2166136261)
	add := func(values ...int) {
		for _, v := range values {
			h = (h ^ uint32(int32(v))) * 16777619
		}
	}
	flag := func(b bool) int {
		if b {
			return 1
		}
		return 0
	}
	add(s.Tick, int(int32(s.rng)), s.nextID, len(s.Balls), len(s.Items))
	for _, p := range s.Players {
		add(flag(p.On), p.X, p.Y, p.VX, p.VY, p.HP, p.Score, p.KOs, p.Deaths, p.Reload, p.Dash, p.Frozen, p.Safe, p.Big, p.Triple, p.Fast)
	}
	for _, b := range s.Balls {
		add(b.ID, b.Owner, b.X, b.Y, b.VX, b.VY, b.Life, flag(b.Big))
	}
	for _, i := range s.Items {
		add(i.X, i.Y, i.Kind)
	}
	for _, t := range s.Tiles {
		add(int(t))
	}
	return h
}
