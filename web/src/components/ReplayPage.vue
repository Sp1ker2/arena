<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { RATE } from '../sim/sim'
import { dark } from '../theme'
import { Replay } from '../view/replay'
import { Scene } from '../view/scene'
import SnowSwitch from './SnowSwitch.vue'
import ScoreList from './ScoreList.vue'

const props = defineProps<{ id: string }>()
const canvas = useTemplateRef('canvas')
const replay = shallowRef<Replay | null>(null)
const problem = ref('')
const checked = ref<boolean | null>(null)
const at = ref(0)
const speed = ref(1)
const playing = ref(true)
const rows = ref<{ slot: number; name: string; score: number }[]>([])
const clock = (tick: number) => `${Math.floor(tick / RATE / 60)}:${String(Math.floor(tick / RATE) % 60).padStart(2, '0')}`

let scene: Scene
let frame = 0
let behind = 0

function seek(tick: number) {
  replay.value!.seek(tick)
  at.value = tick
  behind = 0
}

onMounted(async () => {
  scene = new Scene(canvas.value!)
  scene.dark = dark.value
  try {
    replay.value = await Replay.load(props.id)
  } catch {
    problem.value = 'Такого матча нет. Мы храним последние двести.'
    return
  }
  checked.value = replay.value.verify()
  let last = performance.now()
  const step = 1000 / RATE
  const loop = (now: number) => {
    frame = requestAnimationFrame(loop)
    const r = replay.value!
    if (playing.value) behind += (now - last) * speed.value
    last = now
    for (; behind >= step; behind -= step) {
      if (!r.step()) {
        playing.value = false
        behind = 0
        break
      }
      scene.happen(r.events, -1)
    }
    at.value = r.tick
    scene.names = r.names()
    const picture = r.picture(behind / step)
    scene.draw(picture, -1, now)
    rows.value = picture.players.flatMap((p, slot) => (p.on ? [{ slot, name: scene.names[slot] ?? '', score: p.score }] : [])).sort((a, b) => b.score - a.score || a.slot - b.slot)
  }
  frame = requestAnimationFrame(loop)
})
onBeforeUnmount(() => cancelAnimationFrame(frame))
watch(dark, (d) => (scene.dark = d))
function toggle() {
  if (!playing.value && at.value >= replay.value!.header.ticks) seek(0)
  playing.value = !playing.value
}
</script>

<template>
  <main>
    <h1 class="sr">Повтор матча</h1>
    <canvas ref="canvas" aria-label="Запись матча"></canvas>
    <div v-if="rows.length" class="card scores"><ScoreList :rows="rows" /></div>
    <nav><a class="small" href="/">Играть самому</a><SnowSwitch /></nav>
    <section v-if="replay" class="card bar" aria-label="Запись">
      <button type="button" class="big" @click="toggle">{{ playing ? 'Пауза' : 'Играть' }}</button>
      <label><span>{{ clock(at) }} из {{ clock(replay.header.ticks) }}</span>
        <input type="range" min="0" :max="replay.header.ticks" :value="at" aria-label="Время матча" @input="seek(+($event.target as HTMLInputElement).value)" /></label>
      <button v-for="s in [1, 2, 4]" :key="s" type="button" class="small" :aria-pressed="speed === s" @click="speed = s">×{{ s }}</button>
      <p class="soft">{{ checked ? 'Проверено: браузер сыграл матч заново и пришёл к тому же итогу, что и сервер.' : 'Итог не совпал с сервером!' }}</p>
    </section>
    <section v-if="problem" class="card bar" role="alert"><p>{{ problem }}</p></section>
  </main>
</template>

<style scoped>
main { position: fixed; inset: 0; }
canvas { display: block; width: 100%; height: 100%; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.scores { position: absolute; left: 14px; top: 14px; width: 190px; padding: 8px 12px; }
nav { position: absolute; right: 14px; top: 14px; display: flex; gap: 8px; }
.bar { position: absolute; left: 50%; bottom: 18px; translate: -50%; width: min(760px, calc(100vw - 20px)); padding: 14px 18px; display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; }
.bar label { flex: 1 1 200px; font-variant-numeric: tabular-nums; }
.bar input { width: 100%; accent-color: var(--hot); }
.bar p { flex-basis: 100%; font-size: 14px; }
.bar .big { font-size: 15px; padding: 11px 16px; }
.small[aria-pressed='true'] { background: var(--hot); color: var(--on-hot); }
@media (max-width: 760px) { .scores { width: 140px; left: 8px; top: 8px; } nav { right: 8px; top: 8px; } }
@media (max-width: 380px) { .scores { top: 60px; } }
</style>
