<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, reactive, ref, useTemplateRef, watch } from 'vue'
import { Connection } from '../net/connection'
import { decode, encodeInput, type Message, type Name, type Score } from '../net/protocol'
import { World, type Tricks } from '../net/world'
import { RATE } from '../sim/sim'
import { dark, recall, remember } from '../theme'
import { Controls, type Stick } from '../view/controls'
import { Scene } from '../view/scene'
import { Sound } from '../view/sound'
import NetLab from './NetLab.vue'
import SnowSwitch from './SnowSwitch.vue'
import ScoreList from './ScoreList.vue'

// Only in the version that works without a server.
const demo = !!import.meta.env.VITE_DEMO
const DemoLine = import.meta.env.VITE_DEMO ? defineAsyncComponent(() => import('../demo/DemoLine.vue')) : null
const home = import.meta.env.BASE_URL
const canvas = useTemplateRef('canvas')
const name = ref(recall('arena-name'))
const online = ref(false)
const slot = ref(-1)
const lab = ref(false)
const mute = ref(recall('arena-mute') === '1')
const touch = matchMedia('(pointer: coarse)').matches
const over = ref<{ id: string; scores: Score[]; next: number } | null>(null)
const matches = ref<{ id: string; time: number; scores: Score[] }[]>([])
const hud = reactive({ left: 0, rows: [] as { slot: number; name: string; score: number }[], hp: 0, frozen: 0, dash: 0, big: 0, triple: 0, fast: 0, ping: 0, correction: 0 })
const sticks = reactive<{ left: Stick | null; right: Stick | null }>({ left: null, right: null })
const delay = ref(0)
const jitter = ref(0)
const tricks = ref<Tricks>({ predict: true, smooth: true, rewind: true, ghost: false })
const under = ref('') // which corner of the interface hides our player
const clock = computed(() => `${Math.floor(hud.left / 60)}:${String(hud.left % 60).padStart(2, '0')}`)

const world = new World()
const sound = new Sound()
sound.on = !mute.value
let names: Name[] = []
let length = 1
let wants = false // to play: joins again after a lost connection
let connection: Connection
let controls: Controls
let scene: Scene
let frame = 0

function setNames(list: Name[]) {
  names = list
  scene.names = []
  for (const n of list) scene.names[n.slot] = n.name
}

function receive(m: Message) {
  if (m.t === 'welcome') {
    world.reset(m.slot, m.tiles)
    slot.value = m.slot
    connection.ticket = m.ticket ?? ''
    length = m.length
    over.value = null
    setNames(m.names)
    controls.active = m.slot >= 0
    if (wants && m.slot < 0) connection.send(JSON.stringify({ t: 'join', name: name.value }))
  } else if (m.t === 'names') setNames(m.names)
  else if (m.t === 'over') {
    over.value = m
    const timer = setInterval(() => (over.value && over.value.next > 0 ? over.value.next-- : clearInterval(timer)), 1000)
    setTimeout(load, 1500)
  }
}

function play() {
  wants = true
  remember('arena-name', name.value)
  sound.wake()
  connection.send(JSON.stringify({ t: 'join', name: name.value }))
}
function leave() {
  wants = false
  lab.value = false
  connection.send(JSON.stringify({ t: 'leave' }))
}
function load() {
  fetch('/api/matches').then((r) => r.json()).then((list) => (matches.value = list), () => {})
}

