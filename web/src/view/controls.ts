import { Button, direction } from '../sim/sim'

export interface Stick { x: number; y: number; from: [number, number]; id: number }

/** Keyboard and mouse, or two thumbs on a screen. */
export class Controls {
  aim = 0
  left: Stick | null = null
  right: Stick | null = null
  private keys = new Set<string>()
  private mouse: [number, number] | null = null
  private pressed = 0 // since the last step: a quick click must not be lost
  private stop = new AbortController()
  active = false

  constructor(canvas: HTMLCanvasElement) {
    const on = { signal: this.stop.signal }
    addEventListener('keydown', (e) => {
      if (!this.active || e.target instanceof HTMLInputElement) return
      this.keys.add(e.code)
      if (e.code === 'Space') this.pressed |= Button.Fire
      if (e.code.startsWith('Shift')) this.pressed |= Button.Dash
      if (/^(Arrow|Space)/.test(e.code)) e.preventDefault()
    }, on)
    addEventListener('keyup', (e) => this.keys.delete(e.code), on)
    addEventListener('blur', () => {
      this.keys.clear()
      this.left = this.right = null
    }, on)
    canvas.addEventListener('contextmenu', (e) => e.preventDefault(), on)
    canvas.addEventListener('pointerdown', (e) => {
      if (!this.active) return
      ;(document.activeElement as HTMLElement | null)?.blur() // or Space would press the last button
      canvas.setPointerCapture(e.pointerId)
      if (e.pointerType === 'mouse') {
        this.mouse = [e.offsetX, e.offsetY]
        this.keys.add(e.button === 2 ? 'ShiftLeft' : 'Mouse')
        this.pressed |= e.button === 2 ? Button.Dash : Button.Fire
        return
      }
      const stick: Stick = { x: 0, y: 0, from: [e.offsetX, e.offsetY], id: e.pointerId }
      if (e.offsetX < canvas.clientWidth / 2) this.left ??= stick
      else this.right ??= stick
    }, on)
    canvas.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'mouse') {
        this.mouse = [e.offsetX, e.offsetY]
        return
      }
      const stick = this.stick(e.pointerId)
      if (!stick) return
      const [dx, dy] = [e.offsetX - stick.from[0], e.offsetY - stick.from[1]]
      const k = Math.max(1, Math.hypot(dx, dy) / 46)
      stick.x = dx / k
      stick.y = dy / k
    }, on)
    const up = (e: PointerEvent) => {
      if (e.pointerType === 'mouse') {
        this.keys.delete('Mouse')
        this.keys.delete('ShiftLeft')
      } else if (this.left?.id === e.pointerId) this.left = null
      else if (this.right?.id === e.pointerId) this.right = null
    }
    canvas.addEventListener('pointerup', up, on)
    canvas.addEventListener('pointercancel', up, on)
  }

  private stick(id: number) { return [this.left, this.right].find((s) => s?.id === id) }

  dash() { this.pressed |= Button.Dash }

  /** Buttons of this step. `x`, `y` is our player on the screen. */
  read(x: number, y: number): number {
    if (!this.active) return 0
    const { keys } = this
    const has = (...codes: string[]) => codes.some((c) => keys.has(c))
    let b = this.pressed
    this.pressed = 0
    // By the place on the keyboard: works in the Russian layout too.
    if (has('KeyW', 'ArrowUp')) b |= Button.Up
    if (has('KeyS', 'ArrowDown')) b |= Button.Down
    if (has('KeyA', 'ArrowLeft')) b |= Button.Left
    if (has('KeyD', 'ArrowRight')) b |= Button.Right
    if (has('Space', 'Mouse')) b |= Button.Fire
    if (has('ShiftLeft', 'ShiftRight')) b |= Button.Dash
    if (this.left) {
      const { x: dx, y: dy } = this.left
      const size = Math.hypot(dx, dy)
      if (size > 12) {
        if (dx / size > 0.38) b |= Button.Right
        if (dx / size < -0.38) b |= Button.Left
        if (dy / size > 0.38) b |= Button.Down
        if (dy / size < -0.38) b |= Button.Up
      }
    }
    if (this.right && Math.hypot(this.right.x, this.right.y) > 14) {
      this.aim = direction(this.right.x, this.right.y)
      b |= Button.Fire
    } else if (this.mouse) this.aim = direction(this.mouse[0] - x, this.mouse[1] - y)
    return b
  }

  destroy() { this.stop.abort() }
}
