import type { Locator } from '@playwright/test'

import type { AppPage } from './support/app'
import { uniqueEmail } from './support/control'
import { AUTH_FLAG_KEY, control, expect, test } from './support/fixtures'

// Every real OTP request in the suite lives in this file. All tests hit the
// server from 127.0.0.1 and share its in-memory per-IP rate limiter, so this
// file runs its tests one at a time (desktop project only, see
// playwright.config.ts) and resets the limiter before each one.
test.describe.configure({ mode: 'default' })

test.beforeEach(async () => {
  await control.resetRateLimits()
})

class LoginDialog {
  readonly email: Locator
  readonly code: Locator
  readonly sendCode: Locator
  readonly verify: Locator
  readonly back: Locator
  readonly close: Locator
  readonly alert: Locator

  constructor(readonly app: AppPage) {
    const dialog = app.page.locator('dialog#login-modal')
    this.email = dialog.getByLabel('Email')
    this.code = dialog.getByLabel('Code')
    this.sendCode = dialog.getByRole('button', { name: 'Send code' })
    this.verify = dialog.getByRole('button', { name: 'Verify' })
    this.back = dialog.getByRole('button', { name: 'Back' })
    this.close = dialog.getByRole('button', { name: 'Close' })
    this.alert = dialog.getByRole('alert')
  }

  async open() {
    await this.app.signInButton.click()
    await expect(this.email).toBeVisible()
  }

  async requestCode(email: string) {
    await this.email.fill(email)
    await this.sendCode.click()
    await expect(this.code).toBeVisible()
  }

  async submitCode(code: string) {
    await this.code.fill(code)
    await this.verify.click()
  }

  /** Full happy path: open → email → real OTP from the server → verify. */
  async signIn(email: string, { otpEmail = email }: { otpEmail?: string } = {}) {
    await this.open()
    await this.requestCode(email)
    await this.submitCode(await control.otpFor(otpEmail))
    await expect(this.app.dialog).toHaveCount(0)
    await this.app.expectSignedIn()
  }
}

const wrongCode = (code: string) => (code === '000000' ? '111111' : '000000')

test.beforeEach(async ({ app }) => {
  await app.goto()
})

test.describe('sign in with an emailed code', () => {
  test('a new email registers an account and signs in', async ({ app, page }) => {
    const email = uniqueEmail('new')
    expect(await control.userExists(email)).toBe(false)

    await new LoginDialog(app).signIn(email)

    expect(await control.userExists(email)).toBe(true)
    await app.accountButton.click()
    await expect(app.dialog).toContainText(`Signed in as ${email}`)
    expect(await page.evaluate((k) => localStorage.getItem(k), AUTH_FLAG_KEY)).toBe('1')
  })

  test('an existing account signs back into the same data', async ({ app }) => {
    const user = await control.createUser()
    await control.seedPhases(user.email, [{ phase: 'FOCUS', endedAt: '2026-01-01T10:00:00Z', speciesId: 25 }])

    await new LoginDialog(app).signIn(user.email)
    await app.openView('Collection')

    await app.page.getByRole('button', { name: 'Caught', exact: true }).click()
    await expect(app.page.getByRole('status')).toHaveText('1 Pokémon found')
    await expect(app.page.getByRole('img', { name: 'Pikachu' })).toBeVisible()
  })

  test('the email is case-normalized', async ({ app }) => {
    const email = uniqueEmail('mixed')
    await new LoginDialog(app).signIn(email.toUpperCase(), { otpEmail: email })

    await app.accountButton.click()
    await expect(app.dialog).toContainText(`Signed in as ${email}`)
  })

  test('the session cookie is HttpOnly and not readable from page scripts', async ({ app, page }) => {
    await new LoginDialog(app).signIn(uniqueEmail())

    expect(await page.evaluate(() => document.cookie)).not.toContain('pokedoro_session')
    const cookie = (await page.context().cookies()).find((c) => c.name === 'pokedoro_session')
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax' })
  })

  test('the sign-in survives a reload', async ({ app, page }) => {
    await new LoginDialog(app).signIn(uniqueEmail())
    await page.reload()
    await app.expectSignedIn()
  })

  test('signing in while a focus session runs keeps it running and saves it to the account', async ({ app, page }) => {
    await page.clock.install()
    await app.goto()
    await app.startButton.click()
    await page.clock.fastForward('03:00')

    const email = uniqueEmail('claim')
    await new LoginDialog(app).signIn(email)

    await expect(app.pauseButton).toBeVisible()
    await app.expectTime('22:00')
    await expect.poll(() => control.timerState(email)).toMatchObject({ status: 'RUNNING', phase: 'FOCUS' })
  })
})

