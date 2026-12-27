import { nobody, SLOTS, Sim, type Input } from '../sim/sim'
import type { Picture } from '../net/world'
import type { Name, Score } from '../net/protocol'

export interface Header { id: string; time: number; seed: number; ticks: number; hash: number; names: Name[]; scores: Score[] }

/**
 * A recorded match: the seed and the buttons. The browser plays it by the
 * rules, so at the end it must come to the same state as the server did.
 */
export class Replay {
  readonly steps: { at: number; mask: number }[] = []
  private sim!: Sim
  private inputs: Input[] = []
  private before = Array.from({ length: SLOTS }, nobody)

  constructor(readonly header: Header, private data: Uint8Array) {
    let at = 0
    for (let i = 0; i < header.ticks; i++) {
      const mask = data[at]
      if (mask === undefined) throw new Error('the record is too short')
      this.steps.push({ at: at + 1, mask })
      for (let bit = 0; bit < SLOTS; bit++) if (mask & (1 << bit)) at += 3
      at++
    }
    if (at !== data.length) throw new Error('the record has another length')
    this.rewind()
  }

  static async load(id: string): Promise<Replay> {
    const response = await fetch(`/api/matches/${encodeURIComponent(id)}`)
    if (!response.ok) throw new Error(String(response.status))
    return Replay.parse(new Uint8Array(await response.arrayBuffer()))
  }
  static parse(bytes: Uint8Array): Replay {
    const line = bytes.indexOf(10)
    return new Replay(JSON.parse(new TextDecoder().decode(bytes.subarray(0, line))), bytes.subarray(line + 1))
  }

  get tick() { return this.sim.tick }
  get events() { return this.sim.events }

  private rewind() {
    this.sim = new Sim(this.header.seed)
    this.inputs = Array.from({ length: SLOTS }, () => ({ buttons: 0, aim: 0, lag: 0 }))
  }

  step(): boolean {
    const now = this.steps[this.sim.tick]
    if (!now) return false
    let { at } = now
    for (let i = 0; i < SLOTS; i++) {
      if (!(now.mask & (1 << i))) continue
      this.inputs[i] = { buttons: this.data[at]!, aim: this.data[at + 1]!, lag: this.data[at + 2]! }
      at += 3
    }
    this.before = this.sim.players.map((p) => ({ ...p }))
    this.sim.step(this.inputs)
    return true
  }

  /** Going back is playing from the beginning: it takes some milliseconds. */
  seek(tick: number) {
    if (tick < this.sim.tick) this.rewind()
    while (this.sim.tick < tick && this.step());
  }

  /** Compares the end with what the server had. */
  verify(): boolean {
    const copy = new Replay(this.header, this.data)
    copy.seek(this.header.ticks)
    return copy.sim.hash() === this.header.hash
  }

  names(): string[] {
    const out: string[] = []
    for (const n of this.header.names) if (n.tick <= this.sim.tick) out[n.slot] = n.name
    return out
  }

  picture(part: number): Picture {
    const players = this.sim.players.map((p, i) => {
      const from = this.before[i]!
      const jump = !from.on || Math.hypot(p.x - from.x, p.y - from.y) > 120 * 256
      const mix = (a: number, b: number) => (jump ? b : a + (b - a) * part)
      return { ...p, x: mix(from.x, p.x), y: mix(from.y, p.y), aim: this.inputs[i]!.aim }
    })
    const balls = this.sim.balls.map((b) => ({ key: `${b.id}`, owner: b.owner, big: b.big, x: b.x - b.vx * (1 - part), y: b.y - b.vy * (1 - part) }))
    return { players, balls, items: this.sim.items, tiles: this.sim.tiles, ghost: null }
  }
}
