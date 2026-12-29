<script setup lang="ts">
import { defineAsyncComponent } from 'vue'
import GamePage from './components/GamePage.vue'

// Two pages, so there is no router. The second one is loaded when needed.
const ReplayPage = defineAsyncComponent(() => import('./components/ReplayPage.vue'))
const match = /^match\/([\d-]+)$/.exec(location.pathname.slice(import.meta.env.BASE_URL.length))?.[1]
</script>

<template>
  <ReplayPage v-if="match" :id="match" />
  <GamePage v-else />
</template>
