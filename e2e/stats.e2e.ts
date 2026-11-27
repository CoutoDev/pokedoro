import type { Page } from '@playwright/test'

import type { PhaseSeed } from './support/control'
import { adoptSession, control, expect, test } from './support/fixtures'

const tile = (page: Page, label: string) =>
  page.locator('dl > div').filter({ has: page.getByText(label, { exact: true }) })
const value = (page: Page, label: string) => tile(page, label).locator('dd')
const history = (page: Page) => page.getByRole('main').locator('ol')
const setCard = (page: Page, index: number) =>
  history(page).locator(':scope > li').filter({ has: page.getByRole('heading', { name: `Cycle ${index}`, exact: true }) })

/** Phases spaced a minute apart, starting at `start`. */
function timeline(start: string, phases: Omit<PhaseSeed, 'endedAt'>[]): PhaseSeed[] {
  const t0 = new Date(start).getTime()
  return phases.map((p, i) => ({ ...p, endedAt: new Date(t0 + i * 60_000).toISOString() }))
}

test('signed-out users are asked to sign in @mobile', async ({ app, page }) => {
  await app.goto()
  await app.openView('Stats')
  await expect(page.getByText('Sign in to see your stats')).toBeVisible()
})

test.describe('signed in', () => {
  test.use({ signedIn: true })

  test('a new trainer sees zeroed tiles and an empty history', async ({ app, page }) => {
    await app.goto()
    await app.openView('Stats')

    await expect(value(page, 'Cycles completed')).toHaveText('0')
    await expect(tile(page, 'Cycles completed')).toContainText('0/4 focus toward next')
    await expect(tile(page, 'Focus sessions')).toContainText('— finished')
    await expect(tile(page, 'Pokémon caught')).toContainText('0 species')
    await expect(page.getByText('No cycles yet — finish a focus session to start your history.')).toBeVisible()
  })

  test('shows aggregates and per-cycle history for recorded phases @mobile', async ({ app, page, account }) => {
    await control.seedPhases(
      account.email,
      timeline('2026-03-01T09:00:00Z', [
        // Cycle 1: four focus sessions, three short breaks and the closing long break.
        { phase: 'FOCUS', speciesId: 1 },
        { phase: 'SHORT_BREAK', speciesId: 10 },
        { phase: 'FOCUS', speciesId: 4 },
        { phase: 'SHORT_BREAK', speciesId: 13 },
        { phase: 'FOCUS', speciesId: 7 },
        { phase: 'SHORT_BREAK', speciesId: 16 },
        { phase: 'FOCUS', speciesId: 25 },
        { phase: 'LONG_BREAK', speciesId: 150 },
        // Cycle 2: in progress, with one focus abandoned after 2 minutes.
        { phase: 'FOCUS', speciesId: 25 },
        { phase: 'FOCUS', outcome: 'STOPPED', elapsedSeconds: 120 },
      ]),
    )
    await app.goto()
    await app.openView('Stats')

    await expect(value(page, 'Cycles completed')).toHaveText('1')
    await expect(tile(page, 'Cycles completed')).toContainText('1/4 focus toward next')
    await expect(value(page, 'Focus sessions')).toHaveText('5')
    await expect(tile(page, 'Focus sessions')).toContainText('83% finished')
    await expect(value(page, 'Stopped early')).toHaveText('1')
    await expect(tile(page, 'Stopped early')).toContainText('1 focus')
    await expect(tile(page, 'Focus time')).toContainText('2h 05m')
    await expect(tile(page, 'Focus time')).toContainText('2m in stopped')
    await expect(value(page, 'Breaks taken')).toHaveText('4')
    await expect(tile(page, 'Breaks taken')).toContainText('1 long')
    await expect(value(page, 'Pokémon caught')).toHaveText('9')
    await expect(tile(page, 'Pokémon caught')).toContainText('8 species')

    // Newest cycle first.
    await expect(history(page).getByRole('heading')).toHaveText(['Cycle 2', 'Cycle 1'])
    await expect(setCard(page, 2)).toContainText('In progress · 1/4 focus')
    await expect(setCard(page, 2)).toContainText('stopped at 2m of 25m')
    await expect(setCard(page, 1)).toContainText('Complete')
    await expect(setCard(page, 1).getByRole('listitem')).toHaveCount(8)
    await expect(setCard(page, 1)).toContainText('Long break')
    await expect(setCard(page, 1)).toContainText('Mewtwo')
  })

  test('only the 20 most recent cycles are listed', async ({ app, page, account }) => {
    const fourFocuses = Array.from({ length: 4 }, () => ({ phase: 'FOCUS' as const, speciesId: 25 }))
    await control.seedPhases(
      account.email,
      timeline('2026-03-01T00:00:00Z', Array.from({ length: 22 }, () => fourFocuses).flat()),
    )
    await app.goto()
    await app.openView('Stats')

    await expect(value(page, 'Cycles completed')).toHaveText('22')
    const headings = history(page).getByRole('heading')
    await expect(headings).toHaveCount(20)
    await expect(headings.first()).toHaveText('Cycle 22')
    await expect(headings.last()).toHaveText('Cycle 3')
  })

  test('shows the error state when stats fail to load', async ({ app, page }) => {
    await page.route('**/api/cycle-stats', (route) => route.fulfill({ status: 500, json: { error: 'boom' } }))
    await app.goto()
    await app.openView('Stats')

    await expect(page.getByText("Couldn't load your stats — try again")).toBeVisible()
  })

  test.describe('stopping a phase early', () => {
    test.beforeEach(async ({ page, app }) => {
      await page.clock.install()
      await app.goto()
      await app.expectSignedIn()
    })

    test('reset while running records a stopped phase with the elapsed time', async ({ app, page, account }) => {
      await app.startButton.click()
      await page.clock.fastForward('02:00')
      await app.resetButton.click()

      await expect.poll(() => control.listPhases(account.email)).toMatchObject([
        { phase: 'FOCUS', outcome: 'STOPPED', elapsedSeconds: 120 },
      ])
      await app.openView('Stats')
      await expect(value(page, 'Stopped early')).toHaveText('1')
      await expect(setCard(page, 1)).toContainText('stopped at 2m of 25m')
      await expect(value(page, 'Pokémon caught')).toHaveText('0')
    })

    test('reset while paused records only the time actually spent', async ({ app, page, account }) => {
      await app.longBreakButton.click()
      await page.clock.fastForward('03:00')
      await app.pauseButton.click()
      await page.clock.fastForward('10:00')
      await app.resetButton.click()

      await expect.poll(() => control.listPhases(account.email)).toMatchObject([
        { phase: 'LONG_BREAK', outcome: 'STOPPED', elapsedSeconds: 180 },
      ])
    })
  })
})

test('resets made while signed out are not recorded', async ({ app, page, account }) => {
  await page.clock.install()
  await app.goto()
  await app.startButton.click()
  await page.clock.fastForward('02:00')
  await app.resetButton.click()

  await adoptSession(page, account)
  await page.reload()
  await app.expectSignedIn()
  await app.openView('Stats')

  await expect(page.getByText('No cycles yet — finish a focus session to start your history.')).toBeVisible()
  expect(await control.listPhases(account.email)).toEqual([])
})
