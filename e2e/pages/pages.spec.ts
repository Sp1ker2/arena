import { expect, test as base, type Page } from '@playwright/test'

// Nothing may break behind the scenes: no errors, no lost files, no other sites.
const test = base.extend<{ quiet: string[] }>({
  quiet: [async ({ page, baseURL }, use) => {
    const wrong: string[] = []
    page.on('pageerror', (e) => wrong.push(String(e)))
    page.on('console', (m) => m.type() === 'error' && !m.text().includes('404') && wrong.push(m.text()))
    page.on('response', (r) => r.status() >= 400 && !r.request().isNavigationRequest() && wrong.push(`${r.status()} ${r.url()}`))
    page.on('request', (r) => /^https?:/.test(r.url()) && !r.url().startsWith(new URL('/', baseURL).href) && wrong.push(r.url()))
    page.on('websocket', (s) => wrong.push(s.url()))
    await use(wrong)
    expect(wrong).toEqual([])
  }, { auto: true }],
})
async function join(page: Page, name: string) {
  await page.goto('./')
  await page.getByRole('textbox', { name: 'Ваше ім’я' }).fill(name)
  await page.getByRole('button', { name: 'Грати' }).click()
  await expect(page.getByRole('button', { name: 'Вийти' })).toBeVisible()
  await expect(page.locator('.scores')).toContainText(name)
}
const clock = async (page: Page) => {
  const [m, s] = /(\d+):(\d\d)/.exec(await page.locator('.clock').innerText())!.slice(1).map(Number) as [number, number]
  return m * 60 + s
}

test('the steps of docs/guide.json work: a match, a bad connection, a replay', async ({ page }) => {
  await page.goto('./')
  await expect(page.getByText('суперники тут боти')).toBeVisible()
  await join(page, 'Оля')
  const before = await clock(page)
  await expect.poll(() => clock(page)).toBeLessThan(before)
  await page.keyboard.down('d')
  await page.keyboard.press('Shift')
  await page.waitForTimeout(400)
  await page.keyboard.up('d')

  await page.getByRole('button', { name: 'Поганий зв’язок' }).click()
  const trip = async () => Number(/назад (\d+)/.exec((await page.locator('.now').textContent())!)![1])
  expect(await trip()).toBeLessThan(100)
  await page.getByRole('slider', { name: 'Затримка' }).fill('300')
  await expect.poll(trip).toBeGreaterThan(200)
  await page.getByLabel('Передбачення').uncheck()
  await page.getByLabel('Передбачення').check()
  await page.getByLabel('Тінь сервера').check()
  await page.getByRole('button', { name: 'Закрити' }).click()

  await page.getByRole('button', { name: 'Вийти' }).click()
  await page.getByText('Повтори матчів').click()
  await page.locator('details a').first().click()
  await expect(page).toHaveURL(/\/arena\/match\/[\d-]+$/)
  await expect(page.getByText('підсумок той самий')).toBeVisible()
  const slider = page.getByRole('slider')
  await slider.fill('900')
  await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(900)
  await page.reload()
  await expect(page.getByText('підсумок той самий')).toBeVisible()
  await page.getByRole('link', { name: 'Зіграти й собі' }).click()
  await expect(page.getByRole('button', { name: 'Грати' })).toBeEnabled()
})

test('a match goes on after the page is opened again', async ({ page }) => {
  await join(page, 'Оля')
  await page.waitForTimeout(7000)
  const left = await clock(page)
  expect(left).toBeLessThan(146)
  await page.reload()
  await expect(page.getByRole('button', { name: 'Грати' })).toBeEnabled()
  await expect.poll(() => clock(page)).toBeGreaterThan(0)
  expect(await clock(page)).toBeLessThanOrEqual(left + 3)
  expect(await clock(page)).toBeGreaterThan(left - 8)
})

