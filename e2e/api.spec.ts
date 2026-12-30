import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import Ajv2020 from 'ajv/dist/2020.js'

// Every answer and every message of the running server must be exactly what the documentation promises.
const doc = JSON.parse(readFileSync('../web/public/docs/openapi.json', 'utf8'))
const live = doc.paths['/api/live'].get
const ajv = new Ajv2020({ strict: false, allErrors: true })
ajv.addSchema({ $id: 'doc', components: doc.components })
function fits(schema: unknown, answer: unknown, what: string) {
  const check = ajv.compile(JSON.parse(JSON.stringify(schema).replaceAll('"#/components', '"doc#/components')))
  expect(check(answer), `${what}: ${JSON.stringify(answer)?.slice(0, 300)} ${ajv.errorsText(check.errors)}`).toBe(true)
}
const answerOf = (path: string) => doc.paths[path].get.responses[200].content['application/json'].schema

interface Field { name: string; type: 'u8' | 'u16' | 'i16' | 'u32' | 'list'; by?: string; fields?: Field[] }
type Values = any
const bits = (n: number) => [...n.toString(2)].filter((b) => b === '1').length
/** Reads a binary message by the layout from the documentation, to the last byte. */
function read(layout: Field[], data: Buffer): Values {
  let at = 0
  const number = {
    u8: () => data.readUInt8((at += 1) - 1), u16: () => data.readUInt16LE((at += 2) - 2),
    i16: () => data.readInt16LE((at += 2) - 2), u32: () => data.readUInt32LE((at += 4) - 4),
  }
  const all = (fields: Field[]) => {
    const out: Values = {}
    for (const f of fields) {
      if (f.type === 'list') out[f.name] = Array.from({ length: f.by ? bits(out[f.by]) : number.u8() }, () => all(f.fields!))
      else out[f.name] = number[f.type]()
    }
    return out
  }
  const out = all(layout)
  expect(at, 'the whole message is described').toBe(data.length)
  return out
}

test('the example of a bot plays, and all it gets is described', async ({ page, request, baseURL }) => {
  test.setTimeout(120_000)
  const texts: Values[] = []
  const pictures: Values[] = []
  const presses: Values[] = []
  const wrong: string[] = []
  const attempt = (action: () => void) => { try { action() } catch (e) { wrong.push(String(e)) } }
  page.on('websocket', (socket) => {
    socket.on('framereceived', ({ payload }) => attempt(() => {
      if (typeof payload !== 'string') return void pictures.push(read(live['x-binary'].server, payload))
      const m = JSON.parse(payload)
      fits({ $ref: '#/components/schemas/FromServer' }, m, 'from the server')
      texts.push(m)
    }))
    socket.on('framesent', ({ payload }) => attempt(() => {
      if (typeof payload === 'string') fits({ $ref: '#/components/schemas/FromClient' }, JSON.parse(payload), 'from us')
      else presses.push(read(live['x-binary'].client, payload))
    }))
  })
  await page.goto('/docs/')
  await page.evaluate(live['x-stream'].JavaScript.replaceAll('localhost:8110', new URL(baseURL!).host).replace('const live', 'var live') + '\n;0')
  const say = (t: string) => page.evaluate((t) => (window as Values).live.send(JSON.stringify({ t })), t)
  const mine = () => texts.findLast((m) => m.t === 'welcome' && m.slot >= 0)
  await expect.poll(() => mine()?.slot ?? -1).toBeGreaterThanOrEqual(0)
  await expect.poll(() => pictures.at(-1)?.ack ?? 0, { timeout: 40_000 }).toBeGreaterThan(60)
  expect(presses.at(-1).seq).toBeGreaterThan(60)

  // The numbers have sense: everybody is on the field, and our bot looks where it has asked to.
  const { players, on, ack, tick, queue } = pictures.at(-1)
  for (const p of players) {
    expect(p.x / 256).toBeLessThan(40 * 32)
    expect(p.y / 256).toBeLessThan(24 * 32)
    expect(p.hp).toBeLessThanOrEqual(3)
  }
  const { slot, length, names } = mine()
  expect(names.find((n: Values) => n.slot === slot).name).toBe('Бот Оленка')
  expect(on & (1 << slot)).toBeTruthy()
  expect(players[bits(on & ((1 << slot) - 1))].aim, `ack ${ack}, queue ${queue}`).toBe(ack % 256)
  expect(tick).toBeLessThanOrEqual(length)

  await say('ping')
  await expect.poll(() => texts.some((m) => m.t === 'pong')).toBe(true)
  if (length <= 30 * 30) { // MATCH_SECONDS=30, as in CI: the end of the match is near
    await expect.poll(() => texts.some((m) => m.t === 'over'), { timeout: 45_000 }).toBe(true)
    const { id } = texts.find((m) => m.t === 'over')
    await expect.poll(async () => (await (await request.get('/api/matches')).json()).map((m: Values) => m.id)).toContain(id)
  }
  await say('leave')
  await expect.poll(() => texts.findLast((m) => m.t === 'welcome').slot).toBe(-1)
  expect(wrong).toEqual([])

  // The list, and the record: a line of JSON, then a byte for a step and three for everybody who has changed something.
  const list = await (await request.get('/api/matches')).json()
  fits(answerOf('/api/matches'), list, 'matches')
  if (list.length) {
    const file = await (await request.get(`/api/matches/${list[0].id}`)).body()
    const end = file.indexOf(10)
    expect(JSON.parse(file.subarray(0, end).toString())).toEqual(list[0])
    let at = end + 1
    for (let i = 0; i < list[0].ticks; i++) at += 1 + 3 * bits(file[at]!)
    expect(at).toBe(file.length)
  }
  const lost = await request.get('/api/matches/1111111111111-1')
  expect(lost.status()).toBe(404)
  expect((await lost.text()).trim()).toBe(doc.components.responses.e404.content['text/plain'].schema.example)
  fits(answerOf('/api/health'), await (await request.get('/api/health')).json(), 'health')
})

test('the page of the documentation sends a request', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('link', { name: 'API', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'API Арени' })).toBeVisible()
  const health = page.locator('#health')
  await health.getByText('Спробувати').click()
  await health.getByRole('button', { name: 'Надіслати' }).click()
  await expect(health.locator('.answer .ok')).toHaveText(/^200 /)
  await expect(health.locator('.answer pre')).toContainText('step_ms')
})
