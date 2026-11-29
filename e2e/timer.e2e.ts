import { expect, storedTimer, test, TIMER_STORAGE_KEY } from './support/fixtures'

// Guest (signed-out) timer behavior. Every test fakes the page clock so
// minutes-long phases complete instantly and deterministically.
test.beforeEach(async ({ page, app }) => {
  await page.clock.install()
  await app.goto()
})

test.describe('initial state', () => {
  test('shows an idle 25-minute focus session with start and break controls @mobile', async ({ app }) => {
    await app.expectTime('25:00')
    await app.expectPhase('FOCUS')
    await expect(app.startButton).toBeVisible()
    await expect(app.breakButton).toBeVisible()
    await expect(app.longBreakButton).toBeVisible()
    await expect(app.pauseButton).toHaveCount(0)
    await expect(app.resetButton).toHaveCount(0)
    await app.expectSignedOut()
  })
})

test.describe('focus session controls', () => {
  test('start counts down once per second @mobile', async ({ app, page }) => {
    await app.startButton.click()

    await expect(app.pauseButton).toBeVisible()
    await expect(app.resetButton).toBeVisible()
    await expect(app.startButton).toHaveCount(0)

    await page.clock.fastForward('00:01')
    await app.expectTime('24:59')
    await page.clock.fastForward('01:59')
    await app.expectTime('23:00')
  })

  test('pause freezes the countdown and resume continues from the same point', async ({ app, page }) => {
    await app.startButton.click()
    await page.clock.fastForward('05:00')
    await app.pauseButton.click()

    await app.expectTime('20:00')
    await expect(app.resumeButton).toBeVisible()

    // Time spent paused must not count against the session.
    await page.clock.fastForward('10:00')
    await app.expectTime('20:00')

    await app.resumeButton.click()
    await expect(app.pauseButton).toBeVisible()
    await page.clock.fastForward('00:30')
    await app.expectTime('19:30')
  })

  test('pause and resume can be repeated', async ({ app, page }) => {
    await app.startButton.click()
    for (let i = 0; i < 3; i++) {
      await page.clock.fastForward('01:00')
      await app.pauseButton.click()
      await page.clock.fastForward('03:00')
      await app.resumeButton.click()
    }
    await page.clock.fastForward('00:01')
    await app.expectTime('21:59')
  })

  test('reset while running returns to an idle full-length focus session', async ({ app, page }) => {
    await app.startButton.click()
    await page.clock.fastForward('03:00')
    await app.resetButton.click()

    await app.expectTime('25:00')
    await app.expectPhase('FOCUS')
    await expect(app.startButton).toBeVisible()

    // The interval is gone: time passing no longer changes the display.
    await page.clock.fastForward('01:00')
    await app.expectTime('25:00')
  })

  test('reset while paused returns to idle', async ({ app, page }) => {
    await app.startButton.click()
    await page.clock.fastForward('03:00')
    await app.pauseButton.click()
    await app.resetButton.click()

    await app.expectTime('25:00')
    await expect(app.startButton).toBeVisible()
  })
})

test.describe('breaks', () => {
  test('a short break runs for 5 minutes', async ({ app, page }) => {
    await app.breakButton.click()
    await app.expectPhase('SHORT_BREAK')
    await app.expectTime('05:00')
    await page.clock.fastForward('01:00')
    await app.expectTime('04:00')
  })

  test('a long break runs for 15 minutes', async ({ app, page }) => {
    await app.longBreakButton.click()
    await app.expectPhase('LONG_BREAK')
    await app.expectTime('15:00')
    await page.clock.fastForward('01:00')
    await app.expectTime('14:00')
  })
})

