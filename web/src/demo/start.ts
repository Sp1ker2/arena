import { all, headers, read } from './files'
import { server } from './server'

const own = (address: string) => new URL(address, location.href).host === location.host
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/** Everything that goes to the server stays in the page. */
export function start() {
  const game = server(() => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }))
  window.WebSocket = new Proxy(window.WebSocket, {
    construct: (Native, args: [string]) => (own(args[0]) ? game.connect() : new Native(...args)),
  })
  document.addEventListener('visibilitychange', () => game.hold(document.hidden))

  const network = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, location.href)
    const id = /^\/api\/matches(?:\/([\d-]+))?$/.exec(url.pathname)
    if (!own(url.href) || !id) return network(input, init)
    if (!id[1]) return (await game.start()) ? json(headers(await all(), 12)) : json([], 503)
    const file = await read(`${id[1]}.match`)
    return file ? new Response(file.slice()) : json({}, 404)
  }
  // Other sites do not open inside a frame.
  if (window.top !== window) {
    addEventListener('click', (e) => {
      const link = (e.target as Element).closest?.('a')
      if (link && link.origin !== location.origin && !link.target) link.target = '_blank'
    }, true)
  }
}
