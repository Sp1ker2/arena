import { expect, test, type Page } from '@playwright/test'

async function join(page: Page, name: string) {
  await page.goto('/')
  await page.getByRole('textbox', { name: 'Ваше ім’я' }).fill(name)
  await page.getByRole('button', { name: 'Грати' }).click()
  await expect(page.getByRole('button', { name: 'Вийти' })).toBeVisible()
  await expect(page.locator('.scores')).toContainText(name)
}
/** Where a player is, as the server tells everybody. */
async function watch(page: Page) {
  await page.addInitScript(() => {
    const Native = WebSocket
    class Spy extends Native {
      constructor(url: string) {
        super(url)
        this.addEventListener('message', ({ data }) => {
          const w = window as unknown as { slot: number; at: number[] }
          if (typeof data === 'string') {
            const m = JSON.parse(data)
            if (m.t === 'welcome') w.slot = m.slot
            return
          }
          const v = new DataView(data)
          let p = 17
          const on = v.getUint8(p++)
          for (let i = 0; i < 8; i++) {
            if (!(on & (1 << i))) continue
            if (i === w.slot) w.at = [v.getUint32(p + 3, true) / 256, v.getUint32(p + 7, true) / 256]
            p += 17
          }
        })
      }
    }
    window.WebSocket = Spy
  })
}
const place = (page: Page) => page.evaluate(() => (window as unknown as { at: number[] }).at)

test('two people meet in one match, and the keys move the penguin', async ({ page, browser }) => {
  await watch(page)
  await join(page, 'Оля')
  const other = await (await browser.newContext()).newPage()
  await join(other, 'Богдан')
  await expect(page.locator('.scores')).toContainText('Богдан')
  // Between two matches nobody moves and the result stays on the screen.
  await expect.poll(async () => Number(/0:(\d\d)/.exec(await page.locator('main').innerText())?.[1] ?? 60), { timeout: 45_000 }).toBeGreaterThan(18)

  const [x, y] = await place(page) as [number, number]
  await page.keyboard.down(x < 640 ? 'd' : 'a')
  await page.keyboard.down(y < 384 ? 's' : 'w')
  await expect.poll(async () => {
    const [nx, ny] = await place(page) as [number, number]
    return Math.hypot(nx - x, ny - y)
  }).toBeGreaterThan(25)

  await other.getByRole('button', { name: 'Вийти' }).click()
  await expect(page.locator('.scores')).not.toContainText('Богдан')
})

test('the bad connection can be made and seen', async ({ page }) => {
  await join(page, 'Повільний')
  await page.getByRole('button', { name: 'Поганий зв’язок' }).click()
  await page.getByRole('slider', { name: 'Затримка' }).fill('300')
  await expect.poll(async () => Number(/назад (\d+)/.exec((await page.locator('.now').textContent())!)![1]), { timeout: 15_000 }).toBeGreaterThan(200)
  await page.getByLabel('Передбачення').uncheck()
  await page.keyboard.press('Space')
})

test('a broken connection comes back with the same player', async ({ page, context }) => {
  await join(page, 'Стійкий')
  await page.route('**/api/live', (r) => r.abort())
  await context.setOffline(true)
  await page.evaluate(() => dispatchEvent(new Event('offline')))
  await context.setOffline(false)
  await expect(page.locator('.scores')).toContainText('Стійкий', { timeout: 15_000 })
})

/** Counts connections and lets the test break them, as a tunnel or a lift does. */
async function breakable(page: Page) {
  await page.addInitScript(() => {
    const Native = WebSocket
    const w = window as unknown as { sockets: WebSocket[]; places: [number, string][] }
    w.sockets = []
    w.places = []
    class Kept extends Native {
      constructor(url: string) {
        super(url)
        w.sockets.push(this)
        this.addEventListener('message', ({ data }) => {
          const m = typeof data === 'string' && JSON.parse(data)
          if (m?.t === 'welcome') w.places.push([m.slot, m.ticket])
        })
      }
    }
    window.WebSocket = Kept
  })
}
const places = (page: Page) => page.evaluate(() => (window as unknown as { places: [number, string][] }).places)

