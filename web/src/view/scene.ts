import type { Picture } from '../net/world'
import { COS, EventKind, H, ICE, ROCK, SIN, TILE, W, type GameEvent } from '../sim/sim'

const PX = TILE / 32
export const WORLD = { w: W * 32, h: H * 32 }
export const scarves = ['#e5383b', '#ff9f1c', '#2ec27e', '#3a86ff', '#9b5de5', '#f15bb5', '#00b8c4', '#a3b500']
const day = { ice: '#d5eef6', ice2: '#c3e4ef', scratch: '#ffffff', snow: '#ffffff', side: '#a9cbdc', rock: '#2f6b5e', rock2: '#1f4c45', shadow: 'rgba(30,70,100,.22)', text: '#14323f', back: '#a5d2e2' }
const night: typeof day = { ice: '#26396b', ice2: '#1e2f5c', scratch: '#6d8bd0', snow: '#dfe8ff', side: '#7f94cf', rock: '#1d5a55', rock2: '#0f3436', shadow: 'rgba(4,8,30,.45)', text: '#eef3ff', back: '#141f42' }

interface Bit { x: number; y: number; z: number; vx: number; vy: number; vz: number; life: number; size: number; color: string }
interface Mood { x: number; y: number; walk: number; lean: number; hurt: number; throwing: number }

