import { AppPage } from './support/app'
import { adoptSession, control, expect, signedInState, stubExternalHosts, test } from './support/fixtures'

// Timer <-> account sync (useAccountSync). Sessions are seeded rather than
// created through the OTP flow; a page load with a fresh session is exactly
// the "just logged in" transition the sync policy keys on.
test.beforeEach(async ({ page }) => {
  await page.clock.install()
})

test('a guest session in progress is claimed by the account on sign-in', async ({ app, page, account }) => {
  await app.goto()
  await app.startButton.click()
  await page.clock.fastForward('03:00')

  await adoptSession(page, account)
  await page.reload()

  await app.expectSignedIn()
  await expect(app.pauseButton).toBeVisible()
  await app.expectTime('22:00')
  await expect.poll(() => control.timerState(account.email)).toMatchObject({ status: 'RUNNING', phase: 'FOCUS' })
})

test.describe('signed in', () => {
  test.use({ signedIn: true })

  test('another device restores the account timer', async ({ app, page, browser, account }) => {
    await app.goto()
    await app.expectSignedIn()
    await app.breakButton.click()
    await page.clock.fastForward('01:00')
    await app.pauseButton.click()
    await expect
      .poll(() => control.timerState(account.email))
      .toMatchObject({ status: 'PAUSED', phase: 'SHORT_BREAK', remaining: 240 })

    const otherDevice = await browser.newContext({ storageState: signedInState(account) })
    await stubExternalHosts(otherDevice)
    const other = new AppPage(await otherDevice.newPage())
    await other.goto()

    await other.expectSignedIn()
    await other.expectPhase('SHORT_BREAK')
    await other.expectTime('04:00')
    await expect(other.resumeButton).toBeVisible()
    await otherDevice.close()
  })

  test('a running session continues counting down on another device', async ({ app, browser, account }) => {
    await app.goto()
    await app.expectSignedIn()
    await app.startButton.click()
    await expect.poll(() => control.timerState(account.email)).toMatchObject({ status: 'RUNNING' })

    const otherDevice = await browser.newContext({ storageState: signedInState(account) })
    await stubExternalHosts(otherDevice)
    const other = new AppPage(await otherDevice.newPage())
    await other.goto()

    await expect(other.pauseButton).toBeVisible()
    await other.expectTime(/24:[3-5]\d|25:00/)
    await otherDevice.close()
  })

  test('signing out keeps the account state, and signing back in restores it', async ({ app, page, account }) => {
    await app.goto()
    await app.expectSignedIn()
    await app.startButton.click()
    await page.clock.fastForward('05:00')
    await app.pauseButton.click()
    await expect.poll(() => control.timerState(account.email)).toMatchObject({ status: 'PAUSED', remaining: 1200 })

    await app.accountButton.click()
    await app.dialog.getByRole('button', { name: 'Sign out' }).click()
    await app.expectSignedOut()
    await app.expectTime('25:00')
    // Logout resets only this browser; the account keeps its saved state.
    expect(await control.timerState(account.email)).toMatchObject({ status: 'PAUSED', remaining: 1200 })

    await adoptSession(page, await control.createSession(account.email))
    await page.reload()

    await app.expectSignedIn()
    await app.expectTime('20:00')
    await expect(app.resumeButton).toBeVisible()
  })

  test('settings changes are saved to the account', async ({ app, account }) => {
    await app.goto()
    await app.expectSignedIn()
    await app.setDurations({ focus: '40', short: '8', long: '30' })

    await expect
      .poll(() => control.timerState(account.email))
      .toMatchObject({ focusDuration: 2400, shortBreakDuration: 480, longBreakDuration: 1800 })
  })

  test('pause, resume and reset are each saved to the account', async ({ app, page, account }) => {
    await app.goto()
    await app.expectSignedIn()
    const state = () => control.timerState(account.email)

    await app.longBreakButton.click()
    await expect.poll(state).toMatchObject({ status: 'RUNNING', phase: 'LONG_BREAK' })
    await page.clock.fastForward('01:00')
    await app.pauseButton.click()
    await expect.poll(state).toMatchObject({ status: 'PAUSED' })
    await app.resumeButton.click()
    await expect.poll(state).toMatchObject({ status: 'RUNNING' })
    await app.resetButton.click()
    await expect.poll(state).toMatchObject({ status: 'IDLE', phase: 'FOCUS' })
  })
})