onMounted(() => {
  scene = new Scene(canvas.value!)
  scene.dark = dark.value
  controls = new Controls(canvas.value!)
  connection = new Connection({
    text: receive,
    binary: (b) => {
      const now = performance.now()
      world.receive(decode(b, world.slot), now)
    },
    state: (yes) => (online.value = yes),
  })
  load()
  let behind = 0
  let last = performance.now()
  const loop = (now: number) => {
    frame = requestAnimationFrame(loop)
    const step = 1000 / RATE / world.pace
    behind = Math.min(behind + now - last, step * 5)
    last = now
    for (; behind >= step; behind -= step) {
      if (world.slot < 0 || !world.latest || over.value) continue
      const { camera } = scene
      const buttons = controls.read((world.own.x / 256 + camera.x) * camera.scale, (world.own.y / 256 - 8 + camera.y) * camera.scale)
      const at = now - behind + step
      const { seq, seen } = world.step(buttons, controls.aim, at)
      connection.send(encodeInput(seq, seen, buttons, controls.aim))
    }
    const events = world.events(now)
    scene.happen(events, world.slot)
    sound.hear(events, world.slot)
    scene.draw(world.picture(now, behind / step), world.slot, now)
    const [px, py] = [(world.own.x / 256 + scene.camera.x) * scene.camera.scale, (world.own.y / 256 + scene.camera.y) * scene.camera.scale]
    under.value = world.slot < 0 || !world.own.on ? '' : px < 240 && py < 290 ? 'left' : px > innerWidth - 480 && py < 90 ? 'right' : ''
    sticks.left = controls.left && { ...controls.left }
    sticks.right = controls.right && { ...controls.right }
  }
  frame = requestAnimationFrame(loop)
})
const timer = setInterval(() => {
  const s = world.latest
  if (!s) return
  const { own } = world
  Object.assign(hud, {
    left: Math.max(0, Math.ceil((length - s.tick) / RATE)), hp: own.hp, frozen: own.frozen, dash: own.dash, big: own.big, triple: own.triple, fast: own.fast,
    ping: connection.ping, correction: world.correction,
    rows: names.map((n) => ({ slot: n.slot, name: n.name, score: s.players[n.slot]?.score ?? 0 })).sort((a, b) => b.score - a.score || a.slot - b.slot),
  })
}, 150)
onBeforeUnmount(() => {
  cancelAnimationFrame(frame)
  clearInterval(timer)
  controls.destroy()
  connection.close()
})
watch(dark, (d) => (scene.dark = d))
watch([delay, jitter], () => Object.assign(connection, { delay: delay.value, jitter: jitter.value }))
watch(tricks, (t) => (world.tricks = { ...t }))
watch(mute, (m) => {
  sound.on = !m
  remember('arena-mute', m ? '1' : '')
})
const winner = (m: { scores: Score[] }) => m.scores[0]
const time = new Intl.DateTimeFormat('uk', { hour: '2-digit', minute: '2-digit' })
if (import.meta.env.DEV) Object.assign(window, { world })
</script>