test('the game waits while nobody looks', async ({ page }) => {
  await join(page, 'Оля')
  const hide = (hidden: boolean) => page.evaluate((h) => {
    Object.defineProperty(document, 'hidden', { value: h, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  }, hidden)
  await hide(true)
  await page.waitForTimeout(300)
  const left = await clock(page)
  await page.waitForTimeout(3000)
  expect(await clock(page)).toBeGreaterThanOrEqual(left - 1)
  await hide(false)
  await expect.poll(() => clock(page)).toBeLessThan(left - 1)
})

test('an unknown match says so', async ({ page }) => {
  await page.goto('match/1111111111111-1')
  await expect(page.getByText('Такого матчу немає')).toBeVisible()
})

base('a lost connection is explained, and the game starts after it', async ({ page }) => {
  let lost = true
  await page.route('**/arena.wasm.gz', (r) => (lost ? r.abort() : r.continue()))
  await page.goto('./')
  await expect(page.getByText('Гра не завантажилася')).toBeVisible()
  lost = false
  await expect(page.getByRole('button', { name: 'Грати' })).toBeEnabled()
  await expect(page.getByText('Працює у вашому браузері')).toBeVisible()
})

for (const colorScheme of ['light', 'dark'] as const) {
  test(`nothing sticks out or covers the buttons, ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme })
    for (const [width, height] of [[320, 568], [320, 640], [390, 844], [844, 390], [1280, 800]] as const) {
      await page.setViewportSize({ width, height })
      const shot = (name: string) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/arena-${colorScheme}-${width}x${height}-${name}.png` })
      await page.goto('./')
      await expect(page.getByText('Працює у вашому браузері')).toBeVisible()
      await expect(page.getByRole('button', { name: 'Грати' })).toBeEnabled()
      await page.waitForTimeout(700)
      await shot('start')
      for (const b of await page.locator('nav button, .start button, .demo a').all()) await b.click({ trial: true, timeout: 3000 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      await join(page, 'Оля')
      await page.waitForTimeout(500)
      await shot('game')
      await page.getByRole('button', { name: 'Вийти' }).click()
      await page.getByText('Повтори матчів').click()
      await page.locator('details a').first().click()
      await expect(page.getByText('підсумок той самий')).toBeVisible()
      await shot('replay')
      for (const b of await page.locator('nav a, nav button, .bar button, .demo a').all()) await b.click({ trial: true, timeout: 3000 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    }
  })
}

test('works inside a frame of the portfolio', async ({ page, baseURL }) => {
  await page.route('**/arena/frame', (r) => r.fulfill({ contentType: 'text/html', body: `<iframe src="${baseURL}" width="380" height="700"></iframe>` }))
  await page.goto('frame')
  const frame = page.frameLocator('iframe')
  await frame.getByRole('button', { name: 'Грати' }).click()
  await expect(frame.getByRole('button', { name: 'Вийти' })).toBeVisible()
  await expect(frame.locator('.scores')).toContainText('Без імені')
})

base('the description of the API is published too, and says that there is no server here', async ({ page }) => {
  await page.goto('./')
  await page.getByRole('link', { name: 'API', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'API Арени' })).toBeVisible()
  await expect(page.locator('article')).toHaveCount(4)
  await expect(page.getByText('Адреса: http://localhost:8110')).toBeVisible()
  await expect(page.getByText('Спробувати')).toHaveCount(0)
})

for (const width of [320, 390, 1280])
  test(`what comes late does not move the page, ${width} wide`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await page.addInitScript(() => {
      Object.assign(window, { jumps: [] })
      new PerformanceObserver((list) => {
        for (const e of list.getEntries() as (PerformanceEntry & { value: number })[]) (window as unknown as { jumps: number[] }).jumps.push(e.value)
      }).observe({ type: 'layout-shift', buffered: true })
    })
    // While the card is falling: a change of its size is then a jump of the whole card.
    await page.route(/DemoLine|latin|\.gz$/, async (route) => { await new Promise((r) => setTimeout(r, 250)); await route.continue() })
    await page.goto('./')
    await expect(page.getByText('Працює у вашому браузері')).toBeVisible()
    await page.waitForTimeout(1000)
    const jumps = await page.evaluate(() => (window as unknown as { jumps: number[] }).jumps)
    expect(jumps.reduce((a, b) => a + b, 0), JSON.stringify(jumps)).toBeLessThan(0.01) // it was 0.013 here and 0.11 on a slow computer
  })
