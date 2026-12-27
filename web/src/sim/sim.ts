/**
 * The rules of the game. The same rules are written in Go in
 * server/internal/sim/sim.go, and both must agree to the last bit: that is why
 * everything is a whole number and nothing depends on time.
 * One pixel is 256 units; one step is 1/30 of a second.
 */
export const RATE = 30
export const LENGTH = 150 * RATE
export const [W, H] = [40, 24]
export const TILE = 32 * 256
export const RADIUS = 11 * 256
export const SLOTS = 8
export const MAX_LAG = 8
export const FULL_HP = 3
const [RELOAD, DASHING, FROZEN, SAFE, LIFE] = [10, 60, 75, 45, 36]

export const Button = { Up: 1, Down: 2, Left: 4, Right: 8, Fire: 16, Dash: 32, Enter: 64, Leave: 128 } as const
export const [ICE, ROCK] = [0, 9]
export const ItemKind = { Heart: 0, Big: 1, Triple: 2, Skates: 3 } as const
export const EventKind = { Threw: 0, HitWall: 1, HitPlayer: 2, KO: 3, Took: 4, Appeared: 5 } as const

export interface Input { buttons: number; aim: number; lag: number }
export interface Player {
  on: boolean
  x: number; y: number; vx: number; vy: number
  hp: number; score: number; kos: number; deaths: number
  reload: number; dash: number; frozen: number; safe: number
  big: number; triple: number; fast: number
}
export interface Ball { id: number; owner: number; x: number; y: number; vx: number; vy: number; life: number; big: boolean }
export interface Item { x: number; y: number; kind: number }
export interface GameEvent { kind: number; a: number; b: number; x: number; y: number }

export const nobody = (): Player => ({ on: false, x: 0, y: 0, vx: 0, vy: 0, hp: 0, score: 0, kos: 0, deaths: 0, reload: 0, dash: 0, frozen: 0, safe: 0, big: 0, triple: 0, fast: 0 })
const table = (f: (a: number) => number) => Array.from({ length: 256 }, (_, i) => Math.round(f((i * Math.PI) / 128) * 1024) | 0)
export const COS = table(Math.cos)
export const SIN = table(Math.sin)
export const direction = (dx: number, dy: number) => Math.round((Math.atan2(dy, dx) * 128) / Math.PI) & 255

const SPAWNS = [[2, 2], [37, 21], [37, 2], [2, 21], [19, 2], [20, 21], [2, 11], [37, 12]] as const
/** Division as in Go: towards zero, and never "-0". */
const div = (a: number, b: number) => Math.trunc(a / b) + 0
const centre = (tile: number) => tile * TILE + TILE / 2

export class Sim {
  tick = 0
  players: Player[] = Array.from({ length: SLOTS }, nobody)
  balls: Ball[] = []
  items: Item[] = []
  tiles = new Uint8Array(W * H)
  events: GameEvent[] = []
  private nextId = 0
  private past: [number, number][][] = Array.from({ length: MAX_LAG + 1 }, () => Array.from({ length: SLOTS }, () => [0, 0]))