<template>
  <main>
    <canvas ref="canvas" :class="{ playing: slot >= 0 }" aria-label="Поле гри"></canvas>

    <aside class="top" :class="{ faint: under === 'left' }">
      <p class="clock card" aria-label="До кінця матчу">{{ clock }}</p>
      <div class="card scores"><ScoreList :rows="hud.rows" :me="slot" /></div>
    </aside>
    <nav :class="{ faint: under === 'right' }">
      <button v-if="slot >= 0" type="button" class="small" @click="leave">Вийти</button>
      <button type="button" class="small" :aria-pressed="lab" @click="lab = !lab">Поганий зв’язок</button>
      <button type="button" class="small" @click="mute = !mute">{{ mute ? 'Звук вимкнено' : 'Звук увімкнено' }}</button>
      <SnowSwitch />
    </nav>
    <NetLab v-if="lab" v-model:delay="delay" v-model:jitter="jitter" v-model:tricks="tricks" class="lab" :ping="hud.ping" :correction="hud.correction" @close="lab = false" />

    <section v-if="over" class="centre card" aria-live="polite">
      <h2>{{ over.scores[0]?.slot === slot ? 'Ви перемогли!' : `Перемога: ${over.scores[0]?.name}` }}</h2>
      <ScoreList :rows="over.scores" :me="slot" />
      <p class="soft">Наступний матч через {{ over.next }} с</p>
      <a class="small" :href="`${home}match/${over.id}`">Переглянути повтор</a>
    </section>
    <section v-else-if="slot < 0" class="centre card start">
      <h1>Арена</h1>
      <p>Сніжки на льоду. Матч уже триває, {{ demo ? 'суперники тут боти, один' : 'один із пінгвінів' }} поступиться вам місцем.</p>
      <form @submit.prevent="play">
        <input v-model="name" maxlength="16" placeholder="Ваше ім’я" aria-label="Ваше ім’я" autocomplete="nickname" />
        <button type="submit" class="big" :disabled="!online">Грати</button>
      </form>
      <p class="soft keys">{{ touch ? 'Лівий палець рухає, правий цілиться й кидає.' : 'WASD — бігти, миша — цілитися й кидати, Shift — ривок.' }}</p>
      <details>
        <summary>Повтори матчів</summary>
        <p v-if="!matches.length" class="soft">Поки немає жодного завершеного матчу.</p>
        <ul v-else>
          <li v-for="m in matches" :key="m.id"><a :href="`${home}match/${m.id}`">{{ time.format(m.time) }}</a> перемога: {{ winner(m)?.name }}, {{ winner(m)?.score }}</li>
        </ul>
      </details>
      <div v-if="DemoLine" class="later"><component :is="DemoLine" /></div>
      <p v-else class="soft links"><a :href="`${home}docs/`">API</a> <a href="https://github.com/Sp1ker2/arena">Як це зроблено</a></p>
    </section>
    <template v-else>
      <p v-if="hud.frozen" class="ice" role="status">Вас заморозили. Відтанете через {{ Math.ceil(hud.frozen / 30) }}</p>
      <div class="gear">
        <span v-if="hud.big" class="card">Великі сніжки: {{ hud.big }}</span><span v-if="hud.triple" class="card">Потрійні: {{ hud.triple }}</span><span v-if="hud.fast" class="card">Ковзани</span>
        <button v-if="touch" type="button" class="big dash" :disabled="hud.dash > 0" @pointerdown.prevent="controls.dash()">Ривок</button>
        <span v-else class="card dashbar" :class="{ ready: !hud.dash }"><i :style="{ transform: `scaleX(${1 - hud.dash / 60})` }"></i><b>Ривок</b></span>
      </div>
      <template v-for="s in [sticks.left, sticks.right]" :key="s?.id">
        <div v-if="s" class="stick" :style="{ left: s.from[0] + 'px', top: s.from[1] + 'px' }"><i :style="{ translate: `${s.x}px ${s.y}px` }"></i></div>
      </template>
    </template>
    <p v-if="!online && !(demo && slot < 0)" class="lost card" role="status">З’єднуємося…</p>
  </main>
</template>

