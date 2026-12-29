<script setup lang="ts">
import { computed } from 'vue'
import { state } from './server'

const props = defineProps<{ replay?: boolean }>()
const part = computed(() => (state.total ? Math.min(1, state.loaded / state.total) : 0))
const says = computed(() => {
  if (props.replay) return ''
  if (state.stage === 'old') return 'Этот браузер слишком старый для игры. Обновите его или откройте в другом.'
  if (state.stage === 'failed') return 'Игра не загрузилась. Проверьте интернет, пробуем ещё раз…'
  if (state.stage === 'ready') return ''
  return part.value ? `Загружаем игру: ${Math.round(part.value * 100)}% из ${(state.total / 1e6).toFixed(1).replace('.', ',')} МБ` : 'Загружаем игру…'
})
</script>

<template>
  <p class="soft demo">
    <span v-if="says" role="status">{{ says }}</span>
    <span v-else>Работает в вашем браузере, без сервера.</span>
    <a href="https://sp1ker2.github.io/" target="_top">Все проекты</a>
    <a href="https://github.com/Sp1ker2/arena">Как это сделано</a>
    <progress v-if="says && state.stage === 'start'" :value="part" aria-label="Загрузка"></progress>
  </p>
</template>

<style scoped>
.demo { position: relative; font-size: 14px; font-variant-numeric: tabular-nums; }
.demo { display: flex; flex-wrap: wrap; gap: 0 14px; }
a { color: inherit; white-space: nowrap; }
progress { position: absolute; left: 0; bottom: -7px; width: 100%; height: 5px; appearance: none; border: 0; border-radius: 3px; overflow: hidden; background: var(--hover); }
progress::-webkit-progress-bar { background: var(--hover); }
progress::-webkit-progress-value { background: var(--hot); }
progress::-moz-progress-bar { background: var(--hot); }
</style>
