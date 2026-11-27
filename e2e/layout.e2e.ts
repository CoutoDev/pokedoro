import { expect, test } from './support/fixtures'

// Viewport-dependent layout. Tests tagged @mobile also run in the mobile
// project; mobile-only assertions skip themselves on desktop.

test.beforeEach(async ({ app }) => {
  await app.goto()
})

test('bottom navigation switches between all three views @mobile', async ({ app, page }) => {
  const box = await app.nav.boundingBox()
  const viewport = page.viewportSize()!
  expect(box!.y + box!.height).toBeCloseTo(viewport.height, 0)

  await app.openView('Collection')
  await expect(page.getByText('Sign in to see your collection')).toBeVisible()
  await expect(app.display).toHaveCount(0)

  await app.openView('Stats')
  await expect(page.getByText('Sign in to see your stats')).toBeVisible()

  await app.openView('Timer')
  await app.expectTime('25:00')
  await expect(app.nav.getByRole('button', { name: 'Collection' })).toHaveAttribute('aria-current', 'false')
})

test('the timer state survives switching views @mobile', async ({ app, page }) => {
  await page.clock.install()
  await app.goto()
  await app.startButton.click()
  await page.clock.fastForward('01:00')

  await app.openView('Stats')
  await page.clock.fastForward('01:00')
  await app.openView('Timer')

  await app.expectTime('23:00')
  await expect(app.pauseButton).toBeVisible()
})

test('dialogs are pinned to the bottom edge on mobile and lock page scroll @mobile', async ({ app, page, isMobile }) => {
  test.skip(!isMobile, 'mobile-only layout')

  await app.settingsButton.click()
  const dialog = page.locator('dialog#settings-modal')
  await expect(dialog).toBeVisible()

  const box = (await dialog.boundingBox())!
  const viewport = page.viewportSize()!
  expect(box.y + box.height).toBeCloseTo(viewport.height, 0)
  expect(box.width).toBeCloseTo(viewport.width, 0)
  expect(await page.evaluate(() => document.documentElement.style.overflow)).toBe('hidden')

  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.style.overflow)).toBe('')
})

test('dialogs stay pinned to the bottom when the page is scrolled on mobile @mobile', async ({ app, page, isMobile }) => {
  test.skip(!isMobile, 'mobile-only layout')

  // Make the page taller than the viewport and scroll down before opening.
  await page.evaluate(() => {
    document.querySelector('main')!.style.minHeight = '3000px'
    window.scrollTo(0, 1500)
  })
  await app.settingsButton.evaluate((el: HTMLElement) => el.click())
  const dialog = page.locator('dialog#settings-modal')
  await expect(dialog).toBeVisible()

  const box = (await dialog.boundingBox())!
  expect(box.y + box.height).toBeCloseTo(page.viewportSize()!.height, 0)
})

test('dialogs are centered on desktop', async ({ app, page }) => {
  await app.signInButton.click()
  const dialog = page.locator('dialog#login-modal')
  await expect(dialog).toBeVisible()

  const box = (await dialog.boundingBox())!
  const viewport = page.viewportSize()!
  expect(box.x + box.width / 2).toBeCloseTo(viewport.width / 2, -1)
  expect(box.y + box.height / 2).toBeCloseTo(viewport.height / 2, -1)
})

test('content stays above the fixed bottom navigation @mobile', async ({ app, page }) => {
  const nav = (await app.nav.boundingBox())!
  await app.longBreakButton.scrollIntoViewIfNeeded()
  const button = (await app.longBreakButton.boundingBox())!
  expect(button.y + button.height).toBeLessThanOrEqual(nav.y)
  await app.longBreakButton.click()
  await app.expectPhase('LONG_BREAK')
})
