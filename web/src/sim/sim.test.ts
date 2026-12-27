import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { Button, Sim, SLOTS, type Input } from './sim'

interface Recorded { seed: number; inputs: number[]; hashes: number[] }

// The same matches are run by the server: server/internal/sim/sim_test.go.
test('matches go exactly as on the server', () => {
  const all: Recorded[] = JSON.parse(readFileSync('../testdata/matches.json', 'utf8'))
  expect(all.length).toBeGreaterThan(4)
  all.forEach((m, n) => {
    const sim = new Sim(m.seed)
    const inputs: Input[] = Array.from({ length: SLOTS }, () => ({ buttons: 0, aim: 0, lag: 0 }))
    let next = 0
    for (let step = 0; step < 1500; step++) {
      for (; m.inputs[next] === step; next += 5) {
        const [, slot, buttons, aim, lag] = m.inputs.slice(next, next + 5) as [number, number, number, number, number]
        inputs[slot] = { buttons, aim, lag }
      }
      sim.step(inputs)
      for (const i of inputs) i.buttons &= ~(Button.Enter | Button.Leave)
      if (step % 50 === 49) expect(sim.hash(), `match ${n}, step ${step}`).toBe(m.hashes[(step - 49) / 50])
    }
  })
})
