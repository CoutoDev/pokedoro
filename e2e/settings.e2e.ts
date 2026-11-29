import { expect, storedTimer, test } from './support/fixtures'

test.beforeEach(async ({ page, app }) => {
  await page.clock.install()
  await app.goto()
})

test('the dialog opens prefilled with the current durations and focuses the first field @mobile', async ({ app }) => {
  await app.settingsButton.click()

  await expect(app.settingsInput('focus')).toHaveValue('25')
  await expect(app.settingsInput('short')).toHaveValue('05')
  await expect(app.settingsInput('long')).toHaveValue('15')
  await expect(app.settingsInput('focus')).toBeFocused()
})

test('saving applies new focus, short break and long break lengths', async ({ app, page }) => {
  await app.setDurations({ focus: '10', short: '3', long: '20' })
  await app.expectTime('10:00')

  await app.startButton.click()
  await page.clock.fastForward('00:01')
  await app.expectTime('09:59')
  await app.pauseButton.click()

  // Re-opening shows what was saved.
  await app.settingsButton.click()
  await expect(app.settingsInput('focus')).toHaveValue('10')
  await expect(app.settingsInput('short')).toHaveValue('03')
  await expect(app.settingsInput('long')).toHaveValue('20')
})

test('saved short and long break lengths drive the break buttons', async ({ app }) => {
  await app.setDurations({ short: '3', long: '20' })

  await app.breakButton.click()
  await app.expectTime('03:00')
})

test('saved long break length drives the long break button', async ({ app }) => {
  await app.setDurations({ long: '20' })

  await app.longBreakButton.click()
  await app.expectTime('20:00')
})

test('Cancel discards edits', async ({ app }) => {
  await app.settingsButton.click()
  await app.settingsInput('focus').fill('45')
  await app.dialog.getByRole('button', { name: 'Cancel' }).click()

  await expect(app.dialog).toHaveCount(0)
  await app.expectTime('25:00')
  await app.settingsButton.click()
  await expect(app.settingsInput('focus')).toHaveValue('25')
})

test('Escape discards edits @mobile', async ({ app, page }) => {
  await app.settingsButton.click()
  await app.settingsInput('focus').fill('45')
  await page.keyboard.press('Escape')

  await expect(app.dialog).toHaveCount(0)
  await app.expectTime('25:00')
})

test('pressing Enter in a field saves, like clicking Save', async ({ app }) => {
  await app.settingsButton.click()
  await app.settingsInput('focus').fill('12')
  await app.settingsInput('focus').press('Enter')

  await expect(app.dialog).toHaveCount(0)
  await app.expectTime('12:00')
})

for (const [label, value] of [['empty', ''], ['zero', '0'], ['negative', '-5']] as const) {
  test(`an ${label} value keeps the previous duration`, async ({ app }) => {
    await app.setDurations({ focus: '30' })
    await app.setDurations({ focus: value, short: value, long: value })

    await app.expectTime('30:00')
    await app.breakButton.click()
    await app.expectTime('05:00')
  })
}

test('fractional minutes are accepted', async ({ app }) => {
  await app.setDurations({ focus: '1.5' })
  await app.expectTime('01:30')
})

test('saved durations persist across a reload', async ({ app, page }) => {
  await app.setDurations({ focus: '40', short: '7', long: '25' })
  await page.reload()

  await app.expectTime('40:00')
  expect(await storedTimer(page)).toMatchObject({ focusDuration: 2400, shortBreakDuration: 420, longBreakDuration: 1500 })
})

// Expected to fail until fixed; a short timeout keeps the known failure cheap.
test.describe('known bugs', () => {
  const FAST = { timeout: 1_500 }

  test('saving settings while paused keeps the paused remaining time', async ({ app, page }) => {
    test.fail(true, 'BUG: SET_DURATION overwrites `remaining` with the focus length regardless of status/phase')

    await app.startButton.click()
    await page.clock.fastForward('05:00')
    await app.pauseButton.click()
    await app.setDurations({})

    await app.expectTime('20:00', FAST)
  })

  test('saving settings during a paused break keeps showing the break time', async ({ app, page }) => {
    test.fail(true, 'BUG: SET_DURATION overwrites `remaining` with the focus length even mid-break')

    await app.breakButton.click()
    await page.clock.fastForward('01:00')
    await app.pauseButton.click()
    await app.setDurations({})

    await app.expectTime('04:00', FAST)
  })

  test('re-saving a sub-minute duration without edits keeps it', async ({ app }) => {
    test.fail(true, 'BUG: the dialog prefills whole minutes ("00" for 30s), which re-saves as 0 → a 00:00 focus')

    await app.setDurations({ focus: '0.5' })
    await app.expectTime('00:30')
    await app.setDurations({})

    await app.expectTime('00:30', FAST)
  })

  test('custom durations survive pressing Reset', async ({ app }) => {
    test.fail(true, 'BUG: RESET restores initialTimerState wholesale, discarding the saved durations')

    await app.setDurations({ focus: '10' })
    await app.startButton.click()
    await app.resetButton.click()

    await app.expectTime('10:00', FAST)
  })

  test('custom durations survive completing a phase', async ({ app, page }) => {
    test.fail(true, 'BUG: the post-completion RESET discards the saved durations too')

    await app.setDurations({ short: '2' })
    await app.breakButton.click()
    await page.clock.fastForward('02:00')
    await expect(app.catchDialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(app.catchDialog).toHaveCount(0)
    await app.breakButton.click()

    await app.expectTime('02:00', FAST)
  })
})
