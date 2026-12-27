import { EventKind, type GameEvent } from '../sim/sim'

/** Short sounds made from noise and tones: no files to load. */
export class Sound {
  on = true
  private ctx?: AudioContext
  private noise?: AudioBuffer

  /** Browsers allow sound only after a click. */
  wake() {
    try {
      this.ctx ??= new AudioContext()
      void this.ctx.resume()
    } catch {
      // No sound device: the game is fine without it.
    }
  }

  hear(events: GameEvent[], me: number) {
    for (const e of events) {
      const ours = e.a === me || e.b === me
      const loud = ours ? 1 : 0.25
      if (e.kind === EventKind.Threw) this.puff(1800, 0.07, 0.12 * loud)
      else if (e.kind === EventKind.HitWall) this.puff(700, 0.09, 0.14 * loud)
      else if (e.kind === EventKind.HitPlayer) this.puff(420, 0.16, 0.4 * loud)
      else if (e.kind === EventKind.KO) {
        this.puff(300, 0.3, 0.5 * loud)
        this.tone(e.b === me ? [330, 220, 150] : [520, 700, 940], 0.12 * loud)
      } else if (e.kind === EventKind.Took && e.a === me) this.tone([660, 990], 0.12)
    }
  }

  private puff(frequency: number, seconds: number, volume: number) {
    const ctx = this.ctx
    if (!ctx || !this.on || ctx.state !== 'running') return
    if (!this.noise) {
      this.noise = ctx.createBuffer(1, ctx.sampleRate / 2, ctx.sampleRate)
      const data = this.noise.getChannelData(0)
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1
    }
    const source = new AudioBufferSourceNode(ctx, { buffer: this.noise })
    const filter = new BiquadFilterNode(ctx, { type: 'bandpass', frequency, Q: 0.8 })
    source.connect(filter).connect(this.fade(volume, seconds, 0)).connect(ctx.destination)
    source.start()
    source.stop(ctx.currentTime + seconds)
  }

  private tone(notes: number[], volume: number) {
    const ctx = this.ctx
    if (!ctx || !this.on || ctx.state !== 'running') return
    notes.forEach((frequency, i) => {
      const o = new OscillatorNode(ctx, { type: 'triangle', frequency })
      o.connect(this.fade(volume, 0.14, i * 0.08)).connect(ctx.destination)
      o.start(ctx.currentTime + i * 0.08)
      o.stop(ctx.currentTime + i * 0.08 + 0.14)
    })
  }

  private fade(volume: number, seconds: number, after: number): GainNode {
    const gain = new GainNode(this.ctx!, { gain: 0 })
    const start = this.ctx!.currentTime + after
    gain.gain.setValueAtTime(volume, start)
    gain.gain.exponentialRampToValueAtTime(0.001, start + seconds)
    return gain
  }
}
