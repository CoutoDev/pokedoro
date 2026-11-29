import { test as base, expect, type BrowserContext, type Page } from '@playwright/test'

import { AppPage } from './app'
import { control, type SeededUser } from './control'
import { BASE_URL } from './env'

export const AUTH_FLAG_KEY = 'pokedoro-auth-flag'
export const TIMER_STORAGE_KEY = 'pokedoro-timer-state'
const SESSION_COOKIE = 'pokedoro_session'

// Sprites (raw.githubusercontent.com) and fonts (Google Fonts) are the only
// third-party requests; stub them so the suite is hermetic and offline-safe.
const SPRITE_HOST = /^https:\/\/raw\.githubusercontent\.com\//
const FONT_HOSTS = /^https:\/\/fonts\.(googleapis|gstatic)\.com\//
const STUB_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>'

/** Browser storage that makes `user` signed in on first load, without the OTP flow. */
export function signedInState(user: Pick<SeededUser, 'token'>) {
  const { hostname } = new URL(BASE_URL)
  return {
    cookies: [
      {
        name: SESSION_COOKIE,
        value: user.token,
        domain: hostname,
        path: '/',
        expires: -1,
        httpOnly: true,
        secure: false,
        sameSite: 'Lax' as const,
      },
    ],
    // AuthContext only calls /api/auth/me when this flag is set.
    origins: [{ origin: BASE_URL, localStorage: [{ name: AUTH_FLAG_KEY, value: '1' }] }],
  }
}

/**
 * Gives an already-open page `user`'s session, as if they had just signed in
 * from this browser; takes effect on the next load (AuthContext reads the
 * flag on mount), which is what exercises useAccountSync's "just logged in" path.
 */
export async function adoptSession(page: Page, user: Pick<SeededUser, 'token'>): Promise<void> {
  await page.context().addCookies(signedInState(user).cookies)
  await page.evaluate((key) => localStorage.setItem(key, '1'), AUTH_FLAG_KEY)
}

/** The timer state the app persisted to localStorage. */
export async function storedTimer(page: Page): Promise<Record<string, unknown> | null> {
  const raw = await page.evaluate((key) => localStorage.getItem(key), TIMER_STORAGE_KEY)
  return raw ? JSON.parse(raw) : null
}

export async function stubExternalHosts(context: BrowserContext): Promise<void> {
  await context.route(SPRITE_HOST, (route) =>
    route.fulfill({ status: 200, contentType: 'image/svg+xml', body: STUB_SVG }),
  )
  await context.route(FONT_HOSTS, (route) =>
    route.request().resourceType() === 'stylesheet'
      ? route.fulfill({ status: 200, contentType: 'text/css', body: '' })
      : route.abort(),
  )
}

/** Fails the test on uncaught page exceptions (not console.error: expected 401s log those). */
export function trackPageErrors(page: Page): Error[] {
  const errors: Error[] = []
  page.on('pageerror', (error) => errors.push(error))
  return errors
}

type Fixtures = {
  /** Start the test already signed in as `account` (seeded session, no OTP traffic). */
  signedIn: boolean
  /** A freshly created user (unique email) with a live session token. */
  account: SeededUser
  app: AppPage
}

export const test = base.extend<Fixtures>({
  signedIn: [false, { option: true }],

  account: async ({}, use) => {
    await use(await control.createUser())
  },

  storageState: async ({ signedIn, account, storageState }, use) => {
    await use(signedIn ? signedInState(account) : storageState)
  },

  context: async ({ context }, use) => {
    await stubExternalHosts(context)
    await use(context)
  },

  page: async ({ page }, use) => {
    const errors = trackPageErrors(page)
    await use(page)
    expect(errors, 'uncaught page errors').toEqual([])
  },

  app: async ({ page }, use) => {
    await use(new AppPage(page))
  },
})

export { expect, control }
