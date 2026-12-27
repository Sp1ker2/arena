<script setup lang="ts">
import { scarves } from '../view/scene'

defineProps<{ rows: { slot: number; name: string; score: number }[]; me?: number }>()
</script>

<template>
  <TransitionGroup tag="ol" name="row">
    <li v-for="r in rows" :key="r.slot" :class="{ me: r.slot === me }"><i :style="{ background: scarves[r.slot] }"></i><span>{{ r.name }}</span><b>{{ r.score }}</b></li>
  </TransitionGroup>
</template>

<style scoped>
li { display: flex; align-items: center; gap: 8px; padding: 2px 0; font-size: 15px; font-variant-numeric: tabular-nums; }
i { width: 12px; height: 12px; border-radius: 50%; border: 2px solid var(--rim); }
span { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.me { font-weight: 750; }
.row-move { transition: transform .3s; }
.row-leave-active { display: none; }
@media (prefers-reduced-motion: reduce) { .row-move { transition: none; } }
</style>
