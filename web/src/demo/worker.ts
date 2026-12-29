import { all, save, type Files } from './files'

// The server of the game, built as WebAssembly, lives here: rooms, rules, bots.
interface Arena { open(line: number): void; message(line: number, data: string | Uint8Array): void; close(line: number): void; hold(stop: boolean): void }
declare const self: {
  postMessage(news: News, move?: Transferable[]): void
  onmessage: (e: MessageEvent<Order>) => void
  arena: Arena
  host: { seconds: number; files: Files; send(line: number, data: string | Uint8Array<ArrayBuffer>): void; closed(line: number, code: number): void; changed(name: string, data: Uint8Array | null): void; started(): void }
  Go: new () => { importObject: WebAssembly.Imports; run(instance: WebAssembly.Instance): Promise<void> }
}
export type Order = { open: number } | { line: number; data: string | ArrayBuffer } | { close: number } | { hold: boolean }
export type News = { kind: 'progress'; loaded: number; total: number } | { kind: 'started' } | { kind: 'failed' } | { kind: 'message'; line: number; data: string | ArrayBuffer } | { kind: 'closed'; line: number; code: number }

const folder = import.meta.env.BASE_URL + import.meta.env.VITE_ENGINE + '/'
const tell = (news: News, move: Transferable[] = []) => self.postMessage(news, move)

async function code() {
  const response = await fetch(`${folder}arena.wasm.gz`)
  if (!response.ok || !response.body) throw new Error(String(response.status))
  const total = Number(response.headers.get('Content-Length')) || 0
  let loaded = 0
  const counter = new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    transform(piece, next) {
      loaded += piece.length
      tell({ kind: 'progress', loaded, total })
      next.enqueue(piece)
    },
  })
  return new Response(response.body.pipeThrough(counter).pipeThrough(new DecompressionStream('gzip')), { headers: { 'Content-Type': 'application/wasm' } })
}

self.onmessage = (event) => {
  if (event.origin !== '') return // the page that has started this thread has none, anybody else has
  const { data } = event
  if ('open' in data) self.arena.open(data.open)
  else if ('close' in data) self.arena.close(data.close)
  else if ('hold' in data) self.arena.hold(data.hold)
  else self.arena.message(data.line, typeof data.data === 'string' ? data.data : new Uint8Array(data.data))
}

async function start() {
  const [wasm, files] = await Promise.all([code(), all(), import(/* @vite-ignore */ `${folder}wasm_exec.js`)])
  let writing: Promise<void> = Promise.resolve()
  self.host = {
    seconds: 150,
    files,
    send: (line, data) => (typeof data === 'string' ? tell({ kind: 'message', line, data }) : tell({ kind: 'message', line, data: data.buffer }, [data.buffer])),
    closed: (line, code) => tell({ kind: 'closed', line, code }),
    changed: (name, data) => (writing = writing.then(() => save(name, data))),
    started: () => void writing.then(() => tell({ kind: 'started' })),
  }
  const go = new self.Go()
  const { instance } = await WebAssembly.instantiateStreaming(wasm, go.importObject)
  await go.run(instance) // until the page is closed
  throw new Error('the server has stopped')
}
start().catch(() => tell({ kind: 'failed' }))
