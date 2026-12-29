import { expect, test, vi } from 'vitest'
import { headers } from './files'
import { server, state, type Port } from './server'
import type { News, Order } from './worker'

vi.stubGlobal('DecompressionStream', class {})
const soon = () => new Promise((r) => setTimeout(r, 5))

class Fake implements Port {
  static all: Fake[] = []
  static starts = true
  onmessage: Port['onmessage'] = null
  onerror: Port['onerror'] = null
  orders: Order[] = []
  constructor() {
    Fake.all.push(this)
    setTimeout(() => this.say({ kind: Fake.starts ? 'started' : 'failed' }))
  }
  say(data: News) { this.onmessage?.({ data } as MessageEvent<News>) }
  postMessage(order: Order) { this.orders.push(order) }
  terminate() {}
}

test('a socket leads to the server in the worker, and only while it is open', async () => {
  const game = server(() => new Fake())
  const socket = game.connect()
  const seen: unknown[] = []
  socket.onopen = () => (seen.push('open'), socket.send('hello'))
  socket.onmessage = ({ data }) => seen.push(data)
  socket.onclose = ({ code }) => seen.push(code)
  await soon()
  const worker = Fake.all.at(-1)!
  worker.say({ kind: 'message', line: 1, data: 'welcome' })
  worker.say({ kind: 'message', line: 9, data: 'for another one' })
  worker.say({ kind: 'closed', line: 1, code: 1008 })
  worker.say({ kind: 'message', line: 1, data: 'too late' })
  expect(seen).toEqual(['open', 'welcome', 1008])
  expect(worker.orders).toEqual([{ open: 1 }, { line: 1, data: 'hello' }])

  const second = game.connect()
  await soon()
  second.close()
  await soon()
  expect(second.readyState).toBe(WebSocket.CLOSED)
  expect(worker.orders.slice(2)).toEqual([{ open: 2 }, { close: 2 }])
})

test('a server that did not start is started by the next connection', async () => {
  Fake.starts = false
  const game = server(() => new Fake())
  const before = Fake.all.length
  const lost = new Promise((r) => (game.connect().onclose = (e) => r(e.code)))
  expect(await lost).toBe(1006)
  expect(state.stage).toBe('failed')
  Fake.starts = true
  const open = new Promise<void>((r) => (game.connect().onopen = r))
  await open
  expect(state.stage).toBe('ready')
  expect(Fake.all.length).toBe(before + 2)
})

test('the list shows the newest matches and nothing else', () => {
  const file = (id: string) => new TextEncoder().encode(`{"id":"${id}"}\n\u0001\u0002`)
  const files = { '1-1.match': file('1-1'), '3-1.match': file('3-1'), '2-1.match': file('2-1'), '0001.paused': file('secret') }
  expect(headers(files, 2).map((h) => h.id)).toEqual(['3-1', '2-1'])
})