/** Draws the field. Knows nothing about the net: gets a picture and events. */
export class Scene {
  dark = false
  names: string[] = []
  private ctx: CanvasRenderingContext2D
  private ground = document.createElement('canvas')
  private groundFor = ''
  private trails = document.createElement('canvas')
  private bits: Bit[] = []
  private words: { x: number; y: number; text: string; color: string; age: number }[] = []
  private moods: Mood[] = Array.from({ length: 8 }, () => ({ x: 0, y: 0, walk: 0, lean: 0, hurt: 0, throwing: 0 }))
  private flakes = Array.from({ length: 90 }, () => ({ x: Math.random(), y: Math.random(), s: 0.4 + Math.random() }))
  private shake = 0
  private last = 0
  private calm = matchMedia('(prefers-reduced-motion: reduce)')
  /** Where the field is on the screen, to turn the mouse into a direction. */
  camera = { x: 0, y: 0, scale: 1 }

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!
    this.trails.width = WORLD.w
    this.trails.height = WORLD.h
  }

  happen(events: GameEvent[], me: number) {
    const c = this.colors
    for (const e of events) {
      const [x, y] = [e.x / PX, e.y / PX]
      if (e.kind === EventKind.HitWall) this.burst(x, y, 7, c.snow, 60)
      else if (e.kind === EventKind.HitPlayer) {
        this.burst(x, y, 16, '#ffffff', 110)
        this.moods[e.b]!.hurt = 1
        if (e.b === me) this.shake = 6
        if (e.a === me) this.say(x, y - 30, '+1', scarves[me]!)
      } else if (e.kind === EventKind.KO) {
        this.burst(x, y, 40, '#ffffff', 170)
        this.shake = Math.max(this.shake, e.a === me || e.b === me ? 10 : 3)
        if (e.a === me) this.say(x, y - 34, '+3', scarves[me]!)
      } else if (e.kind === EventKind.Threw) this.moods[e.a]!.throwing = 1
      else if (e.kind === EventKind.Took) this.burst(x, y, 10, '#ffd84d', 80)
      else if (e.kind === EventKind.Appeared) this.burst(x, y, 14, c.scratch, 90)
    }
  }

  private get colors() { return this.dark ? night : day }

  private say(x: number, y: number, text: string, color: string) {
    this.words.push({ x, y, text, color, age: 0 })
  }

  private burst(x: number, y: number, n: number, color: string, speed: number) {
    if (this.calm.matches) n = Math.ceil(n / 4)
    for (let i = 0; i < n && this.bits.length < 500; i++) {
      const [a, v] = [Math.random() * 7, speed * (0.3 + Math.random())]
      this.bits.push({ x, y, z: 8 + Math.random() * 12, vx: Math.cos(a) * v, vy: Math.sin(a) * v * 0.7, vz: 40 + Math.random() * 90, life: 0.5 + Math.random() * 0.4, size: 1.5 + Math.random() * 3, color })
    }
  }

  draw(p: Picture, me: number, now: number) {
    const dt = Math.min(0.1, (now - this.last) / 1000)
    this.last = now
    const { ctx, canvas, colors: c } = this
    const ratio = Math.min(devicePixelRatio || 1, 2)
    const { clientWidth: w, clientHeight: h } = canvas
    if (!w || !h) return
    if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
      canvas.width = Math.round(w * ratio)
      canvas.height = Math.round(h * ratio)
    }
    // The whole field when it fits; on a phone the camera follows the player.
    const fit = Math.min(w / WORLD.w, h / WORLD.h)
    const scale = Math.max(fit, 0.8)
    const mine = p.players[me]
    const eye = mine?.on ? { x: mine.x / PX, y: mine.y / PX } : { x: WORLD.w / 2, y: WORLD.h / 2 }
    const along = (size: number, world: number, at: number) => (size >= world * scale ? (size / scale - world) / 2 : Math.min(0, Math.max(size / scale - world, size / scale / 2 - at)))
    const cam = { scale, x: along(w, WORLD.w, eye.x), y: along(h, WORLD.h, eye.y) }
    this.shake = this.calm.matches ? 0 : Math.max(0, this.shake - dt * 30)
    cam.x += (Math.random() - 0.5) * this.shake
    cam.y += (Math.random() - 0.5) * this.shake
    this.camera = cam
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.fillStyle = c.back
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.setTransform(ratio * scale, 0, 0, ratio * scale, cam.x * scale * ratio, cam.y * scale * ratio)

    this.drawGround(ratio * scale)
    this.drawTrails(p, dt)
    for (const item of p.items) this.drawItem(item.x / PX, item.y / PX, item.kind, now)
    if (p.ghost) {
      ctx.strokeStyle = c.text
      ctx.setLineDash([4, 4])
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.ellipse(p.ghost.x / PX, p.ghost.y / PX, 14, 12, 0, 0, 7)
      ctx.stroke()
      ctx.setLineDash([])
    }
    // From far to near, so that walls hide who stands behind them.
    const order = p.players.map((_, i) => i).filter((i) => p.players[i]!.on).sort((a, b) => p.players[a]!.y - p.players[b]!.y)
    let next = 0
    for (let row = 0; row < H; row++) {
      for (; next < order.length && p.players[order[next]!]!.y / PX < row * 32 + 32; next++) this.drawPenguin(p, order[next]!, order[next] === me, now, dt)
      this.drawWalls(p.tiles, row)
    }
    for (const b of p.balls) {
      const [x, y, r] = [b.x / PX, b.y / PX, b.big ? 9 : 5]
      ctx.fillStyle = c.shadow
      ctx.beginPath()
      ctx.ellipse(x, y + 3, r, r * 0.55, 0, 0, 7)
      ctx.fill()
      ctx.fillStyle = '#ffffff'
      ctx.strokeStyle = scarves[b.owner]!
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.arc(x, y - 10, r, 0, 7)
      ctx.fill()
      ctx.stroke()
    }
    this.drawBits(dt)
    this.drawSnow(w / scale, h / scale, dt)
  }

  private drawGround(scale: number) {
    const c = this.colors
    const key = `${this.dark}|${scale.toFixed(2)}`
    if (this.groundFor !== key) {
      this.groundFor = key
      this.ground.width = WORLD.w * scale
      this.ground.height = WORLD.h * scale
      const g = this.ground.getContext('2d')!
      g.scale(scale, scale)
      g.fillStyle = c.ice
      g.fillRect(0, 0, WORLD.w, WORLD.h)
      let seed = 5
      const r = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
      g.fillStyle = c.ice2
      for (let i = 0; i < 26; i++) {
        g.globalAlpha = 0.5
        g.beginPath()
        g.ellipse(r() * WORLD.w, r() * WORLD.h, 40 + r() * 130, 12 + r() * 40, -0.4, 0, 7)
        g.fill()
      }
      g.strokeStyle = c.scratch
      g.lineCap = 'round'
      for (let i = 0; i < 130; i++) {
        g.globalAlpha = 0.15 + r() * 0.35
        g.lineWidth = 0.6 + r()
        const [x, y, l, a] = [r() * WORLD.w, r() * WORLD.h, 20 + r() * 90, r() * 3]
        g.beginPath()
        g.moveTo(x, y)
        g.quadraticCurveTo(x + Math.cos(a) * l, y + Math.sin(a) * l + 10, x + Math.cos(a + 0.3) * l * 1.6, y + Math.sin(a + 0.3) * l * 1.6)
        g.stroke()
      }
    }
    this.ctx.drawImage(this.ground, 0, 0, WORLD.w, WORLD.h)
  }

  /** Marks of skates that slowly disappear. */
  private drawTrails(p: Picture, dt: number) {
    const g = this.trails.getContext('2d')!
    if (Math.random() < dt * 8) {
      g.globalCompositeOperation = 'destination-out'
      g.fillStyle = 'rgba(0,0,0,.05)'
      g.fillRect(0, 0, WORLD.w, WORLD.h)
      g.globalCompositeOperation = 'source-over'
    }
    g.strokeStyle = this.colors.scratch
    g.lineWidth = 1.4
    p.players.forEach((q, i) => {
      const m = this.moods[i]!
      const [x, y] = [q.x / PX, q.y / PX]
      const far = Math.hypot(x - m.x, y - m.y)
      if (q.on && !q.frozen && far > 0.4 && far < 40) {
        const [nx, ny] = [(-(y - m.y) / far) * 4, ((x - m.x) / far) * 4]
        g.globalAlpha = Math.min(0.8, far / 5)
        g.beginPath()
        for (const s of [-1, 1]) {
          g.moveTo(m.x + nx * s, m.y + ny * s + 4)
          g.lineTo(x + nx * s, y + ny * s + 4)
        }
        g.stroke()
        g.globalAlpha = 1
      }
      m.lean += (Math.max(-0.28, Math.min(0.28, (x - m.x) * 0.05)) - m.lean) * 0.2
      m.walk += far * 0.09
      m.x = x
      m.y = y
    })
    this.ctx.drawImage(this.trails, 0, 0)
  }

  private drawWalls(tiles: Uint8Array, row: number) {
    const { ctx, colors: c } = this
    for (let x = 0; x < W; x++) {
      const t = tiles[row * W + x]!
      if (t === ICE) continue
      const [px, py] = [x * 32, row * 32]
      if (t === ROCK) {
        if (row === 0 || row === H - 1 || x === 0 || x === W - 1) {
          // Snowdrifts around the rink.
          ctx.fillStyle = c.side
          ctx.fillRect(px - 0.5, py - 6, 33, 38)
          ctx.fillStyle = c.snow
          ctx.beginPath()
          ctx.ellipse(px + 16, py + 2, 21, 13, 0, 0, 7)
          ctx.fill()
          ctx.fillRect(px - 0.5, py + 2, 33, row === H - 1 || (row > 0 && (x === 0 || x === W - 1)) ? 31 : 16)
        } else this.drawTree(px + 16, py + 26)
        continue
      }
      const height = 7 + t * 6
      ctx.fillStyle = c.shadow
      ctx.fillRect(px + 3, py + 28, 32, 7)
      ctx.fillStyle = c.side
      ctx.beginPath()
      ctx.roundRect(px, py + 32 - height, 32, height, 4)
      ctx.fill()
      ctx.fillStyle = c.snow
      ctx.beginPath()
      // A wall that goes on below has no front side here.
      const [above, below] = [tiles[(row - 1) * W + x]!, tiles[(row + 1) * W + x]!].map((n) => n > ICE && n < ROCK)
      ctx.roundRect(px, py + (above ? 6 : 10) - height, 32, below ? 34 : 24, [above ? 0 : 7, above ? 0 : 7, 4, 4])
      ctx.fill()
      if (t < 3) {
        ctx.strokeStyle = c.side
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.moveTo(px + 8, py + 12 - height)
        ctx.lineTo(px + 15, py + 20 - height)
        ctx.lineTo(px + 12, py + 28 - height)
        if (t === 1) {
          ctx.moveTo(px + 26, py + 14 - height)
          ctx.lineTo(px + 19, py + 23 - height)
        }
        ctx.stroke()
      }
    }
  }

  private drawTree(x: number, y: number) {
    const { ctx, colors: c } = this
    ctx.fillStyle = c.shadow
    ctx.beginPath()
    ctx.ellipse(x + 3, y + 2, 17, 8, 0, 0, 7)
    ctx.fill()
    for (let i = 0; i < 3; i++) {
      const [w, top, bottom] = [17 - i * 4, y - 22 - i * 13, y - i * 13]
      ctx.fillStyle = i % 2 ? c.rock2 : c.rock
      ctx.beginPath()
      ctx.moveTo(x, top - 6)
      ctx.lineTo(x + w, bottom)
      ctx.quadraticCurveTo(x, bottom + 6, x - w, bottom)
      ctx.fill()
      ctx.fillStyle = c.snow
      ctx.beginPath()
      ctx.moveTo(x, top - 6)
      ctx.lineTo(x + w * 0.5, top + 9)
      ctx.quadraticCurveTo(x + 2, top + 5, x - w * 0.45, top + 9)
      ctx.fill()
    }
  }

  private drawItem(x: number, y: number, kind: number, now: number) {
    const { ctx, colors: c } = this
    const up = Math.sin(now / 300 + x) * 3
    ctx.fillStyle = c.shadow
    ctx.beginPath()
    ctx.ellipse(x, y + 6, 11, 5, 0, 0, 7)
    ctx.fill()
    ctx.save()
    ctx.translate(x, y - 8 + up)
    ctx.fillStyle = '#ffd84d'
    ctx.strokeStyle = '#8a5a00'
    ctx.lineWidth = 2
    ctx.beginPath()
    ctx.arc(0, 0, 13, 0, 7)
    ctx.fill()
    ctx.stroke()
    ctx.fillStyle = kind === 0 ? '#d3202a' : '#ffffff'
    ctx.beginPath()
    if (kind === 0) {
      ctx.moveTo(0, 7)
      ctx.bezierCurveTo(-13, -2, -6, -10, 0, -3)
      ctx.bezierCurveTo(6, -10, 13, -2, 0, 7)
    } else if (kind === 1) ctx.arc(0, 0, 8, 0, 7)
    else if (kind === 2) for (const [a, b] of [[-5, 3], [5, 3], [0, -5]] as const) {
      ctx.moveTo(a + 4, b)
      ctx.arc(a, b, 4, 0, 7)
    } else {
      ctx.moveTo(-3, -9); ctx.lineTo(3, -9); ctx.lineTo(3, -1); ctx.lineTo(9, 2); ctx.lineTo(9, 5); ctx.lineTo(-4, 5); ctx.closePath()
    }
    ctx.fill()
    ctx.stroke()
    ctx.restore()
  }

  private drawPenguin(p: Picture, i: number, mine: boolean, now: number, dt: number) {
    const { ctx, colors: c } = this
    const q = p.players[i]!
    const m = this.moods[i]!
    const [x, y] = [q.x / PX, q.y / PX]
    m.hurt = Math.max(0, m.hurt - dt * 4)
    m.throwing = Math.max(0, m.throwing - dt * 5)
    const a = ((Math.round(q.aim) % 256) + 256) % 256
    const [lx, ly] = [COS[a]! / 1024, SIN[a]! / 1024]
    ctx.save()
    ctx.translate(x, y)
    ctx.fillStyle = c.shadow
    ctx.beginPath()
    ctx.ellipse(1, 7, 14, 7, 0, 0, 7)
    ctx.fill()
    if (mine) {
      ctx.strokeStyle = scarves[i]!
      ctx.lineWidth = 2.5
      ctx.beginPath()
      ctx.ellipse(0, 6, 18, 10, 0, 0, 7)
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(lx * 24, 4 + ly * 20)
      ctx.lineTo(lx * 34, 4 + ly * 30)
      ctx.stroke()
    }
    if (q.safe) ctx.globalAlpha = 0.55 + Math.sin(now / 60) * 0.3
    const waddle = Math.sin(m.walk) * 0.09
    ctx.rotate(m.lean + waddle)
    const squash = 1 - m.hurt * 0.18
    ctx.scale(1 / squash, squash)
    // Feet
    ctx.fillStyle = '#ff9f1c'
    for (const s of [-1, 1]) {
      ctx.beginPath()
      ctx.ellipse(s * 5.500, 6 + Math.sin(m.walk) * s * 1.500, 4.500, 2.500, 0, 0, 7)
      ctx.fill()
    }
    // Body, belly, wings
    ctx.fillStyle = m.hurt > 0.4 ? '#ffffff' : '#26324f'
    ctx.beginPath()
    ctx.ellipse(0, -8, 12, 16, 0, 0, 7)
    ctx.fill()
    for (const s of [-1, 1]) {
      const reach = m.throwing && s * lx >= 0 ? m.throwing : 0
      ctx.beginPath()
      ctx.ellipse(s * (12 + reach * 5), -7 - reach * 7, 3.500, 8, s * (-0.35 - reach * 1.3), 0, 7)
      ctx.fill()
    }
    if (ly > -0.75) {
      ctx.fillStyle = '#ffffff'
      ctx.beginPath()
      ctx.ellipse(lx * 3, -5, 8.500, 11, 0, 0, 7)
      ctx.fill()
      for (const s of [-1, 1]) {
        ctx.fillStyle = '#ffffff'
        ctx.beginPath()
        ctx.arc(lx * 4 + s * 4, -16 + ly * 1.500, 3.400, 0, 7)
        ctx.fill()
        ctx.fillStyle = '#10182b'
        ctx.beginPath()
        ctx.arc(lx * 5.500 + s * 4, -16 + ly * 2.500, 1.700, 0, 7)
        ctx.fill()
      }
      ctx.fillStyle = '#ff9f1c'
      ctx.beginPath()
      ctx.ellipse(lx * 7, -11.500 + ly * 2, 4, 2.600, 0, 0, 7)
      ctx.fill()
    }
    // Scarf with a loose end that flies behind
    ctx.strokeStyle = scarves[i]!
    ctx.lineCap = 'round'
    ctx.lineWidth = 5
    ctx.beginPath()
    ctx.ellipse(0, -8, 9.500, 4, 0, 0.1, 3.04)
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(-lx * 8, -6)
    ctx.quadraticCurveTo(-lx * 14 - m.lean * 20, -4 + Math.sin(now / 120 + i) * 2, -lx * 16 - m.lean * 50, 1 + Math.sin(now / 90 + i) * 3)
    ctx.stroke()
    if (q.frozen) {
      ctx.fillStyle = 'rgba(140,215,255,.62)'
      ctx.strokeStyle = '#ffffff'
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.roundRect(-17, -28, 34, 38, 5)
      ctx.fill()
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(-10, -20)
      ctx.lineTo(-4, -24)
      ctx.moveTo(-11, -13)
      ctx.lineTo(1, -22)
      ctx.stroke()
    }
    ctx.restore()
    ctx.globalAlpha = 1
    ctx.font = '600 13px "Onest Variable", system-ui, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'alphabetic'
    ctx.lineWidth = 3.500
    ctx.lineJoin = 'round'
    ctx.strokeStyle = c.ice
    ctx.fillStyle = c.text
    ctx.strokeText(this.names[i] ?? '', x, y - 38)
    ctx.fillText(this.names[i] ?? '', x, y - 38)
    if (!q.frozen) for (let n = 0; n < 3; n++) {
      ctx.fillStyle = n < q.hp ? scarves[i]! : c.side
      ctx.beginPath()
      ctx.arc(x + (n - 1) * 9, y - 31, 3, 0, 7)
      ctx.fill()
    }
  }

  private drawBits(dt: number) {
    const { ctx } = this
    this.bits = this.bits.filter((b) => (b.life -= dt) > 0)
    for (const b of this.bits) {
      b.x += b.vx * dt
      b.y += b.vy * dt
      b.z = Math.max(0, b.z + b.vz * dt)
      b.vz -= 420 * dt
      ctx.globalAlpha = Math.min(1, b.life * 3)
      ctx.fillStyle = b.color
      ctx.beginPath()
      ctx.arc(b.x, b.y - b.z, b.size, 0, 7)
      ctx.fill()
    }
    this.words = this.words.filter((w) => (w.age += dt) < 0.9)
    ctx.font = '22px "Rubik Mono One", sans-serif'
    ctx.textAlign = 'center'
    for (const w of this.words) {
      ctx.globalAlpha = Math.min(1, (0.9 - w.age) * 3)
      ctx.lineWidth = 5
      ctx.strokeStyle = '#ffffff'
      ctx.fillStyle = w.color
      ctx.strokeText(w.text, w.x, w.y - w.age * 40)
      ctx.fillText(w.text, w.x, w.y - w.age * 40)
    }
    ctx.globalAlpha = 1
  }

  private drawSnow(w: number, h: number, dt: number) {
    const { ctx, camera } = this
    ctx.fillStyle = '#ffffff'
    for (const f of this.flakes) {
      if (!this.calm.matches) {
        f.y = (f.y + dt * 0.07 * f.s) % 1
        f.x = (f.x + dt * 0.02 * Math.sin(f.y * 9 + f.s * 9) + 1) % 1
      }
      ctx.globalAlpha = 0.75
      ctx.beginPath()
      ctx.arc(f.x * w - camera.x, f.y * h - camera.y, f.s * 1.8, 0, 7)
      ctx.fill()
    }
    ctx.globalAlpha = 1
  }
}
