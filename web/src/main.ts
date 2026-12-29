import '@fontsource/rubik-mono-one/cyrillic-400.css'
import '@fontsource/rubik-mono-one/latin-400.css'
import '@fontsource-variable/onest'
import './style.css'
import { createApp } from 'vue'
import App from './App.vue'

if (import.meta.env.VITE_DEMO) (await import('./demo/start')).start()
createApp(App).mount('#app')
