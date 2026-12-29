<script setup lang="ts">
import type { Tricks } from '../net/world'

defineProps<{ ping: number; correction: number }>()
const delay = defineModel<number>('delay', { required: true })
const jitter = defineModel<number>('jitter', { required: true })
const tricks = defineModel<Tricks>('tricks', { required: true })
defineEmits<{ close: [] }>()
const list: [keyof Tricks, string, string][] = [
  ['predict', 'Передбачення', 'Ваш пінгвін рухається одразу, не чекаючи на сервер.'],
  ['smooth', 'Згладжування', 'Решту показано трохи в минулому, зате без ривків.'],
  ['rewind', 'Перемотування', 'Сервер перевіряє кидок за тим, що бачили ви.'],
  ['ghost', 'Тінь сервера', 'Пунктир: де ви зараз для сервера.'],
]
</script>

<template>
  <section class="card" aria-label="Поганий зв’язок">
    <h2>Поганий зв’язок</h2>
    <p class="soft">Зіпсуйте зв’язок і вимикайте прийоми по одному: стане видно, навіщо потрібен кожен.</p>
    <label class="range"><span>Затримка</span><b>+{{ delay }} мс</b><input v-model.number="delay" type="range" min="0" max="400" step="20" /></label>
    <label class="range"><span>Нестабільність</span><b>до {{ jitter }} мс</b><input v-model.number="jitter" type="range" min="0" max="120" step="10" /></label>
    <label v-for="[id, name, text] in list" :key="id" class="check"><input type="checkbox" :checked="tricks[id]" @change="tricks = { ...tricks, [id]: !tricks[id] }" /><span><b>{{ name }}</b><br /><span class="soft">{{ text }}</span></span></label>
    <p class="now">Туди й назад {{ ping }} мс. Остання поправка {{ correction.toFixed(1) }} точки.</p>
    <button type="button" class="small" @click="$emit('close')">Закрити</button>
  </section>
</template>

<style scoped>
section { display: grid; gap: 10px; padding: 18px; width: min(330px, calc(100vw - 24px)); max-height: calc(100dvh - 100px); overflow: auto; font-size: 14px; }
h2 { font-size: 17px; }
.range { display: grid; grid-template-columns: 1fr auto; }
.range input { grid-column: 1 / -1; width: 100%; accent-color: var(--hot); }
.check { display: flex; gap: 10px; align-items: start; cursor: pointer; }
.check input { width: 19px; height: 19px; accent-color: var(--hot); flex: none; }
.now { font-variant-numeric: tabular-nums; border-top: 2px solid var(--hover); padding-top: 8px; }
</style>