test.describe('sign-in errors', () => {
  test('a malformed email is rejected by the server', async ({ app }) => {
    const login = new LoginDialog(app)
    await login.open()
    await login.email.fill('a@b')
    await login.sendCode.click()

    await expect(login.alert).toHaveText('Invalid email')
    await expect(login.email).toBeVisible()
  })

  test('a wrong code shows an error and the right code still works', async ({ app }) => {
    const email = uniqueEmail()
    const login = new LoginDialog(app)
    await login.open()
    await login.requestCode(email)
    const code = await control.otpFor(email)

    await login.submitCode(wrongCode(code))
    await expect(login.alert).toHaveText('Invalid code')
    await app.expectSignedOut()

    await login.submitCode(code)
    await app.expectSignedIn()
  })

  test('a code of the wrong length is rejected as an invalid request', async ({ app }) => {
    const login = new LoginDialog(app)
    await login.open()
    await login.requestCode(uniqueEmail())

    await login.submitCode('12345')
    await expect(login.alert).toHaveText('Invalid request')
  })

  test('after 5 wrong codes the code is locked, even for the right code', async ({ app }) => {
    const email = uniqueEmail('lockout')
    const login = new LoginDialog(app)
    await login.open()
    await login.requestCode(email)
    const code = await control.otpFor(email)

    for (let attempt = 0; attempt < 5; attempt++) {
      await login.submitCode(wrongCode(code))
      await expect(login.alert).toHaveText('Invalid code')
      await login.code.fill('')
    }

    await login.submitCode(code)
    await expect(login.alert).toHaveText('Too many attempts')
    await app.expectSignedOut()
  })

  test('after 10 wrong codes in an hour the email is locked, even with a fresh right code', async ({ app }) => {
    // Fresh codes reset the 5-per-code cap; the per-email cap is what stops
    // an attacker from cycling codes (from many IPs) to keep guessing.
    const email = uniqueEmail('brute')
    const login = new LoginDialog(app)
    await login.open()

    let code: string | undefined
    for (let round = 0; round < 2; round++) {
      await login.requestCode(email)
      code = await control.otpFor(email, { previous: code })
      for (let attempt = 0; attempt < 5; attempt++) {
        await login.submitCode(wrongCode(code))
        await expect(login.alert).toHaveText('Invalid code')
        await login.code.fill('')
      }
      await login.back.click()
    }

    await login.requestCode(email)
    const freshCode = await control.otpFor(email, { previous: code })
    await login.submitCode(freshCode)

    await expect(login.alert).toHaveText('Too many requests, please try again later')
    await app.expectSignedOut()
  })

  test('an expired code is rejected', async ({ app }) => {
    const email = uniqueEmail('expired')
    const login = new LoginDialog(app)
    await login.open()
    await login.requestCode(email)
    const code = await control.otpFor(email)

    await control.expireOtps(email)
    await login.submitCode(code)

    await expect(login.alert).toHaveText('Code expired or not found')
    await app.expectSignedOut()
  })

  test('requesting a new code invalidates the previous one', async ({ app }) => {
    const email = uniqueEmail('resend')
    const login = new LoginDialog(app)
    await login.open()
    await login.requestCode(email)
    const first = await control.otpFor(email)

    await login.back.click()
    await expect(login.email).toHaveValue(email)
    await login.sendCode.click()
    const second = await control.otpFor(email, { previous: first })

    await login.submitCode(first)
    await expect(login.alert).toHaveText('Invalid code')

    await login.submitCode(second)
    await app.expectSignedIn()
  })

  test('a code can only be used once', async ({ app, page }) => {
    const email = uniqueEmail('replay')
    await new LoginDialog(app).signIn(email)
    const used = await control.otpFor(email)

    const res = await page.request.post('/api/auth/verify-otp', { data: { email, code: used } })
    expect(res.status()).toBe(400)
    expect(await res.json()).toEqual({ error: 'Code expired or not found' })
  })

  test('a 4th code request for the same email within 10 minutes is rate limited', async ({ app }) => {
    const email = uniqueEmail('ratelimit')
    const login = new LoginDialog(app)
    await login.open()

    for (let request = 0; request < 3; request++) {
      await login.requestCode(email)
      await login.back.click()
    }

    await login.sendCode.click()
    await expect(login.alert).toHaveText('Too many requests, please try again later')
    await expect(login.code).toHaveCount(0)
  })
})

