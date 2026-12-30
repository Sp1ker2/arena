import '@fontsource/rubik-mono-one/cyrillic-400.css'
import '@fontsource/rubik-mono-one/latin-400.css'
import '@fontsource-variable/onest'
import './style.css'
import { createApp } from 'vue'
import App from './App.vue'

if (import.meta.env.VITE_DEMO) {
  // The line comes together with the page, so the menu does not grow later.
  const [demo] = await Promise.all([import('./demo/start'), import('./demo/DemoLine.vue')])
  demo.start()
}
createApp(App).mount('#app')
