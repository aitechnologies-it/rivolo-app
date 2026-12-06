import { expect, test } from 'playwright/test'
import { hasWorkspaces, openSyncProvider, openWorkspaceSettings } from './helpers/settings'
import { connectDropbox } from './helpers/dropbox'
import { waitForPersistedContent } from './helpers/persisted'

// Provider HTTP is routed by the test; a service worker would bypass routing.
test.use({ serviceWorkers: 'block' })

// Each workspace keeps its own provider sign-in. Team signs in from Settings
// while the Timeline shows Personal; the round trip returns to Team's
// settings and leaves the Timeline on Personal. Only Dropbox's external HTTP
// is simulated; the callback, code exchange and cookie writes use the actual
// Pages handlers, so the cookie names are the server's own.
test('Team signs in to Dropbox with its own credential and leaves Personal signed out', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Start Today' }).click()
  const personalNote = 'Personal note before Team sign-in'
  await page.locator('.cm-content[contenteditable="true"]').first().fill(personalNote)
  await waitForPersistedContent(page, ({ days }) => days.some((day) => day.content_md === personalNote))
  await page.goto('/settings')
  test.skip(!(await hasWorkspaces(page)), 'Single-notebook build')
  await openWorkspaceSettings(page, 'Team')
  await connectDropbox(page, undefined, '/settings?workspace=team#settings-sync')
  await expect(page).toHaveURL(/\/settings\?workspace=team#settings-sync$/)
  await expect(page.getByRole('heading', { name: 'Team', exact: true })).toBeVisible()
  await expect(page.getByRole('region', { name: 'Workspaces', exact: true })
    .getByRole('link', { name: /^Team / })).toHaveAttribute('aria-current', 'true')
  const names = (await page.context().cookies()).map((cookie) => cookie.name).filter((name) => name.startsWith('rivolo_dropbox_refresh'))
  expect(names).toHaveLength(1)
  expect(names[0]).toMatch(/^rivolo_dropbox_refresh__[0-9a-f-]{36}$/)
  await expect(page.getByRole('button', { name: /^Dropbox / })).toContainText('Connected')

  // Personal has no Dropbox sign-in of its own.
  await openWorkspaceSettings(page, 'Personal')
  await openSyncProvider(page, 'Dropbox')
  await expect(page.getByRole('button', { name: /^Dropbox / })).toContainText('Not connected')
  await page.getByRole('link', { name: 'Back', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Change workspace · Personal' })).toBeVisible()
  await expect(page.getByText(personalNote, { exact: true })).toBeVisible()
})
