import type { Page } from '@playwright/test'

import { pokemonSpecies } from '../src/shared/data/pokemonSpecies'

import { control, expect, test } from './support/fixtures'

const TOTAL = pokemonSpecies.length
const PAGE_SIZE = 10
const pages = (n: number) => Math.max(1, Math.ceil(n / PAGE_SIZE))
const countWhere = (pred: (s: (typeof pokemonSpecies)[number]) => boolean) => pokemonSpecies.filter(pred).length

const collection = (page: Page) => ({
  found: page.getByRole('status'),
  search: page.getByLabel('Search'),
  type: page.getByLabel('Type'),
  rarity: page.getByLabel('Rarity'),
  status: (name: 'All' | 'Caught' | 'Uncaught') =>
    page.getByRole('group', { name: 'Filter by catch status' }).getByRole('button', { name, exact: true }),
  clear: page.getByRole('button', { name: 'Clear filters' }),
  prev: page.getByRole('button', { name: 'Previous page' }),
  next: page.getByRole('button', { name: 'Next page' }),
  pageLabel: page.getByText(/^Page \d+ of \d+$/),
  noMatches: page.getByText('No Pokémon match your filters.'),
  modal: page.locator('dialog#pokemon-modal'),
  card: (name: string) => page.getByRole('main').locator('div.relative', { has: page.getByRole('img', { name, exact: true }) }),
})

test('signed-out users are asked to sign in @mobile', async ({ app, page }) => {
  await app.goto()
  await app.openView('Collection')

  await expect(page.getByText('Sign in to see your collection')).toBeVisible()
  await expect(page.getByLabel('Search')).toHaveCount(0)
})