test.describe('dialog navigation', () => {
  test('Back returns to the email step keeping the email', async ({ app }) => {
    const email = uniqueEmail()
    const login = new LoginDialog(app)
    await login.open()
    await login.requestCode(email)
    await login.code.fill('123')

    await login.back.click()
    await expect(login.email).toHaveValue(email)
    await login.sendCode.click()
    await expect(login.code).toHaveValue('')
  })

  test('closing the dialog resets it to an empty email step', async ({ app }) => {
    const login = new LoginDialog(app)
    await login.open()
    await login.requestCode(uniqueEmail())
    await login.close.click()
    await expect(app.dialog).toHaveCount(0)

    await login.open()
    await expect(login.email).toHaveValue('')
    await expect(login.code).toHaveCount(0)
  })

  test('Escape closes the dialog', async ({ app, page }) => {
    const login = new LoginDialog(app)
    await login.open()
    await page.keyboard.press('Escape')
    await expect(app.dialog).toHaveCount(0)
  })

  test('an empty email cannot be submitted', async ({ app, page }) => {
    const login = new LoginDialog(app)
    await login.open()
    const requests: string[] = []
    page.on('request', (r) => r.url().includes('/api/auth/') && requests.push(r.url()))

    await login.sendCode.click()

    await expect(login.email).toBeVisible()
    expect(await login.email.evaluate((el: HTMLInputElement) => el.validity.valueMissing)).toBe(true)
    expect(requests).toEqual([])
  })

  test('closing the dialog clears a previous error', async ({ app }) => {
    test.fail(true, 'BUG: the auth error lives in AuthContext and is not cleared when the dialog closes')

    const login = new LoginDialog(app)
    await login.open()
    await login.email.fill('a@b')
    await login.sendCode.click()
    await expect(login.alert).toHaveText('Invalid email')
    await login.close.click()

    await login.open()
    await expect(login.alert).toHaveCount(0, { timeout: 1_500 })
  })
})

test.describe('sign out and stale sessions', () => {
  test.use({ signedIn: true })

  test('signing out resets the timer, clears the flag and hides account data', async ({ app, page, account }) => {
    await page.clock.install()
    await app.goto()
    await app.expectSignedIn()
    await app.startButton.click()
    await page.clock.fastForward('02:00')

    await app.accountButton.click()
    await expect(app.dialog).toContainText(`Signed in as ${account.email}`)
    await app.dialog.getByRole('button', { name: 'Sign out' }).click()

    await expect(app.dialog).toHaveCount(0)
    await app.expectSignedOut()
    await app.expectTime('25:00')
    await expect(app.startButton).toBeVisible()
    expect(await page.evaluate((k) => localStorage.getItem(k), AUTH_FLAG_KEY)).toBeNull()

    await app.openView('Collection')
    await expect(page.getByText('Sign in to see your collection')).toBeVisible()
    await app.openView('Stats')
    await expect(page.getByText('Sign in to see your stats')).toBeVisible()

    // The server session is gone too, not just the client state.
    expect((await page.request.get('/api/auth/me')).status()).toBe(401)
  })

  test('a revoked session is treated as signed out on the next load', async ({ app, page, account }) => {
    await app.expectSignedIn()
    await control.revokeSessions(account.email)
    await page.reload()

    await app.expectSignedOut()
    expect(await page.evaluate((k) => localStorage.getItem(k), AUTH_FLAG_KEY)).toBeNull()
  })

  test('an expired session is treated as signed out on the next load', async ({ app, page, account }) => {
    await app.expectSignedIn()
    await control.expireSessions(account.email)
    await page.reload()

    await app.expectSignedOut()
  })
})