test.describe('completing a phase as a guest', () => {
  const cases = [
    { phase: 'focus', start: 'startButton', duration: '25:00' },
    { phase: 'short break', start: 'breakButton', duration: '05:00' },
    { phase: 'long break', start: 'longBreakButton', duration: '15:00' },
  ] as const

  for (const { phase, start, duration } of cases) {
    test(`a finished ${phase} nudges the guest to sign in, then resets the timer`, async ({ app, page }) => {
      await app[start].click()
      await page.clock.fastForward(duration)

      const nudge = app.catchDialog
      await expect(nudge.getByRole('heading', { name: 'Sign in to catch Pokémon' })).toBeVisible()
      await expect(nudge).toContainText("this catch didn't count")

      // The timer resets behind the dialog.
      await app.expectTime('25:00')
      await app.expectPhase('FOCUS')

      await nudge.getByRole('button', { name: 'Sign in' }).click()
      await expect(nudge).toHaveCount(0)
      await expect(app.startButton).toBeVisible()
    })
  }

  test('the sign-in nudge can be dismissed with Escape @mobile', async ({ app, page }) => {
    await app.breakButton.click()
    await page.clock.fastForward('05:00')
    await expect(app.catchDialog).toBeVisible()

    await page.keyboard.press('Escape')
    await expect(app.catchDialog).toHaveCount(0)
  })

  test('the countdown never goes negative when the tab was throttled past the deadline', async ({ app, page }) => {
    await app.breakButton.click()
    // One big jump, as when a background tab's timers are throttled.
    await page.clock.fastForward('20:00')
    await expect(app.catchDialog).toBeVisible()
    await app.expectTime('25:00')
  })
})

test.describe('persistence across reloads', () => {
  test('a running session keeps running after a reload, accounting for elapsed time', async ({ app, page }) => {
    await app.startButton.click()
    await page.clock.fastForward('02:00')
    await page.reload()

    await expect(app.pauseButton).toBeVisible()
    await app.expectTime('23:00')
    await page.clock.fastForward('01:00')
    await app.expectTime('22:00')
  })

  test('a paused session stays paused at the same time after a reload', async ({ app, page }) => {
    await app.longBreakButton.click()
    await page.clock.fastForward('04:00')
    await app.pauseButton.click()
    await page.reload()

    await app.expectPhase('LONG_BREAK')
    await app.expectTime('11:00')
    await expect(app.resumeButton).toBeVisible()
    await page.clock.fastForward('05:00')
    await app.expectTime('11:00')
  })

  test('a session whose deadline passed while the tab was closed completes on the next load', async ({ app, page }) => {
    await app.startButton.click()
    await page.clock.fastForward('01:00')
    // Simulate the tab being closed past the deadline.
    await page.evaluate((key) => {
      const state = JSON.parse(localStorage.getItem(key)!)
      state.sessionTimeout = new Date(Date.now() - 1000).toISOString()
      localStorage.setItem(key, JSON.stringify(state))
    }, TIMER_STORAGE_KEY)
    await page.reload()

    await expect(app.catchDialog.getByRole('heading', { name: 'Sign in to catch Pokémon' })).toBeVisible()
    await app.expectTime('25:00')
  })

  const corruptStates = {
    'invalid JSON': '{not json',
    'a stale/unknown shape': JSON.stringify({ duration: 1500, isRunning: true }),
    'out-of-range values': JSON.stringify({
      id: 'x', phase: 'FOCUS', status: 'IDLE', focusDuration: -5, shortBreakDuration: 300,
      longBreakDuration: 900, sessionTimeout: null, pausedAt: null, resumedAt: null, resetAt: null, remaining: -5,
    }),
  }

  for (const [label, raw] of Object.entries(corruptStates)) {
    test(`falls back to defaults when stored state is ${label}`, async ({ app, page }) => {
      await page.evaluate(([key, value]) => localStorage.setItem(key, value), [TIMER_STORAGE_KEY, raw] as const)
      await page.reload()

      await app.expectTime('25:00')
      await app.expectPhase('FOCUS')
      await expect(app.startButton).toBeVisible()
    })
  }

  test('a RUNNING state with no deadline is treated as idle', async ({ app, page }) => {
    await app.startButton.click()
    await page.clock.fastForward('01:00')
    await page.evaluate((key) => {
      const state = JSON.parse(localStorage.getItem(key)!)
      state.sessionTimeout = null
      localStorage.setItem(key, JSON.stringify(state))
    }, TIMER_STORAGE_KEY)
    await page.reload()

    await expect(app.startButton).toBeVisible()
    await page.clock.fastForward('01:00')
    expect((await storedTimer(page))?.status).toBe('IDLE')
  })
})
