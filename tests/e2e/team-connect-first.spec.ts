import { expect, test } from 'playwright/test'
import { hasWorkspaces } from './helpers/settings'
import { waitForPersistedContent } from './helpers/persisted'

// Opening Team settings from Personal is read-only until the explicit switch.
// Team notes still require a connected shared notebook.
test('an unconnected Team notebook connects before anyone writes in it', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Start Today' }).click()
  const personalNote = page.locator('.cm-content[contenteditable="true"]').first()
  await personalNote.fill('Personal note stays open while browsing settings')
  await waitForPersistedContent(page, ({ days }) =>
    days.some((day) => day.content_md === 'Personal note stays open while browsing settings'),
  )
  await page.goto('/settings')
  test.skip(!(await hasWorkspaces(page)), 'Single-notebook build')

  const openTeam = () => page.getByRole('region', { name: 'Workspaces', exact: true })
    .getByRole('link', { name: /^Team / }).click()
  await openTeam()
  await expect(page.getByRole('heading', { name: 'Team', exact: true })).toBeVisible()
  const workspaceRows = page.getByRole('region', { name: 'Workspaces', exact: true })
  await expect(workspaceRows.getByRole('link', { name: /^Personal / })).toBeVisible()
  await expect(workspaceRows.getByRole('link', { name: /^Team / })).toHaveAttribute('aria-current', 'true')
  await expect(workspaceRows.getByRole('link', { name: 'Workspaces', exact: true })).toHaveCount(0)
  await expect(page.locator('#settings-sync')).toHaveCount(0)
  await expect(page.locator('#settings-data')).toHaveCount(0)
  await page.getByRole('link', { name: 'Back', exact: true }).click()
  await expect(personalNote).toContainText('Personal note stays open while browsing settings')

  await page.goto('/settings')
  await openTeam()
  await page.getByRole('button', { name: 'Switch to Team', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Team', exact: true })).toBeFocused()
  await expect(page.getByRole('button', { name: 'Connect Team OneDrive' })).toBeVisible()
  const panels = page.getByRole('region', { name: 'Team', exact: true })
  await expect(panels.locator(':scope > div').last().getByRole('heading', { name: 'Data', exact: true })).toBeVisible()

  await page.getByRole('link', { name: 'Back', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Connect the Team notebook' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Start Today/ })).toHaveCount(0)

  await page.getByRole('link', { name: 'Connect the Team notebook' }).click()
  await expect(page).toHaveURL(/\/settings#settings-sync$/)
  await page.locator('input[type="file"]').setInputFiles({
    name: 'team.md', mimeType: 'text/markdown', buffer: Buffer.from('<!-- day:2026-11-29 -->\nImported team note\n'),
  })
  await expect(page.getByText('Connect the Team notebook before importing notes into it.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Connect Team OneDrive' })).toBeDisabled()
  await page.getByLabel('OneDrive folder link or path').fill('/Team notebook')
  await page.getByRole('button', { name: 'Use this folder' }).click()
  await expect(page.getByRole('button', { name: 'Connect Team OneDrive' })).toBeEnabled()
  await expect(page.getByRole('button', { name: /^Dropbox / })).toBeHidden()
  await expect(page.getByRole('button', { name: /^Google Drive / })).toBeHidden()
  await page.getByText('Other cloud providers', { exact: true }).click()
  await expect(page.getByRole('button', { name: /^Dropbox / })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Google Drive / })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Connect Team OneDrive' })).toBeEnabled()
})
