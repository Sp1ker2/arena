import { execFileSync } from 'node:child_process'
import { expect, test } from '@playwright/test'

// Restarts the real server, so it does not run together with the others:
// RESTART=1 npx playwright test restart. Matches must be longer than 25 seconds.
test.skip(!process.env.RESTART, 'only when it is asked for')
test.describe.configure({ mode: 'serial' }) // there is one server for both

for (const how of ['restart', 'crash'] as const) test(`a ${how} of the server does not break the match`, async ({ page }) => {
  test.setTimeout(240_000)
  await page.goto('/')
  await page.getByRole('textbox', { name: 'Ваше ім’я' }).fill('Терплячий')
  await page.getByRole('button', { name: 'Грати' }).click()
  await expect(page.locator('.scores')).toContainText('Терплячий')
  const clock = async () => {
    const [m, s] = /(\d+):(\d\d)/.exec(await page.locator('main').innerText())!.slice(1).map(Number) as [number, number]
    return m * 60 + s
  }
  // The end of a match is a bad moment to look: waits for the next one.
  await expect.poll(clock, { timeout: 60_000 }).toBeGreaterThan(18)
  await page.waitForTimeout(3000)
  const left = await clock()

  // The first tries to come back may find no server yet.
  const welcomed = new Promise<string>((ok) => page.on('websocket', (s) => s.on('framereceived', ({ payload }) => typeof payload === 'string' && payload.includes('welcome') && ok(payload))))
  const compose = (...args: string[]) => execFileSync('docker', ['compose', ...args], { cwd: '..', stdio: 'ignore' })
  if (how === 'restart') compose('restart', 'server')
  else {
    compose('kill', '-s', 'KILL', 'server') // has no time to save anything
    compose('start', 'server')
  }
  const welcome = JSON.parse(await welcomed)
  expect(welcome.slot).toBeGreaterThanOrEqual(0) // at once, without asking for a new place
  await expect.poll(clock).toBeLessThan(left)
  expect(await clock()).toBeGreaterThan(left - 12) // the clock has waited for the server
  await expect(page.locator('.scores')).toContainText('Терплячий')

  // The record of the whole match is played by the browser and gives the same end.
  const link = page.getByRole('link', { name: /[Пп]овтор/ }).first()
  await expect(link).toBeVisible({ timeout: 180_000 })
  await link.click()
  await expect(page.getByText('дійшов того самого підсумку')).toBeVisible()
})