  constructor(private rng: number) {
    const { tiles } = this
    const put = (x: number, y: number, t: number) => {
      for (const [px, py] of [[x, y], [W - 1 - x, y], [x, H - 1 - y], [W - 1 - x, H - 1 - y]] as const) tiles[py * W + px] = t
    }
    for (let i = 0; i < 5; i++) {
      const x = 3 + this.random(8) * 2
      put(x, 3 + this.random(4) * 2, ROCK)
    }
    for (let k = 0; k < 7; k++) {
      const [x, y, n, down] = [3 + this.random(16), 3 + this.random(8), 2 + this.random(4), this.random(2)]
      for (let i = 0; i < n; i++) {
        const tx = Math.min(x + i * (1 - down), W / 2 - 1)
        const ty = Math.min(y + i * down, H / 2 - 1)
        if (tiles[ty * W + tx] !== ROCK) put(tx, ty, 3)
      }
    }
    for (const [x, y] of SPAWNS) {
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) tiles[(y + dy) * W + x + dx] = ICE
    }
    for (let x = 0; x < W; x++) tiles[x] = tiles[(H - 1) * W + x] = ROCK
    for (let y = 0; y < H; y++) tiles[y * W] = tiles[y * W + W - 1] = ROCK
  }

  private random(n: number): number {
    this.rng = (this.rng + 0x6d2b79f5) >>> 0
    let t = this.rng
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) % n
  }

  private event(kind: number, a: number, b: number, x: number, y: number) {
    this.events.push({ kind, a, b, x, y })
  }

  step(inputs: readonly Input[]) {
    this.tick++
    this.events = []
    this.players.forEach((p, i) => {
      const input = inputs[i]!
      if (input.buttons & Button.Leave) Object.assign(p, nobody())
      if (input.buttons & Button.Enter) {
        Object.assign(p, nobody(), { on: true })
        this.appear(i)
      }
      if (!p.on) return
      if (p.frozen > 0) {
        if (--p.frozen === 0) this.appear(i)
        return
      }
      move(p, input, this.tiles)
      if (p.safe > 0) p.safe--
    })
    this.bump()
    this.past[this.tick % (MAX_LAG + 1)] = this.players.map((p) => [p.x, p.y])
    this.balls = this.balls.filter((b) => this.fly(b, 0))
    this.players.forEach((_, i) => this.throwBall(i, inputs[i]!))
    this.moveItems()
  }

  private bump() {
    for (let i = 0; i < SLOTS; i++) {
      const a = this.players[i]!
      if (!a.on || a.frozen > 0) continue
      for (let j = i + 1; j < SLOTS; j++) {
        const b = this.players[j]!
        if (!b.on || b.frozen > 0) continue
        const [dx, dy] = [b.x - a.x, b.y - a.y]
        if (dx * dx + dy * dy >= 4 * RADIUS * RADIUS) continue
        const [px, py] = [div(dx, 16), div(dy, 16)]
        a.vx -= px
        a.vy -= py
        b.vx += px
        b.vy += py
      }
    }
  }

  private appear(i: number) {
    let [best, far] = [0, -1]
    SPAWNS.forEach(([sx, sy], n) => {
      let near = 2 ** 50
      this.players.forEach((p, j) => {
        if (j === i || !p.on || p.frozen !== 0) return
        const [dx, dy] = [p.x - centre(sx), p.y - centre(sy)]
        near = Math.min(near, dx * dx + dy * dy)
      })
      if (near > far) [best, far] = [n, near]
    })
    const p = this.players[i]!
    const [sx, sy] = SPAWNS[best]!
    Object.assign(p, { x: centre(sx), y: centre(sy), vx: 0, vy: 0, hp: FULL_HP, frozen: 0, safe: SAFE, reload: 0, dash: 0, big: 0, triple: 0, fast: 0 })
    this.event(EventKind.Appeared, i, i, p.x, p.y)
  }

  private throwBall(i: number, input: Input) {
    const p = this.players[i]!
    if (!(input.buttons & Button.Fire) || !p.on || p.frozen > 0 || p.reload > 0) return
    const { aims, big } = spend(p, input.aim)
    const lag = Math.min(input.lag, MAX_LAG, this.tick - 1)
    for (const aim of aims) {
      const b = newBall(++this.nextId, i, p, aim, big)
      this.event(EventKind.Threw, i, b.id, b.x, b.y)
      let alive = true
      for (let back = lag; back >= 0 && alive; back--) alive = this.fly(b, back)
      if (alive) this.balls.push(b)
    }
  }

  private fly(b: Ball, back: number): boolean {
    if (--b.life < 0) return false
    const reach = (b.big ? 10 * 256 : 5 * 256) + RADIUS
    const places = this.past[(this.tick - back) % (MAX_LAG + 1)]!
    for (let half = 0; half < 2; half++) {
      b.x += div(b.vx, 2)
      b.y += div(b.vy, 2)
      const at = tileAt(b.x, b.y)
      const t = this.tiles[at]!
      if (t !== ICE) {
        if (t !== ROCK) this.tiles[at] = b.big ? 0 : t - 1
        this.event(EventKind.HitWall, b.owner, at, b.x, b.y)
        return false
      }
      for (let i = 0; i < SLOTS; i++) {
        const p = this.players[i]!
        if (i === b.owner || !p.on || p.frozen > 0 || p.safe > 0) continue
        const [dx, dy] = [places[i]![0] - b.x, places[i]![1] - b.y]
        if (dx * dx + dy * dy > reach * reach) continue
        this.hit(b, i)
        return false
      }
    }
    return true
  }

  private hit(b: Ball, i: number) {
    const [p, thrower] = [this.players[i]!, this.players[b.owner]!]
    const strength = b.big ? 2 : 1
    p.hp -= strength
    p.vx += div(b.vx, 3) * strength
    p.vy += div(b.vy, 3) * strength
    thrower.score++
    if (p.hp > 0) {
      this.event(EventKind.HitPlayer, b.owner, i, b.x, b.y)
      return
    }
    p.hp = 0
    p.frozen = FROZEN
    p.deaths++
    thrower.kos++
    thrower.score += 2
    this.event(EventKind.KO, b.owner, i, p.x, p.y)
  }

  private moveItems() {
    if (this.tick % 200 === 0 && this.items.length < 5) {
      for (let n = 0; n < 8; n++) {
        const [x, y, kind] = [this.random(W), this.random(H), this.random(4)]
        if (this.tiles[y * W + x] === ICE) {
          this.items.push({ x: centre(x), y: centre(y), kind })
          break
        }
      }
    }
    this.items = this.items.filter((item) => !this.take(item))
  }

  private take(item: Item): boolean {
    const reach = RADIUS + 10 * 256
    const i = this.players.findIndex((p) => p.on && p.frozen === 0 && (p.x - item.x) ** 2 + (p.y - item.y) ** 2 <= reach * reach)
    if (i < 0) return false
    const p = this.players[i]!
    if (item.kind === ItemKind.Heart) p.hp = Math.min(FULL_HP, p.hp + 1)
    else if (item.kind === ItemKind.Big) p.big = 4
    else if (item.kind === ItemKind.Triple) p.triple = 6
    else p.fast = 8 * RATE
    this.event(EventKind.Took, i, item.kind, item.x, item.y)
    return true
  }

  hash(): number {
    let h = 2166136261
    const add = (...values: number[]) => {
      for (const v of values) h = Math.imul(h ^ v, 16777619)
    }
    add(this.tick, this.rng, this.nextId, this.balls.length, this.items.length)
    for (const p of this.players) add(+p.on, p.x, p.y, p.vx, p.vy, p.hp, p.score, p.kos, p.deaths, p.reload, p.dash, p.frozen, p.safe, p.big, p.triple, p.fast)
    for (const b of this.balls) add(b.id, b.owner, b.x, b.y, b.vx, b.vy, b.life, +b.big)
    for (const i of this.items) add(i.x, i.y, i.kind)
    for (const t of this.tiles) add(t)
    return h >>> 0
  }
}

