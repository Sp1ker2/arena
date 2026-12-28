import { nobody, RADIUS, SLOTS, type Ball, type GameEvent, type Item, type Player } from '../sim/sim'

/** What the server tells 15 times a second: server/internal/game/room.go. */
export interface Snapshot {
  tick: number
  ack: number // the last of our inputs that is already in it
  queue: number // our inputs that wait for their turn
  players: Player[]
  aims: number[]
  balls: Ball[]
  items: Item[]
  tiles: [index: number, value: number][]
  events: GameEvent[]
}
export interface Name { tick: number; slot: number; name: string; bot: boolean }
export interface Score { slot: number; name: string; bot: boolean; score: number; kos: number; deaths: number }
export type Message =
  | { t: 'welcome'; slot: number; tiles: number[]; names: Name[]; length: number; room: number; ticket?: string }
  | { t: 'names'; names: Name[] }
  | { t: 'over'; id: string; scores: Score[]; next: number }
  | { t: 'pong' }

export function decode(buffer: ArrayBuffer, slot: number): Snapshot {
  const view = new DataView(buffer)
  let at = 1
  const u8 = () => view.getUint8(at++)
  const u16 = () => ((at += 2), view.getUint16(at - 2, true))
  const i16 = () => ((at += 2), view.getInt16(at - 2, true))
  const u32 = () => ((at += 4), view.getUint32(at - 4, true))
  const place = () => ({ x: u16() * 16, y: u16() * 16 })
  const ack = u32()
  const queue = u8()
  const own = { reload: u8(), dash: u8(), frozen: u8(), safe: u8(), big: u8(), triple: u8(), fast: u8() }
  const tick = u32()
  const on = u8()
  const aims: number[] = Array(SLOTS).fill(0)
  const players = Array.from({ length: SLOTS }, (_, i): Player => {
    if (!(on & (1 << i))) return nobody()
    const flags = u8()
    const hp = u8()
    aims[i] = u8()
    const p: Player = {
      ...nobody(), on: true, hp, x: u32(), y: u32(), vx: i16(), vy: i16(), score: u16(),
      frozen: flags & 1, safe: flags & 2, big: flags & 4, triple: flags & 8, fast: flags & 16,
    }
    return i === slot ? Object.assign(p, own) : p
  })
  const list = <T>(read: () => T) => Array.from({ length: u8() }, read)
  const balls = list((): Ball => {
    const id = u16()
    const owner = u8()
    return { id, owner: owner & 127, big: owner > 127, ...place(), vx: 0, vy: 0, life: 0 }
  })
  const items = list((): Item => ({ kind: u8(), ...place() }))
  const tiles = list((): [number, number] => [u16(), u8()])
  const events = list((): GameEvent => ({ kind: u8(), a: u8(), b: u8(), ...place() }))
  return { tick, ack, queue, players, aims, balls, items, tiles, events }
}

export function encodeInput(seq: number, seen: number, buttons: number, aim: number): ArrayBuffer {
  const view = new DataView(new ArrayBuffer(10))
  view.setUint32(0, seq, true)
  view.setUint32(4, Math.max(0, seen), true)
  view.setUint8(8, buttons)
  view.setUint8(9, aim)
  return view.buffer as ArrayBuffer
}
export const PIXEL = 256
export const RADIUS_PX = RADIUS / PIXEL
