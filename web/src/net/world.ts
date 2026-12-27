import { Button, EventKind, ICE, move, newBall, nobody, RADIUS, RATE, spend, tileAt, W, H, type Ball, type GameEvent, type Item, type Player } from '../sim/sim'
import type { Snapshot } from './protocol'

export interface Tricks {
  predict: boolean // move at once, without waiting for the server
  smooth: boolean // show others slightly in the past, but evenly
  rewind: boolean // the server checks a throw against what we saw
  ghost: boolean // show where the server thinks we are
}

export interface Picture {
  players: (Player & { aim: number })[]
  balls: { key: string; x: number; y: number; big: boolean; owner: number }[]
  items: Item[]
  tiles: Uint8Array
  ghost: { x: number; y: number } | null
}

const BEHIND = 3.2 // steps: two pictures are 2 steps apart, and one may be late

/**
 * The world as the browser shows it. The server is always right, but its news
 * are old. So: our own player is moved at once by the same rules and corrected
 * later; the others are shown a little in the past, between two known places.
 */
export class World {
  slot = -1
  tiles = new Uint8Array(W * H)
  tricks: Tricks = { predict: true, smooth: true, rewind: true, ghost: false }
  own: Player = nobody()
  /** How far the last correction moved us, in pixels. */
  correction = 0
  private seq = 0
  private pending: { seq: number; buttons: number; aim: number }[] = []
  private shots: Ball[] = []
  private shotId = 0
  private snapshots: Snapshot[] = []
  private waiting: { tick: number; event: GameEvent }[] = []
  private offset = NaN // the server's step minus ours
  private error = { x: 0, y: 0 } // hides the correction, and melts away
  private before = { x: 0, y: 0 } // our place one step ago
  private aim = 0
  private queue = 1

  reset(slot: number, tiles: number[]) {
    this.slot = slot
    this.tiles = Uint8Array.from(tiles)
    this.snapshots = []
    this.waiting = []
    this.pending = []
    this.shots = []
    this.offset = NaN
    this.own = nobody()
    this.error = { x: 0, y: 0 }
  }

  get latest() { return this.snapshots.at(-1) }

  /** The server takes one input a step. We slow down when they pile up there. */
  get pace() { return this.queue > 2 ? 0.95 : this.queue < 1 ? 1.05 : 1 }

  receive(s: Snapshot, now: number) {
    const last = this.latest
    if (last && s.tick <= last.tick) return
    this.snapshots.push(s)
    if (this.snapshots.length > 30) this.snapshots.shift()
    for (const [i, t] of s.tiles) this.tiles[i] = t
    const offset = s.tick - (now * RATE) / 1000
    // News can be late but never early: trust the quickest ones more.
    if (Number.isNaN(this.offset) || Math.abs(offset - this.offset) > 20) this.offset = offset
    else this.offset += (offset - this.offset) * (offset > this.offset ? 0.3 : 0.03)
    for (const event of s.events) this.waiting.push({ tick: s.tick, event })
    this.queue = this.queue * 0.9 + s.queue * 0.1
    this.correct(s)
  }

  /** Takes the place from the server and repeats what it has not seen yet. */
  private correct(s: Snapshot) {
    if (this.slot < 0) return
    this.pending = this.pending.filter((i) => i.seq > s.ack)
    const was = this.own
    this.own = { ...s.players[this.slot]! }
    if (!this.tricks.predict) return
    for (const input of this.pending) this.act(this.own, input, false)
    const [dx, dy] = [was.x - this.own.x, was.y - this.own.y]
    this.correction = Math.hypot(dx, dy) / 256
    if (was.on && !was.frozen && !this.own.frozen && this.correction < 120) {
      this.error.x += dx
      this.error.y += dy
      this.before.x -= dx
      this.before.y -= dy
    } else {
      this.error = { x: 0, y: 0 }
      this.before = { x: this.own.x, y: this.own.y }
    }
  }

  /** One step of our own player, as the server will do it. */
  private act(p: Player, input: { buttons: number; aim: number }, real: boolean) {
    if (!p.on || p.frozen > 0) return
    move(p, input, this.tiles)
    if (p.safe > 0) p.safe--
    if (!(input.buttons & Button.Fire) || p.reload > 0) return
    const { aims, big } = spend(p, input.aim)
    if (real) for (const aim of aims) this.shots.push(newBall(++this.shotId, this.slot, p, aim, big))
  }

