<script setup lang="ts">
import { computed } from 'vue'
import { state } from './server'

const docs = `${import.meta.env.BASE_URL}docs/`
const props = defineProps<{ replay?: boolean }>()
const part = computed(() => (state.total ? Math.min(1, state.loaded / state.total) : 0))
const says = computed(() => {
  if (props.replay) return ''
  if (state.stage === 'old') return 'Цей браузер застарий для гри. Оновіть його або відкрийте гру в іншому.'
  if (state.stage === 'failed') return 'Гра не завантажилася. Перевірте інтернет, пробуємо ще раз…'
  if (state.stage === 'ready') return ''
  return part.value ? `Завантажуємо гру: ${Math.round(part.value * 100)}% з ${(state.total / 1e6).toFixed(1).replace('.', ',')} МБ` : 'Завантажуємо гру…'
})
</script>

<template>
  <p class="soft demo">
    <span v-if="says" role="status">{{ says }}</span>
    <span v-else>Працює у вашому браузері, без сервера.</span>
    <a href="https://sp1ker2.github.io/" target="_top">Усі проєкти</a>
    <a :href="docs">API</a>
    <a href="https://github.com/Sp1ker2/arena">Як це зроблено</a>
    <progress v-if="says && state.stage === 'start'" :value="part" aria-label="Завантаження"></progress>
  </p>
</template>

<style scoped>
.demo { position: relative; font-size: 14px; font-variant-numeric: tabular-nums; }
.demo { display: flex; flex-wrap: wrap; gap: 0 14px; }
.demo > span { flex-basis: 100%; } /* the words change, the links stay where they are */
@media (max-width: 350px) { .demo > span { min-height: 2lh; } }
a { color: inherit; white-space: nowrap; }
progress { position: absolute; left: 0; bottom: -7px; width: 100%; height: 5px; appearance: none; border: 0; border-radius: 3px; overflow: hidden; background: var(--hover); }
progress::-webkit-progress-bar { background: var(--hover); }
progress::-webkit-progress-value { background: var(--hot); }
progress::-moz-progress-bar { background: var(--hot); }
</style>