<style scoped>
main { position: fixed; inset: 0; }
.top, nav { transition: opacity .2s; }
.faint { opacity: .25; }
.faint:hover, .faint:focus-within { opacity: 1; }
canvas { display: block; width: 100%; height: 100%; touch-action: none; }
canvas.playing { cursor: crosshair; }
.top { position: absolute; left: 14px; top: 14px; display: grid; gap: 10px; width: 190px; pointer-events: none; }
.clock { width: fit-content; padding: 7px 14px; font: 24px/1 'Rubik Mono One', sans-serif; }
.scores { padding: 8px 12px; }
nav { align-items: center; position: absolute; right: 14px; top: 14px; display: flex; flex-wrap: wrap; justify-content: end; gap: 8px; }
nav .small[aria-pressed='true'] { background: var(--hot); color: var(--on-hot); }
.lab { position: absolute; right: 14px; top: 68px; z-index: 2; }
.centre { position: absolute; left: 50%; top: 50%; translate: -50% -50%; width: min(440px, calc(100vw - 28px)); max-height: calc(100dvh - 28px); overflow: auto; padding: 26px; display: grid; gap: 14px; }
h1 { font-size: 52px; }
h2 { font-size: 24px; }
form { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 10px; align-items: stretch; }
input { min-width: 0; padding: 10px 14px; border: 3px solid var(--rim); border-radius: 14px; background: var(--hover); font-weight: 600; }
input::placeholder { color: var(--soft); opacity: 1; }
.keys { font-size: 15px; }
details ul { max-height: 130px; overflow: auto; font-size: 14px; padding-top: 6px; }
summary { cursor: pointer; font-weight: 600; }
a { color: inherit; }
.later { min-height: 2lh; font-size: 14px; } /* the line comes later: its place is kept, or the whole card jumps */
.links a + a { margin-left: 14px; }
.centre .small { justify-self: start; }
.ice { position: absolute; left: 50%; top: 22%; translate: -50%; font: 22px/1.2 'Rubik Mono One', sans-serif; text-align: center; padding: 12px 20px; background: #dff4ff; color: #14323f; border: 3px solid #14323f; border-radius: 14px; pointer-events: none; }
.gear { position: absolute; left: 14px; bottom: 18px; display: flex; flex-wrap: wrap; gap: 8px; font-weight: 600; pointer-events: none; }
.gear .card { padding: 7px 13px; }
.gear button { pointer-events: auto; }
.dashbar { position: relative; overflow: hidden; }
.dashbar i { position: absolute; inset: 0; background: var(--hot); transform-origin: left; opacity: .4; }
.dashbar.ready i { opacity: 1; }
.dashbar b { position: relative; }
.ready b { color: var(--on-hot); }
.stick { position: absolute; width: 104px; height: 104px; margin: -52px; border: 3px solid var(--rim); border-radius: 50%; background: #fff5; display: grid; place-items: center; pointer-events: none; }
.stick i { width: 44px; height: 44px; border-radius: 50%; background: var(--hot); border: 3px solid var(--rim); }
.lost { position: absolute; left: 50%; bottom: 20px; translate: -50%; padding: 8px 16px; }
@media (max-width: 760px) {
  .top { width: 128px; left: 8px; top: 8px; gap: 8px; }
  .clock { font-size: 17px; padding: 6px 10px; }
  .scores { padding: 5px 8px; }
  .scores :deep(li) { font-size: 12px; padding: 0; }
  .scores :deep(li:nth-child(n + 5)) { display: none; }
  nav { right: 8px; top: 8px; max-width: calc(100vw - 150px); gap: 6px; }
  nav .small { font-size: 13px; padding: 7px 9px; }
  .lab { top: 90px; right: 8px; }
  .gear { left: auto; right: 14px; bottom: 26px; justify-content: end; }
  h1 { font-size: 42px; }
  .start { top: auto; bottom: 14px; translate: -50% 0; }
}
@media (max-width: 350px) { .later { min-height: 3lh; } }
@media (max-width: 400px) {
  .start { padding: 18px; gap: 11px; max-height: calc(100dvh - 162px); } /* the buttons above stay free */
  .start h1 { font-size: 34px; }
  .start form { grid-template-columns: minmax(0, 1fr); }
}
@media (prefers-reduced-motion: no-preference) {
  .centre { animation: drop .6s cubic-bezier(.3, 1.5, .5, 1) backwards; }
  .start h1 { animation: shiver 5s 1s infinite; }
  .ice { animation: freeze .3s cubic-bezier(.3, 1.8, .5, 1); }
}
@keyframes drop { from { transform: translateY(-110vh) rotate(-4deg); } }
@keyframes shiver { 0%, 92%, 100% { transform: none; } 94%, 98% { transform: translateX(-3px) rotate(-.6deg); } 96% { transform: translateX(3px) rotate(.6deg); } }
@keyframes freeze { from { opacity: 0; transform: scale(1.6); } }
/* A phone on its side: the menu stands under the buttons, not on them. */
@media (max-height: 520px) and (min-width: 561px) {
  .centre { top: auto; bottom: 10px; translate: -50% 0; max-height: calc(100dvh - 78px); padding: 14px 20px; gap: 8px; width: min(440px, calc(100vw - 440px)); min-width: 330px; left: calc(50% + 60px); }
  .centre h1 { font-size: 32px; }
}
</style>
