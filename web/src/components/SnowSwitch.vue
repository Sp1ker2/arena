<script setup lang="ts">
import { dark, toggleTheme } from '../theme'
</script>

<template>
  <!-- A snowball rolls from the day into the night. -->
  <button type="button" role="switch" aria-label="Тёмная тема" title="Тёмная тема" :aria-checked="dark" @click="toggleTheme">
    <svg viewBox="0 0 68 34" aria-hidden="true">
      <circle class="sun" cx="52" cy="13" r="6" />
      <g class="stars"><circle cx="13" cy="9" r="1.6" /><circle cx="24" cy="15" r="1.2" /><circle cx="31" cy="7" r="1.4" /></g>
      <path class="hill" d="M0 27q17-7 34-2t34-1v10H0z" />
      <g class="ball"><circle cx="17" cy="18" r="11" /><path d="M10 16q2-5 7-5M20 25q4-1 5-5" /></g>
    </svg>
  </button>
</template>

<style scoped>
button { display: block; padding: 0; border: 3px solid var(--rim); border-radius: 99px; overflow: hidden; background: #8ad4ff; cursor: pointer; transition: background .5s; }
svg { display: block; width: 68px; height: 34px; }
.sun { fill: #ffc531; transition: transform .5s; }
.stars { fill: #fff; opacity: 0; transition: opacity .5s; }
.hill { fill: #fff; transition: fill .5s; }
.ball { fill: #fff; stroke: #14323f; stroke-width: 2.5; stroke-linecap: round; transform-origin: 17px 18px; transition: transform .6s cubic-bezier(.4, 1.3, .5, 1); }
.ball path { fill: none; stroke-width: 2; }
[aria-checked='true'] { background: #1b2b5c; }
[aria-checked='true'] .sun { transform: translateY(30px); }
[aria-checked='true'] .stars { opacity: 1; }
[aria-checked='true'] .hill { fill: #7f95cf; }
[aria-checked='true'] .ball { transform: translateX(34px) rotate(360deg); }
@media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
</style>