test('after a lost connection the player gets the same place and not a new one', async ({ page }) => {
  await breakable(page)
  await join(page, 'Повернувся')
  const before = await places(page)
  const [slot, ticket] = before.at(-1)!
  expect(ticket).toMatch(/^\d+\.[A-Z0-9]{26}$/)
  await page.evaluate(() => (window as unknown as { sockets: WebSocket[] }).sockets.at(-1)!.close())
  await expect.poll(() => page.evaluate(() => (window as unknown as { sockets: WebSocket[] }).sockets.length)).toBe(2)
  await expect.poll(async () => (await places(page)).length).toBeGreaterThan(before.length)
  for (const now of (await places(page)).slice(before.length)) expect(now).toEqual([slot, ticket])
})

test('phone: thumbs work, nothing sticks out; the theme is kept', async ({ browser }) => {
  const page = await (await browser.newContext({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true, colorScheme: 'light' })).newPage()
  await join(page, 'Палець')
  await expect(page.getByRole('button', { name: 'Ривок' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
  for (const b of await page.locator('nav button').all()) {
    const box = (await b.boundingBox())!
    expect(box.x + box.width).toBeLessThanOrEqual(360)
  }
  await page.getByRole('switch', { name: 'Темна тема' }).click()
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
})

test('an unknown match says so', async ({ page }) => {
  await page.goto('/match/1111111111111-1')
  await expect(page.getByText('Такого матчу немає')).toBeVisible()
})

// Waits for the end of a match. MATCH_SECONDS=30 docker compose up -d makes it quick.
test('the browser plays a finished match again with the same result', async ({ page }) => {
  test.setTimeout(240_000)
  await page.goto('/')
  await expect.poll(async () => (await (await page.request.get('/api/matches')).json()).length, { timeout: 200_000, intervals: [3000] }).toBeGreaterThan(0)
  await page.reload()
  await page.getByText('Повтори матчів').click()
  await page.locator('details a').first().click()
  await expect(page.getByText('дійшов того самого підсумку')).toBeVisible()
  const slider = page.getByRole('slider')
  const half = Math.round(Number(await slider.getAttribute('max')) / 2)
  await slider.fill(String(half))
  await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(half)
})

test('a link opens a match at the same moment, and keys move it', async ({ page, context }) => {
  test.setTimeout(240_000)
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const list = async () => (await (await page.request.get('/api/matches')).json()) as { id: string }[]
  await expect.poll(async () => (await list()).length, { timeout: 200_000, intervals: [3000] }).toBeGreaterThan(0)
  await page.goto(`/match/${(await list())[0]!.id}`)
  const slider = page.getByRole('slider')
  await page.getByRole('button', { name: 'Пауза' }).click()
  await slider.fill('315') // 10.5 seconds
  await page.getByRole('button', { name: 'Посилання на цей момент' }).click()
  await expect(page.getByRole('button', { name: 'Скопійовано' })).toBeVisible()
  const link = await page.evaluate(() => navigator.clipboard.readText())
  expect(link).toMatch(/\/match\/[\d-]+#10$/)

  const other = await context.newPage()
  await other.goto(link)
  const place = other.getByRole('slider')
  await expect(place).toBeVisible()
  await other.keyboard.press('Space')
  await expect(other.getByRole('button', { name: 'Відтворити' })).toBeVisible()
  const now = Number(await place.inputValue())
  expect(now).toBeGreaterThanOrEqual(300)
  await other.keyboard.press('ArrowLeft')
  await expect(place).toHaveValue(String(now - 150))
  await other.keyboard.press('ArrowRight')
  await expect(place).toHaveValue(String(now))

  await other.setViewportSize({ width: 320, height: 640 })
  const [scores, nav] = [(await other.locator('.scores').boundingBox())!, (await other.locator('nav').boundingBox())!]
  expect(scores.y).toBeGreaterThanOrEqual(nav.y + nav.height)
})

test('the menu never covers the buttons', async ({ page }) => {
  await page.goto('/')
  for (const [width, height] of [[320, 640], [390, 844], [844, 390], [768, 1024], [1024, 768], [2560, 1440]] as const) {
    await page.setViewportSize({ width, height })
    await expect(page.getByRole('button', { name: 'Грати' })).toBeInViewport({ ratio: 1 })
    // A trial click fails if something lies over the button.
    for (const b of await page.locator('nav button').all()) await b.click({ trial: true, timeout: 3000 })
  }
})