export const tileAt = (x: number, y: number) => div(y, TILE) * W + div(x, TILE)

/** What a throw takes from the player: the pause and the special snowballs. */
export function spend(p: Player, aim: number): { aims: number[]; big: boolean } {
  p.reload = RELOAD
  p.safe = 0
  const aims = p.triple > 0 ? [aim, (aim - 9) & 255, (aim + 9) & 255] : [aim]
  if (p.triple > 0) p.triple--
  const big = p.big > 0
  if (big) p.big--
  return { aims, big }
}

export const newBall = (id: number, owner: number, p: { x: number; y: number }, aim: number, big: boolean): Ball =>
  ({ id, owner, x: p.x, y: p.y, vx: div(COS[aim]! * 5, 2), vy: div(SIN[aim]! * 5, 2), life: LIFE, big })

/** All that a player does alone. It is run at once, without waiting for the server. */
export function move(p: Player, input: { buttons: number }, tiles: Uint8Array) {
  const b = input.buttons
  const dx = (b & Button.Right ? 1 : 0) - (b & Button.Left ? 1 : 0)
  const dy = (b & Button.Down ? 1 : 0) - (b & Button.Up ? 1 : 0)
  const full = dx && dy ? 724 : 1024
  const push = p.fast > 0 ? 158 : 114
  if (p.fast > 0) p.fast--
  p.vx = div((p.vx + div(dx * full * push, 1024)) * 236, 256)
  p.vy = div((p.vy + div(dy * full * push, 1024)) * 236, 256)
  if (p.dash > 0) p.dash--
  if (b & Button.Dash && p.dash === 0 && (dx || dy)) {
    p.vx = div(dx * full * 3400, 1024)
    p.vy = div(dy * full * 3400, 1024)
    p.dash = DASHING
  }
  if (p.reload > 0) p.reload--

  const solid = (x: number, y: number) => tiles[tileAt(x, y)] !== ICE
  let x = p.x + p.vx
  const ex = p.vx < 0 ? x - RADIUS : x + RADIUS
  if (p.vx !== 0 && (solid(ex, p.y - RADIUS) || solid(ex, p.y + RADIUS))) {
    x = p.vx > 0 ? div(ex, TILE) * TILE - RADIUS - 1 : (div(ex, TILE) + 1) * TILE + RADIUS
    p.vx = div(-p.vx, 4)
  }
  p.x = x
  let y = p.y + p.vy
  const ey = p.vy < 0 ? y - RADIUS : y + RADIUS
  if (p.vy !== 0 && (solid(p.x - RADIUS, ey) || solid(p.x + RADIUS, ey))) {
    y = p.vy > 0 ? div(ey, TILE) * TILE - RADIUS - 1 : (div(ey, TILE) + 1) * TILE + RADIUS
    p.vy = div(-p.vy, 4)
  }
  p.y = y
}
