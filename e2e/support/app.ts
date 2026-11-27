import { expect, type Locator, type Page } from '@playwright/test'

import type { Phase } from './control'

export const PHASE_CAPTION: Record<Phase, string> = {
  FOCUS: 'Focus session',
  SHORT_BREAK: 'Short break',
  LONG_BREAK: 'Long break',
}

/** Locators and multi-step actions for the Pokédoro SPA, queried by role/label like a user would. */
export class AppPage {
  readonly header: Locator
  readonly nav: Locator
  readonly display: Locator
  readonly dialog: Locator

  constructor(readonly page: Page) {
    this.header = page.locator('header')
    this.nav = page.getByRole('navigation', { name: 'Main navigation' })
    this.display = page.locator('.display')
    this.dialog = page.getByRole('dialog')
  }

  async goto(): Promise<void> {
    await this.page.goto('/')
    await expect(this.page.getByRole('main')).toBeVisible()
  }

  // ── header ────────────────────────────────────────────────────────────
  get signInButton() {
    return this.header.getByRole('button', { name: 'Sign in' })
  }
  get accountButton() {
    return this.header.getByRole('button', { name: 'Account' })
  }
  get settingsButton() {
    return this.header.getByRole('button', { name: 'Settings' })
  }

  async expectSignedOut() {
    await expect(this.signInButton).toBeVisible()
    await expect(this.accountButton).toHaveCount(0)
  }

  async expectSignedIn() {
    await expect(this.accountButton).toBeVisible()
    await expect(this.signInButton).toHaveCount(0)
  }

  // ── navigation ────────────────────────────────────────────────────────
  async openView(name: 'Timer' | 'Collection' | 'Stats') {
    const tab = this.nav.getByRole('button', { name })
    await tab.click()
    await expect(tab).toHaveAttribute('aria-current', 'true')
  }

  // ── timer ─────────────────────────────────────────────────────────────
  button(name: string) {
    return this.page.getByRole('main').getByRole('button', { name, exact: true })
  }
  get startButton() {
    return this.button('Start')
  }
  get pauseButton() {
    return this.button('Pause')
  }
  get resumeButton() {
    return this.button('Resume')
  }
  get resetButton() {
    return this.button('Reset')
  }
  get breakButton() {
    return this.button('Break')
  }
  get longBreakButton() {
    return this.button('Long Break')
  }

  async expectTime(mmss: string | RegExp, options?: { timeout?: number }) {
    await expect(this.display).toContainText(mmss, options)
  }

  async expectPhase(phase: Phase) {
    await expect(this.display).toContainText(PHASE_CAPTION[phase])
  }

  /** The `MM:SS` currently shown, in seconds. */
  async remainingSeconds(): Promise<number> {
    const text = (await this.display.innerText()).match(/(\d{2}):(\d{2})/)
    if (!text) throw new Error('no time on display')
    return Number(text[1]) * 60 + Number(text[2])
  }

  // ── settings ──────────────────────────────────────────────────────────
  settingsInput(which: 'focus' | 'short' | 'long') {
    const label = {
      focus: 'Focus length (minutes)',
      short: 'Short break length (minutes)',
      long: 'Long break length (minutes)',
    }[which]
    return this.dialog.getByLabel(label)
  }

  async setDurations(values: Partial<Record<'focus' | 'short' | 'long', string>>) {
    await this.settingsButton.click()
    await expect(this.dialog.getByRole('heading', { name: 'Settings' })).toBeVisible()
    for (const [which, value] of Object.entries(values)) {
      await this.settingsInput(which as 'focus' | 'short' | 'long').fill(value)
    }
    await this.dialog.getByRole('button', { name: 'Save and apply' }).click()
    await expect(this.dialog).toHaveCount(0)
  }

  // ── catch reveal ──────────────────────────────────────────────────────
  get catchDialog() {
    return this.page.locator('dialog.catch-reveal')
  }

  /** Waits for the "Caught!" reveal and returns the species display name. */
  async caughtSpeciesName(): Promise<string> {
    await expect(this.catchDialog.getByRole('heading', { name: 'Caught!' })).toBeVisible()
    const name = await this.catchDialog.getByRole('img').getAttribute('alt')
    if (!name) throw new Error('caught pokemon has no name')
    return name
  }
}
