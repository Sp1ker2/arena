import { expect, test } from 'vitest'
import { Button, RATE, Sim, SLOTS, type Input } from '../sim/sim'
import { decode, encodeInput, type Snapshot } from './protocol'
import { World } from './world'

const now = (step: number) => (step * 1000) / RATE
const LATE = 6 // steps one way

/** A server and a browser with a slow net between them. */
function play(steps: number, predict: boolean, press: (step: number) => number, disturb?: (sim: Sim, step: number) => void) {
  const sim = new Sim(7)
  const inputs: Input[] = Array.from({ length: SLOTS }, () => ({ buttons: 0, aim: 0, lag: 0 }))
  inputs[0]!.buttons = Button.Enter
  sim.step(inputs)
  const world = new World()
  world.reset(0, [...sim.tiles])
  world.tricks.predict = predict
  const up: { at: number; seq: number; buttons: number }[] = []
  const down: { at: number; s: Snapshot }[] = []
  let ack = 0
  const seen: { own: number; server: number; correction: number }[] = []
  for (let step = 0; step < steps; step++) {
    for (; down[0]?.at === step; down.shift()) world.receive(down[0]!.s, now(step))
    if (world.latest) {
      const { seq } = world.step(press(step), 0, now(step))
      up.push({ at: step + LATE, seq, buttons: press(step) })
    }
    if (up[0]?.at === step) {
      const { seq, buttons } = up.shift()!
      ack = seq
      inputs[0] = { buttons, aim: 0, lag: 0 }
    } else inputs[0] = { buttons: 0, aim: 0, lag: 0 }
    disturb?.(sim, step)
    sim.step(inputs)
    if (step % 2 === 0) down.push({ at: step + LATE, s: { tick: sim.tick, ack, queue: 1, players: structuredClone(sim.players), aims: Array(SLOTS).fill(0), balls: [], items: [], tiles: [], events: [] } })
    seen.push({ own: world.picture(now(step), 1).players[0]?.x ?? 0, server: sim.players[0]!.x, correction: world.correction })
  }
  return { seen, world, sim }
}
const wander = (step: number) => [Button.Right, Button.Down, Button.Left | Button.Dash, Button.Up][Math.floor(step / 17) % 4]!

test('with a slow net our player moves at once and is never corrected', () => {
  const { seen } = play(400, true, wander)
  expect(Math.max(...seen.slice(20).map((s) => s.correction))).toBe(0)
  const start = seen.findIndex((s) => s.own !== seen[20]!.own && s.own > 0)
  const server = seen.findIndex((s, i) => i > 13 && s.server !== seen[0]!.server)
  expect(server - start).toBeGreaterThanOrEqual(LATE - 1)
})

test('without prediction the same player is late', () => {
  const [quick, slow] = [play(200, true, wander), play(200, false, wander)]
  const first = (r: ReturnType<typeof play>) => r.seen.findIndex((s, i) => i > 13 && s.own > r.seen[12]!.own + 256)
  expect(first(slow) - first(quick)).toBeGreaterThan(LATE)
})

test('after a push by the server the places agree again', () => {
  const { seen, world, sim } = play(300, true, (s) => (s < 200 ? wander(s) : 0), (sim, step) => {
    if (step === 100) sim.players[0]!.vx += 2000
  })
  expect(Math.max(...seen.map((s) => s.correction))).toBeGreaterThan(1)
  expect(world.own.x).toBe(sim.players[0]!.x)
})

test('input is packed as the server reads it', () => {
  expect([...new Uint8Array(encodeInput(258, 3, 17, 200))]).toEqual([2, 1, 0, 0, 3, 0, 0, 0, 17, 200])
})

test('an empty picture is read to the end', () => {
  const bytes = new Uint8Array(1 + 5 + 7 + 4 + 1 + 4)
  bytes[1] = 9
  bytes[13] = 40
  expect(decode(bytes.buffer, -1)).toMatchObject({ ack: 9, tick: 40, balls: [], items: [], tiles: [], events: [] })
})
