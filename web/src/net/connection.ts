import type { Message } from './protocol'

/** A WebSocket that can pretend to be slow, in both directions. */
export class Connection {
  /** Extra time for the way there and back, and its random part, in ms. */
  delay = 0
  jitter = 0
  ping = 0
  /** Gives back our place in the match after a lost connection. */
  ticket = ''
  private socket?: WebSocket
  private closed = false
  private retries = 0
  private busyUntil = { in: 0, out: 0 }
  private asked = 0
  private timer: ReturnType<typeof setInterval>

  constructor(private on: { text(m: Message): void; binary(b: ArrayBuffer): void; state(online: boolean): void }) {
    this.connect()
    this.timer = setInterval(() => {
      this.asked = performance.now()
      this.send(JSON.stringify({ t: 'ping' }))
    }, 1000)
  }

  private connect() {
    const socket = new WebSocket(`${location.origin.replace('http', 'ws')}/api/live`)
    socket.binaryType = 'arraybuffer'
    this.socket = socket
    socket.onopen = () => {
      this.retries = 0
      socket.send(JSON.stringify({ t: 'hello', ticket: this.ticket }))
      this.on.state(true)
    }
    socket.onmessage = ({ data }) => this.later('in', () => {
      if (this.socket !== socket || this.closed) return
      if (typeof data !== 'string') return this.on.binary(data)
      const m: Message = JSON.parse(data)
      if (m.t === 'pong') this.ping = Math.round(this.ping ? this.ping * 0.6 + (performance.now() - this.asked) * 0.4 : performance.now() - this.asked)
      else this.on.text(m)
    })
    socket.onclose = () => {
      if (this.closed) return
      this.on.state(false)
      setTimeout(() => this.closed || this.connect(), Math.min(8000, 400 * 2 ** this.retries++) * (0.5 + Math.random() / 2))
    }
  }

  /** Messages are late but never overtake each other, as in a real TCP connection. */
  private later(way: 'in' | 'out', action: () => void) {
    const now = performance.now()
    const wait = this.delay / 2 + Math.random() * this.jitter
    if (!wait && this.busyUntil[way] <= now) return action()
    this.busyUntil[way] = Math.max(this.busyUntil[way], now + wait)
    setTimeout(action, this.busyUntil[way] - now)
  }

  send(data: string | ArrayBuffer) {
    const socket = this.socket
    this.later('out', () => socket?.readyState === WebSocket.OPEN && socket.send(data))
  }

  close() {
    this.closed = true
    clearInterval(this.timer)
    this.socket?.close()
  }
}
