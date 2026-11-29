import { pokemonSpecies } from '../src/shared/data/pokemonSpecies'

import { control, expect, test } from './support/fixtures'

// Completing a phase while signed in records it and awards a random Gen 1
// Pokémon through the real /api/cycles endpoint.
test.use({ signedIn: true })

test.beforeEach(async ({ page, app }) => {
  await page.clock.install()
  await app.goto()
  await app.expectSignedIn()
})

const rarityOf = (displayName: string) =>
  pokemonSpecies.find((s) => s.name.toLowerCase() === displayName.toLowerCase())?.rarity

test('a completed focus session catches a Pokémon that shows up in the collection and stats @mobile', async ({ app, page }) => {
  await app.startButton.click()
  await page.clock.fastForward('25:00')

  const name = await app.caughtSpeciesName()
  const rarity = rarityOf(name)
  expect(rarity, `unknown species ${name}`).toBeDefined()
  await expect(app.catchDialog.getByText(name, { exact: true })).toBeVisible()
  await expect(app.catchDialog.getByText(rarity!, { exact: true })).toBeVisible()

  await app.catchDialog.getByRole('button', { name: 'Got it!' }).click()
  await expect(app.catchDialog).toHaveCount(0)
  await app.expectTime('25:00')
  await expect(app.startButton).toBeVisible()

  await app.openView('Collection')
  await page.getByRole('button', { name: 'Caught', exact: true }).click()
  await expect(page.getByRole('status')).toHaveText('1 Pokémon found')
  await expect(page.getByRole('img', { name, exact: true })).toBeVisible()

  await app.openView('Stats')
  await expect(page.getByText('Cycle 1', { exact: true })).toBeVisible()
  await expect(page.getByText('In progress · 1/4 focus')).toBeVisible()
  await expect(page.locator('ol').getByText(name, { exact: true })).toBeVisible()
})

for (const [label, start, duration, phase] of [
  ['short break', 'breakButton', '05:00', 'SHORT_BREAK'],
  ['long break', 'longBreakButton', '15:00', 'LONG_BREAK'],
] as const) {
  test(`a completed ${label} also catches a Pokémon`, async ({ app, page, account }) => {
    await app[start].click()
    await page.clock.fastForward(duration)

    await app.caughtSpeciesName()
    const phases = await control.listPhases(account.email)
    expect(phases).toHaveLength(1)
    expect(phases[0]).toMatchObject({ phase, outcome: 'COMPLETED' })
  })
}

test('custom durations are recorded with the completed phase', async ({ app, page, account }) => {
  await app.setDurations({ focus: '2' })
  await app.startButton.click()
  await page.clock.fastForward('02:00')

  await app.caughtSpeciesName()
  const [phase] = await control.listPhases(account.email)
  expect(phase).toMatchObject({ phase: 'FOCUS', focusDuration: 120, elapsedSeconds: 120 })
})

test('the catch reveal can be dismissed with Escape', async ({ app, page }) => {
  await app.breakButton.click()
  await page.clock.fastForward('05:00')
  await app.caughtSpeciesName()

  await page.keyboard.press('Escape')
  await expect(app.catchDialog).toHaveCount(0)
})

test('each completion is recorded exactly once', async ({ app, page, account }) => {
  for (let i = 0; i < 2; i++) {
    await app.breakButton.click()
    await page.clock.fastForward('05:00')
    await app.caughtSpeciesName()
    await app.catchDialog.getByRole('button', { name: 'Got it!' }).click()
    // page.clock only moved the browser's time; let the server see it pass too.
    await control.backdatePhases(account.email, 5 * 60)
  }

  // Let any duplicate (e.g. StrictMode double effect) POST land before counting.
  await page.clock.fastForward('00:05')
  await expect.poll(async () => (await control.listPhases(account.email)).length).toBe(2)
})

test('a phase completed without real time passing on the server earns nothing', async ({ app, page, account }) => {
  // The farming path: fast-forwarding a client clock (here page.clock) to
  // finish phases back to back. The server paces completions in its own time.
  await app.breakButton.click()
  await page.clock.fastForward('05:00')
  await app.caughtSpeciesName()
  await app.catchDialog.getByRole('button', { name: 'Got it!' }).click()

  await app.breakButton.click()
  await page.clock.fastForward('05:00')

  await expect(app.catchDialog.getByRole('heading', { name: "Couldn't catch it" })).toBeVisible()
  const phases = await control.listPhases(account.email)
  expect(phases).toHaveLength(1)
})

test('a session revoked mid-phase shows a catch error instead of a Pokémon', async ({ app, page, account }) => {
  await app.startButton.click()
  await page.clock.fastForward('10:00')
  await control.revokeSessions(account.email)
  await page.clock.fastForward('15:00')

  await expect(app.catchDialog.getByRole('heading', { name: "Couldn't catch it" })).toBeVisible()
  await expect(app.catchDialog).toContainText("Couldn't catch it — try again")
  await app.catchDialog.getByRole('button', { name: 'Try again' }).click()
  await expect(app.catchDialog).toHaveCount(0)
  await app.expectTime('25:00')
})

test('a network failure at completion shows a catch error', async ({ app, page }) => {
  await page.route('**/api/cycles', (route) => route.abort('internetdisconnected'))
  await app.breakButton.click()
  await page.clock.fastForward('05:00')

  await expect(app.catchDialog.getByRole('heading', { name: "Couldn't catch it" })).toBeVisible()
})

test('a server error at completion shows a catch error', async ({ app, page }) => {
  await page.route('**/api/cycles', (route) => route.fulfill({ status: 500, json: { error: 'boom' } }))
  await app.breakButton.click()
  await page.clock.fastForward('05:00')

  await expect(app.catchDialog.getByRole('heading', { name: "Couldn't catch it" })).toBeVisible()
})
