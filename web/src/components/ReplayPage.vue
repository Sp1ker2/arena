<script setup lang="ts">
import { defineAsyncComponent, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { RATE } from '../sim/sim'
import { dark } from '../theme'
import { Replay } from '../view/replay'
import { Scene } from '../view/scene'
import SnowSwitch from './SnowSwitch.vue'
import ScoreList from './ScoreList.vue'

const props = defineProps<{ id: string }>()
// Only in the version that works without a server.
const demo = !!import.meta.env.VITE_DEMO
const DemoLine = import.meta.env.VITE_DEMO ? defineAsyncComponent(() => import('../demo/DemoLine.vue')) : null
const home = import.meta.env.BASE_URL
const canvas = useTemplateRef('canvas')
const replay = shallowRef<Replay | null>(null)
const problem = ref('')
const how = demo
  ? 'Перевірено: матч зіграно заново за правилами на TypeScript, і підсумок той самий, що й за правилами на Go.'
  : 'Перевірено: браузер зіграв матч заново й дійшов того самого підсумку, що й сервер.'
const checked = ref<boolean | null>(null)
const at = ref(0)
const speed = ref(1)
const playing = ref(true)
const copied = ref('')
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
    problem.value = demo ? 'Такого матчу немає. Тут матчі зберігає лише той браузер, у якому їх зіграли, останні двадцять.' : 'Такого матчу немає. Ми зберігаємо останні двісті.'
    return
  }
  checked.value = replay.value.verify()
  // A link to a moment, as #45: seconds from the beginning.
  const start = /^#(\d{1,5})$/.exec(location.hash)?.[1]
  if (start) seek(Math.min(Number(start) * RATE, replay.value.header.ticks))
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

async function share() {
  const link = `${location.origin}${home}match/${props.id}#${Math.floor(at.value / RATE)}`
  try {
    await navigator.clipboard.writeText(link)
    copied.value = 'Скопійовано'
  } catch {
    copied.value = 'Браузер не дозволив'
  }
  setTimeout(() => (copied.value = ''), 2000)
}

/** Space and arrows, as in any player. Buttons and the slider have their own keys. */
function keys(e: KeyboardEvent) {
  if (!replay.value || e.ctrlKey || e.metaKey || e.altKey || (e.target as Element).closest('button, input, a')) return
  if (e.code === 'Space') toggle()
  else if (e.code === 'ArrowLeft') seek(Math.max(0, at.value - 5 * RATE))
  else if (e.code === 'ArrowRight') seek(Math.min(replay.value.header.ticks, at.value + 5 * RATE))
  else return
  e.preventDefault()
}
onMounted(() => addEventListener('keydown', keys))
onBeforeUnmount(() => removeEventListener('keydown', keys))
</script>

<template>
  <main>
    <h1 class="sr">Повтор матчу</h1>
    <canvas ref="canvas" aria-label="Запис матчу"></canvas>
    <div v-if="rows.length" class="card scores"><ScoreList :rows="rows" /></div>
    <nav><a class="small" :href="home">Зіграти й собі</a><SnowSwitch /></nav>
    <section v-if="replay" class="card bar" aria-label="Запис">
      <button type="button" class="big" @click="toggle">{{ playing ? 'Пауза' : 'Відтворити' }}</button>
      <label><span>{{ clock(at) }} з {{ clock(replay.header.ticks) }}</span>
        <input type="range" min="0" :max="replay.header.ticks" :value="at" aria-label="Час матчу" @input="seek(+($event.target as HTMLInputElement).value)" /></label>
      <button v-for="s in [1, 2, 4]" :key="s" type="button" class="small" :aria-pressed="speed === s" @click="speed = s">×{{ s }}</button>
      <button type="button" class="small" @click="share"><span aria-live="polite">{{ copied || 'Посилання на цей момент' }}</span></button>
      <p class="soft">{{ checked ? how : 'Підсумок не збігся із сервером!' }}</p>
      <component :is="DemoLine" v-if="DemoLine" replay />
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
.bar { position: absolute; left: 50%; bottom: 18px; translate: -50%; width: min(840px, calc(100vw - 20px)); padding: 14px 18px; display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; }
.bar label { flex: 1 1 200px; font-variant-numeric: tabular-nums; }
.bar input { width: 100%; accent-color: var(--hot); }
.bar p { flex-basis: 100%; font-size: 14px; }
.bar .big { font-size: 15px; padding: 11px 16px; }
.small[aria-pressed='true'] { background: var(--hot); color: var(--on-hot); }
@media (max-width: 760px) { .scores { width: 140px; left: 8px; top: 8px; } nav { right: 8px; top: 8px; } }
@media (max-width: 380px) { .scores { top: 60px; } }
</style>