  /** Called 30 times a second while we play. Returns what to send. */
  step(buttons: number, aim: number, now: number) {
    this.seq++
    this.aim = aim
    const input = { seq: this.seq, buttons, aim }
    this.pending.push(input)
    if (this.pending.length > 90) this.pending.shift()
    this.before = { x: this.own.x, y: this.own.y }
    const threw = this.shots.length
    if (this.tricks.predict) {
      this.flyShots(now)
      this.act(this.own, input, true)
    }
    const seen = this.tricks.rewind ? Math.round(this.viewTick(now)) : 0xffffffff
    return { seq: this.seq, seen, threw: this.shots.length > threw }
  }

  private flyShots(now: number) {
    const others = this.between(this.viewTick(now)).players
    this.shots = this.shots.filter((b) => {
      b.life--
      b.x += b.vx
      b.y += b.vy
      const reach = RADIUS + (b.big ? 10 : 5) * 256
      const hit = others.some((p, i) => i !== this.slot && p.on && !p.frozen && !p.safe && (p.x - b.x) ** 2 + (p.y - b.y) ** 2 < reach * reach)
      return b.life > 0 && !hit && this.tiles[tileAt(b.x, b.y)] === ICE
    })
  }

  serverTick(now: number) { return (now * RATE) / 1000 + this.offset }
  private viewTick(now: number) {
    const last = this.latest?.tick ?? 0
    return this.tricks.smooth ? Math.min(this.serverTick(now) - BEHIND, last) : last
  }

  /** All players and snowballs at a moment between two pictures. */
  private between(tick: number): { players: (Player & { aim: number })[]; balls: Picture['balls'] } {
    const list = this.snapshots
    let i = list.length - 1
    while (i > 0 && list[i]!.tick > tick) i--
    const a = list[i]
    if (!a) return { players: [], balls: [] }
    const b = list[i + 1] ?? a
    const k = b === a ? 0 : Math.max(0, Math.min(1, (tick - a.tick) / (b.tick - a.tick)))
    const mix = (from: number, to: number) => from + (to - from) * k
    const players = b.players.map((to, n) => {
      const from = a.players[n]!
      const jump = !from.on || Math.hypot(to.x - from.x, to.y - from.y) > 120 * 256
      const turn = ((b.aims[n]! - a.aims[n]! + 384) & 255) - 128
      return jump ? { ...to, aim: b.aims[n]! } : { ...(k < 1 ? from : to), x: mix(from.x, to.x), y: mix(from.y, to.y), aim: a.aims[n]! + turn * k }
    })
    const balls = b.balls.flatMap((to) => {
      const from = a.balls.find((o) => o.id === to.id)
      // A new snowball appears only when its time comes.
      if (!from && k < 1) return []
      return [{ key: `${to.id}`, owner: to.owner, big: to.big, x: from ? mix(from.x, to.x) : to.x, y: from ? mix(from.y, to.y) : to.y }]
    })
    return { players, balls }
  }

  /** `part` is how much of the current step has passed, from 0 to 1. */
  picture(now: number, part: number): Picture {
    const { players, balls } = this.between(this.viewTick(now))
    const last = this.latest
    const mine = this.slot >= 0 ? players[this.slot] : undefined
    let ghost: Picture['ghost'] = null
    if (mine && last && this.tricks.predict && this.own.on) {
      const { own, before, error } = this
      Object.assign(mine, own, { x: before.x + (own.x - before.x) * part + error.x, y: before.y + (own.y - before.y) * part + error.y, aim: this.aim })
      error.x *= 0.86
      error.y *= 0.86
      if (this.tricks.ghost) ghost = { x: last.players[this.slot]!.x, y: last.players[this.slot]!.y }
    }
    const shots = this.tricks.predict
      ? [...balls.filter((b) => b.owner !== this.slot), ...this.shots.map((b) => ({ key: `s${b.id}`, owner: b.owner, big: b.big, x: b.x + b.vx * part, y: b.y + b.vy * part }))]
      : balls
    return { players, balls: shots, items: last?.items ?? [], tiles: this.tiles, ghost }
  }

  /** Events whose time has come. Ours are shown at once, the others with their players. */
  events(now: number): GameEvent[] {
    const tick = this.viewTick(now)
    const ready: GameEvent[] = []
    this.waiting = this.waiting.filter(({ tick: t, event: e }) => {
      const ours = e.a === this.slot || (e.b === this.slot && (e.kind === EventKind.HitPlayer || e.kind === EventKind.KO))
      if (t > tick && !ours) return true
      ready.push(e)
      return false
    })
    return ready
  }
}