test.describe('signed in', () => {
  test.use({ signedIn: true })

  test('a new trainer sees all species as uncaught', async ({ app, page }) => {
    const c = collection(page)
    await app.goto()
    await app.openView('Collection')

    await expect(c.found).toHaveText(`${TOTAL} Pokémon found`)
    await expect(c.pageLabel).toHaveText(`Page 1 of ${pages(TOTAL)}`)
    await expect(page.getByText('Bulbasaur', { exact: true })).toBeVisible()
    await expect(page.getByRole('img', { name: 'Bulbasaur' })).toHaveCount(0) // silhouette has no accessible name

    await c.status('Caught').click()
    await expect(c.found).toHaveText('0 Pokémon found')
    await expect(c.noMatches).toBeVisible()
  })

  test('shows the error state when the collection fails to load', async ({ app, page }) => {
    await page.route('**/api/pokemon-catches', (route) => route.fulfill({ status: 500, json: { error: 'boom' } }))
    await app.goto()
    await app.openView('Collection')

    await expect(page.getByText("Couldn't load your collection — try again")).toBeVisible()
  })

  test.describe('with caught Pokémon', () => {
    test.beforeEach(async ({ account, app }) => {
      await control.seedPhases(account.email, [
        { phase: 'FOCUS', endedAt: '2026-01-01T10:00:00Z', speciesId: 25 },
        { phase: 'SHORT_BREAK', endedAt: '2026-01-01T10:05:00Z', speciesId: 25 },
        { phase: 'FOCUS', endedAt: '2026-01-01T10:30:00Z', speciesId: 4 },
        { phase: 'LONG_BREAK', endedAt: '2026-01-01T10:45:00Z', speciesId: 151 },
        // Stopped phases never carry a catch.
        { phase: 'FOCUS', outcome: 'STOPPED', elapsedSeconds: 60, endedAt: '2026-01-01T11:00:00Z' },
      ])
      await app.goto()
      await app.openView('Collection')
    })

    test('the catch status filter splits caught and uncaught species @mobile', async ({ page }) => {
      const c = collection(page)
      await expect(c.status('All')).toHaveAttribute('aria-pressed', 'true')

      await c.status('Caught').click()
      await expect(c.status('Caught')).toHaveAttribute('aria-pressed', 'true')
      await expect(c.found).toHaveText('3 Pokémon found')
      for (const name of ['Charmander', 'Pikachu', 'Mew']) {
        await expect(page.getByRole('img', { name, exact: true })).toBeVisible()
      }

      await c.status('Uncaught').click()
      await expect(c.found).toHaveText(`${TOTAL - 3} Pokémon found`)
      await expect(page.getByRole('img', { name: 'Pikachu' })).toHaveCount(0)
    })

    test('duplicates show a count badge on the card', async ({ page }) => {
      const c = collection(page)
      await c.status('Caught').click()

      await expect(c.card('Pikachu')).toContainText('2')
      await expect(c.card('Charmander')).not.toContainText(/\b1\b/)
    })

    test('clicking a caught Pokémon opens its details, closable by button and Escape', async ({ page }) => {
      const c = collection(page)
      await c.status('Caught').click()

      await c.card('Pikachu').click()
      await expect(c.modal).toBeVisible()
      await expect(c.modal.getByRole('img', { name: 'Pikachu' })).toBeVisible()
      await expect(c.modal.getByRole('list', { name: 'Types' })).toHaveText(/electric/i)
      await expect(c.modal).toContainText(/common/i)
      await expect(c.modal).toContainText('x2')
      await c.modal.getByRole('button', { name: 'Close' }).click()
      await expect(c.modal).toHaveCount(0)

      await c.card('Charmander').click()
      await expect(c.modal.getByRole('list', { name: 'Types' })).toHaveText(/fire/i)
      await expect(c.modal).toContainText('x1')
      await page.keyboard.press('Escape')
      await expect(c.modal).toHaveCount(0)
    })

    test('a dual-type Pokémon lists both types', async ({ account, page }) => {
      const c = collection(page)
      await control.seedPhases(account.email, [{ phase: 'FOCUS', endedAt: '2026-01-02T10:00:00Z', speciesId: 1 }])
      await page.reload()
      await page.getByRole('navigation').getByRole('button', { name: 'Collection' }).click()

      await c.card('Bulbasaur').click()
      const types = c.modal.getByRole('list', { name: 'Types' }).getByRole('listitem')
      await expect(types).toHaveText([/grass/i, /poison/i])
    })

    test('uncaught Pokémon cannot be opened', async ({ page }) => {
      await page.getByText('Bulbasaur', { exact: true }).click()
      await expect(collection(page).modal).toHaveCount(0)
    })

    test('pagination walks all pages and disables at the ends', async ({ page }) => {
      const c = collection(page)
      const last = pages(TOTAL)

      await expect(c.prev).toBeDisabled()
      await c.next.click()
      await expect(c.pageLabel).toHaveText(`Page 2 of ${last}`)
      await expect(page.getByText('#011')).toBeVisible()
      await c.prev.click()
      await expect(c.pageLabel).toHaveText(`Page 1 of ${last}`)

      for (let i = 1; i < last; i++) await c.next.click()
      await expect(c.pageLabel).toHaveText(`Page ${last} of ${last}`)
      await expect(c.next).toBeDisabled()
      await expect(page.getByRole('img', { name: 'Mew', exact: true })).toBeVisible()
    })

    const pikaCount = countWhere((s) => s.name.includes('pika'))
    const searches: [string, string, number][] = [
      ['a name fragment', 'pika', pikaCount],
      ['a dex number', '25', 1],
      ['a #-prefixed dex number', '#25', 1],
      ['upper case with spaces', '  PIKA  ', pikaCount],
      ['a type name', 'fire', countWhere((s) => s.types.includes('fire') || s.name.includes('fire'))],
    ]

    for (const [label, query, expected] of searches) {
      test(`search by ${label}`, async ({ page }) => {
        const c = collection(page)
        await c.search.fill(query)
        await expect(c.found).toHaveText(`${expected} Pokémon found`)
      })
    }

    test('search by dex number matches exactly, not as a substring', async ({ page }) => {
      const c = collection(page)
      await c.search.fill('15')
      await expect(c.found).toHaveText('1 Pokémon found')
      await expect(page.getByText('#015')).toBeVisible()
      await expect(page.getByText('#150')).toHaveCount(0)
    })

    test('type and rarity filters narrow results and combine with the status filter', async ({ page }) => {
      const c = collection(page)

      await c.type.selectOption('electric')
      await expect(c.found).toHaveText(`${countWhere((s) => s.types.includes('electric'))} Pokémon found`)
      await c.status('Caught').click()
      await expect(c.found).toHaveText('1 Pokémon found')
      await expect(page.getByRole('img', { name: 'Pikachu' })).toBeVisible()

      await c.type.selectOption('all')
      await c.rarity.selectOption('rare')
      await expect(c.found).toHaveText('1 Pokémon found')
      await expect(page.getByRole('img', { name: 'Mew', exact: true })).toBeVisible()

      await c.status('All').click()
      await expect(c.found).toHaveText(`${countWhere((s) => s.rarity === 'rare')} Pokémon found`)
    })

    test('changing a filter jumps back to page 1', async ({ page }) => {
      const c = collection(page)
      await c.next.click()
      await c.next.click()
      await expect(c.pageLabel).toHaveText(/^Page 3 of/)

      await c.rarity.selectOption('common')
      await expect(c.pageLabel).toHaveText(`Page 1 of ${pages(countWhere((s) => s.rarity === 'common'))}`)
    })

    test('Clear filters appears only with active filters and resets all of them', async ({ page }) => {
      const c = collection(page)
      await expect(c.clear).toHaveCount(0)

      await c.search.fill('a')
      await c.status('Uncaught').click()
      await c.type.selectOption('water')
      await c.rarity.selectOption('uncommon')
      await c.clear.click()

      await expect(c.search).toHaveValue('')
      await expect(c.status('All')).toHaveAttribute('aria-pressed', 'true')
      await expect(c.type).toHaveValue('all')
      await expect(c.rarity).toHaveValue('all')
      await expect(c.found).toHaveText(`${TOTAL} Pokémon found`)
      await expect(c.clear).toHaveCount(0)
    })

    test('a search with no matches shows an empty state with a single page', async ({ page }) => {
      const c = collection(page)
      await c.search.fill('missingno')

      await expect(c.found).toHaveText('0 Pokémon found')
      await expect(c.noMatches).toBeVisible()
      await expect(c.pageLabel).toHaveText('Page 1 of 1')
      await expect(c.prev).toBeDisabled()
      await expect(c.next).toBeDisabled()
    })

    test('a caught Pokémon can be opened with the keyboard', async ({ page }) => {
      test.fail(true, 'BUG (a11y): caught cards are <div onClick> with no role/tabindex, so they are unreachable by keyboard')

      const c = collection(page)
      await c.status('Caught').click()
      await c.card('Pikachu').focus({ timeout: 1_000 })
      await page.keyboard.press('Enter')
      await expect(c.modal).toBeVisible({ timeout: 1_000 })
    })

    test('search input is capped at 50 characters', async ({ page }) => {
      const c = collection(page)
      await c.search.pressSequentially('x'.repeat(60))
      await expect(c.search).toHaveValue('x'.repeat(50))
    })
  })
})
