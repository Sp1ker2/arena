import { reactive } from 'vue'
import type { News, Order } from './worker'

export const state = reactive({ stage: 'start' as 'start' | 'ready' | 'failed' | 'old', loaded: 0, total: 0 })

export interface Port { postMessage(order: Order, move?: Transferable[]): void; terminate(): void; onmessage: ((e: MessageEvent<News>) => void) | null; onerror: ((e: ErrorEvent) => void) | null }

/** Looks like a WebSocket, but leads to the server in the worker. */
export interface Socket {
  readyState: number
  binaryType: string
  onopen: (() => void) | null
  onmessage: ((e: { data: string | ArrayBuffer }) => void) | null
  onclose: ((e: { code: number }) => void) | null
  send(data: string | ArrayBuffer): void
  close(): void
}

export function server(create: () => Port) {
  let worker: Port | undefined
  let started: Promise<boolean> | undefined
  let last = 0
  const sockets = new Map<number, (news: News) => void>()

  /** The first connection starts the server. If it fails, the next one tries again. */
  function start() {
    return (started ??= new Promise((done) => {
      if (typeof DecompressionStream === 'undefined' || typeof WebAssembly === 'undefined') {
        state.stage = 'old'
        return done(false)
      }
      state.loaded = state.total = 0
      const mine = (worker = create())
      const fail = () => {
        mine.terminate()
        started = undefined
        state.stage = 'failed'
        done(false)
        for (const [line, hear] of [...sockets]) hear({ kind: 'closed', line, code: 1006 })
      }
      mine.onerror = fail
      mine.onmessage = ({ data }) => {
        if (data.kind === 'progress') [state.stage, state.loaded, state.total] = ['start', data.loaded, data.total]
        else if (data.kind === 'started') {
          state.stage = 'ready'
          done(true)
        } else if (data.kind === 'failed') fail()
        else sockets.get(data.line)?.(data)
      }
    }))
  }

  function connect(): Socket {
    const line = ++last
    const end = (code: number) => {
      if (socket.readyState === WebSocket.CLOSED) return
      socket.readyState = WebSocket.CLOSED
      sockets.delete(line)
      socket.onclose?.({ code })
    }
    const socket: Socket = {
      readyState: WebSocket.CONNECTING, binaryType: 'arraybuffer', onopen: null, onmessage: null, onclose: null,
      send: (data) => worker!.postMessage({ line, data }),
      close: () => {
        if (socket.readyState === WebSocket.OPEN) worker!.postMessage({ close: line })
        setTimeout(end, 0, 1000)
      },
    }
    void start().then((yes) => {
      if (socket.readyState !== WebSocket.CONNECTING) return
      if (!yes) return end(1006)
      sockets.set(line, (news) => {
        if (news.kind === 'message') socket.onmessage?.({ data: news.data })
        else if (news.kind === 'closed') end(news.code)
      })
      worker!.postMessage({ open: line })
      socket.readyState = WebSocket.OPEN
      socket.onopen?.()
    })
    return socket
  }
  /** Nobody looks: the game waits and does not warm the phone. */
  const hold = (stop: boolean) => void started?.then((yes) => yes && worker!.postMessage({ hold: stop }))
  return { start, connect, hold }
}
