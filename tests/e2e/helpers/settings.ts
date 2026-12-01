import { expect, type Page } from 'playwright/test'

export async function hasWorkspaces(page: Page) {
  const tabs = page.getByRole('navigation', { name: 'Settings', exact: true })
  await expect(tabs).toBeVisible()
  return (await tabs.getByRole('link', { name: 'Workspaces', exact: true }).count()) > 0
}

export async function openWorkspaceSettings(page: Page, workspace: 'Personal' | 'Team') {
  await page.getByRole('navigation', { name: 'Settings', exact: true })
    .getByRole('link', { name: 'Workspaces', exact: true }).click()
  await page.getByRole('region', { name: 'Workspaces', exact: true })
    .getByRole('link', { name: new RegExp(`^${workspace} `) }).click()
  await expect(page.getByRole('heading', { name: workspace, exact: true })).toBeVisible()
  const sync = page.locator('#settings-sync')
  const switchButton = page.getByRole('button', { name: `Switch to ${workspace}`, exact: true })
  await expect(sync.or(switchButton)).toBeVisible()
  if (await switchButton.isVisible()) await switchButton.click()
  await expect(sync).toBeVisible()
}

export async function openAssistantSettings(page: Page) {
  await page.getByRole('link', { name: 'Assistant', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Chat in Rivolo', exact: true })).toBeVisible()
}

export async function openAppearanceSettings(page: Page) {
  await page.getByRole('link', { name: 'Appearance', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Appearance', exact: true })).toBeVisible()
}

export async function openSyncProvider(page: Page, name: string) {
  const provider = page.locator('#settings-sync').getByRole('button', { name: new RegExp(`^${name} `) })
  if (!(await provider.isVisible())) await page.getByText('Other cloud providers', { exact: true }).click()
  if (await provider.getAttribute('aria-expanded') === 'false') await provider.click()
}
