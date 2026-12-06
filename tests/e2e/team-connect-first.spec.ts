import { expect, test } from 'playwright/test'
import { hasWorkspaces } from './helpers/settings'
import { waitForPersistedContent } from './helpers/persisted'

// Team settings open in place from Personal: Team's sync and data are
// editable while the Timeline keeps Personal. Team notes still require a
// connected shared notebook.
test('an unconnected Team notebook connects before anyone writes in it', async ({ page, isMobile }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Start Today' }).click()
  const personalNote = page.locator('.cm-content[contenteditable="true"]').first()
  await personalNote.fill('Personal note stays open while browsing settings')
  await waitForPersistedContent(page, ({ days }) =>
    days.some((day) => day.content_md === 'Personal note stays open while browsing settings'),
  )
  await page.goto('/settings')
  test.skip(!(await hasWorkspaces(page)), 'Single-notebook build')

  const workspaceRows = page.getByRole('region', { name: 'Workspaces', exact: true })
  await workspaceRows.getByRole('link', { name: /^Team / }).click()
  await expect(page).toHaveURL(/\/settings\?workspace=team$/)
  await expect(page.getByRole('heading', { name: 'Team', exact: true })).toBeVisible()
  await expect(workspaceRows.getByRole('link', { name: /^Team / })).toHaveAttribute('aria-current', 'true')
  await expect(workspaceRows.getByRole('link', { name: /^Personal / })).not.toHaveAttribute('aria-current', 'true')
  await expect(page.getByRole('button', { name: /^Switch to/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Connect Team OneDrive' })).toBeVisible()
  const panels = page.getByRole('region', { name: 'Team', exact: true })
  await expect(panels.locator(':scope > div').last().getByRole('heading', { name: 'Data', exact: true })).toBeVisible()
  await page.locator('input[type="file"]').setInputFiles({
    name: 'team.md', mimeType: 'text/markdown', buffer: Buffer.from('<!-- day:2026-11-29 -->\nImported team note\n'),
  })
  await expect(page.getByText('Connect the Team notebook before importing notes into it.')).toBeVisible()
  await page.getByRole('link', { name: 'Back', exact: true }).click()
  await expect(personalNote).toContainText('Personal note stays open while browsing settings')
  await expect(page.getByRole('button', { name: /^Change workspace/ })).toHaveAccessibleName('Change workspace · Personal')

  // The Timeline's chooser is the switch; an empty Team asks to connect.
  await page.getByRole('button', { name: /^Change workspace/ }).click()
  await page.getByRole('menuitemradio', { name: /^Team/ }).click()
  await expect(page.getByRole('link', { name: 'Connect the Team notebook' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Start Today/ })).toHaveCount(0)
  if (isMobile) {
    await expect(page.getByRole('banner').getByRole('button', { name: /^Change workspace/ })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Open Personal' })).toBeVisible()
  }

  await page.getByRole('link', { name: 'Connect the Team notebook' }).click()
  await expect(page).toHaveURL(/\/settings#settings-sync$/)
  await page.locator('input[type="file"]').setInputFiles({
    name: 'team.md', mimeType: 'text/markdown', buffer: Buffer.from('<!-- day:2026-11-29 -->\nImported team note\n'),
  })
  await expect(page.getByText('Connect the Team notebook before importing notes into it.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Connect Team OneDrive' })).toBeDisabled()
  await page.getByLabel('OneDrive folder link or path').fill('/Team notebook')
  await expect(page.getByRole('button', { name: 'Connect Team OneDrive' })).toBeEnabled()
  await expect(page.getByRole('button', { name: /^Dropbox / })).toBeHidden()
  await expect(page.getByRole('button', { name: /^Google Drive / })).toBeHidden()
  await page.getByText('Other cloud providers', { exact: true }).click()
  await expect(page.getByRole('button', { name: /^Dropbox / })).toBeVisible()
  await expect(page.getByRole('button', { name: /^Google Drive / })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Connect Team OneDrive' })).toBeEnabled()
  if (isMobile) {
    await page.getByRole('link', { name: 'Back', exact: true }).tap()
    await page.getByRole('button', { name: 'Open Personal' }).tap()
    await expect(page.getByRole('button', { name: 'Change workspace · Personal' })).toBeVisible()
    await expect(personalNote).toContainText('Personal note stays open while browsing settings')
  }
})
