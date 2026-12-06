import { expect, test, type Page } from 'playwright/test'
import { hasWorkspaces, openAssistantSettings, openSyncProvider, openWorkspaceSettings } from './helpers/settings'
import { writeNotebookAttribution } from '../../src/lib/oneDriveBlame'
import { waitForPersistedContent } from './helpers/persisted'

test.use({ serviceWorkers: 'block' })

// Switching between two connected OneDrive workspaces. Only Microsoft's
// sign-in, Graph and the relay socket are simulated; the app, its stores,
// the exchange and the cookies are real.
const folders = {
  '/v1.0/me/drive/root:/Rivolo': { id: 'personal-folder', name: 'Rivolo' },
  '/v1.0/me/drive/root:/Team': { id: 'team-folder', name: 'Team' },
} as const

// Each workspace's relay socket, the days edited remotely, and a download
// held open to switch while it is in flight.
type Remote = {
  sockets: Map<string, { send: (message: string) => void }>
  edits: Map<string, string>
  downloadGate?: { started: () => void; response: Promise<void> }
}

const routeOneDrive = async (page: Page, graphCalls: string[], remote: Remote) => {
  // The relay's ticket comes from Pages, which checks the folder with Graph on
  // the server side; the socket itself is simulated below.
  await page.route('**/api/onedrive/daily-events', (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    const { folder } = route.request().postDataJSON() as { folder: string }
    return route.fulfill({ json: { ticket: `ticket-${folder.split('/').pop()}` } })
  })
  await page.routeWebSocket('wss://**/api/onedrive/daily-events?**', (socket) => {
    remote.sockets.set(new URL(socket.url()).searchParams.get('ticket')!.replace('ticket-', ''), socket)
    socket.send(JSON.stringify({ type: 'ready' }))
    socket.onMessage((message) => { if (message === 'ping') socket.send('pong') })
  })
  await page.context().route('https://login.microsoftonline.com/common/oauth2/v2.0/authorize?**', (route) => {
    // The full-page sign-in replaces the document and its relay sockets.
    remote.sockets.clear()
    const url = new URL(route.request().url())
    const callback = new URL(url.searchParams.get('redirect_uri')!)
    callback.searchParams.set('state', url.searchParams.get('state')!)
    callback.searchParams.set('code', 'fixture-onedrive-code')
    return route.fulfill({ contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(callback.href)})</script>` })
  })
  // A small daily notebook still exercises Graph's year/month folder layout.
  const item = (id: string, name: string, parent: string, extra: object = {}) =>
    ({ id, name, eTag: `${id}-${remote.edits.has(id) ? 'v2' : 'v1'}`, parentReference: { driveId: 'fixture-drive', id: parent }, ...extra })
  const dayItem = (folder: string, day: string) => item(`${folder}-${day}`, `${day}.md`, `${folder}-${day.slice(0, 7)}`,
    { file: {}, '@microsoft.graph.downloadUrl': `https://fixture-download.test/${folder}/${day}` })
  const listing = (id: string) => {
    for (const { id: folder } of Object.values(folders)) {
      if (id === folder) return [item(`${folder}-2026`, '2026', folder, { folder: {} })]
      if (id === folder + '-2026') return [item(folder + '-2026-11', '11', id, { folder: {} })]
      if (id === folder + '-2026-11') return ['2026-11-17', '2026-11-24'].map(day => dayItem(folder, day))
    }
    return null
  }
  await page.context().route('https://fixture-download.test/**', async (route) => {
    const [, folder, day] = new URL(route.request().url()).pathname.split('/')
    if (remote.edits.has(folder + '-' + day) && remote.downloadGate) {
      remote.downloadGate.started()
      await remote.downloadGate.response
    }
    const text = remote.edits.get(`${folder}-${day}`) ?? `${folder === 'team-folder' ? 'Team' : 'Personal'} note on ${day}`
    const markdown = `<!-- day:${day} -->\n${day}\n---\n\n${text}\n`
    const body = day === '2026-11-24' && !remote.edits.has(`${folder}-${day}`)
      ? await writeNotebookAttribution(markdown, new Map([[day, [{
        author: folder === 'team-folder' ? 'Casey Teammate' : 'Alex Personal', date: '2026-11-25',
      }]]]))
      : markdown
    return route.fulfill({ headers: { 'Access-Control-Allow-Origin': '*' }, body })
  })
  await page.context().route('https://graph.microsoft.com/**', async (route) => {
    const path = decodeURIComponent(new URL(route.request().url()).pathname)
    graphCalls.push(path)
    if (path === '/v1.0/me') return route.fulfill({ json: { id: 'browser-onedrive-account', displayName: 'Ari Fixture', mail: 'ari@example.test' } })
    const named = folders[path as keyof typeof folders]
    if (named) return route.fulfill({ json: { ...named, eTag: 'e', folder: {}, parentReference: { driveId: 'fixture-drive', id: 'root' } } })
    for (const { id, name } of Object.values(folders)) {
      if (path === `/v1.0/drives/fixture-drive/items/${id}`) return route.fulfill({ json: { id, name, eTag: 'e', folder: {}, parentReference: { driveId: 'fixture-drive', id: 'root' } } })
    }
    const listed = path.match(/^\/v1\.0\/drives\/fixture-drive\/items\/([^/]+)\/children$/)
    const children = listed ? listing(listed[1]) : null
    if (children) return route.fulfill({ json: { value: children } })
    const byPath = path.match(/^\/v1\.0\/drives\/fixture-drive\/items\/([^/:]+):\/\d{4}\/\d{2}\/(\d{4}-\d{2}-\d{2})\.md$/)
    if (byPath) return route.fulfill({ json: dayItem(byPath[1], byPath[2]) })
    if (path === '/v1.0/drives/fixture-drive/items/root') return route.fulfill({ json: { id: 'root', name: 'root', folder: {}, parentReference: { driveId: 'fixture-drive' } } })
    return route.fulfill({ status: 404, json: { error: { code: 'itemNotFound' } } })
  })
}

const connectWorkspaces = async (page: Page, { waitForPersonalSync = false } = {}) => {
  // Personal connects from its Workspaces row; Team from its own row.
  await page.goto('/settings')
  test.skip(!(await hasWorkspaces(page)), 'Single-notebook build')
  await openWorkspaceSettings(page, 'Personal')
  await openSyncProvider(page, 'OneDrive')
  await page.getByRole('button', { name: 'Connect OneDrive', exact: true }).click()
  await expect(page).toHaveURL(/\/settings\?workspace=personal#settings-sync$/)
  if (waitForPersonalSync) {
    // Team sign-in unloads the page. Finish Personal's first sync so its
    // verified folder can reconnect to the relay after the redirect.
    await expect(page.getByRole('region', { name: 'Personal', exact: true })
      .getByText(/^Last sync: (?!Never$).+/)).toBeVisible()
  }
  await openWorkspaceSettings(page, 'Team')
  await page.getByLabel('OneDrive folder link or path').fill('/Team')
  await page.getByRole('button', { name: 'Connect Team OneDrive' }).click()
  await expect(page).toHaveURL(/\/settings\?workspace=team#settings-sync$/)
  await expect(page.getByRole('region', { name: 'Team', exact: true })).toContainText('OneDrive')
  // Keep the new connection's first sync alive while leaving Settings.
  await page.getByRole('link', { name: 'Back', exact: true }).click()
  // Connecting Team from Settings leaves the Timeline on Personal; its own
  // chooser opens Team.
  await expect(page.getByRole('button', { name: 'Change workspace · Personal' })).toBeVisible()
  await page.getByRole('button', { name: /^Change workspace/ }).click()
  await page.getByRole('menuitemradio', { name: /^Team/ }).click()
  await expect(page.getByRole('button', { name: 'Change workspace · Team' })).toBeVisible()
}

test('Team rejects the exact Personal sharing link before Microsoft sign-in', async ({ page }) => {
  const personalLink = 'https://1drv.ms/f/fixture-personal'
  await routeOneDrive(page, [], { sockets: new Map(), edits: new Map() })
  await page.context().route('https://graph.microsoft.com/v1.0/shares/**', (route) =>
    route.fulfill({ json: { id: 'personal-folder', name: 'Rivolo', folder: {},
      parentReference: { driveId: 'fixture-drive', id: 'root' } } }))
  const signIns: string[] = []
  page.on('request', (request) => {
    if (request.url().startsWith('https://login.microsoftonline.com/common/oauth2/v2.0/authorize?')) {
      signIns.push(request.url())
    }
  })

  await page.goto('/settings')
  test.skip(!(await hasWorkspaces(page)), 'Single-notebook build')
  await openWorkspaceSettings(page, 'Personal')
  await openSyncProvider(page, 'OneDrive')
  await page.getByLabel('Shared folder link or OneDrive folder path').fill(personalLink)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.getByRole('button', { name: 'Connect OneDrive', exact: true }).click()
  await expect(page).toHaveURL(/\/settings\?workspace=personal#settings-sync$/)
  await expect(page.getByText(/^Last sync: (?!Never$).+/)).toBeVisible()

  await openWorkspaceSettings(page, 'Team')
  const folder = page.getByLabel('OneDrive folder link or path')
  await folder.fill(personalLink)
  await folder.press('Enter')
  const conflict = page.getByRole('alert').filter({ hasText: 'Personal already syncs with this OneDrive folder' })
  await expect(conflict).toBeVisible()
  await expect(folder).toHaveValue(personalLink)
  await page.getByRole('button', { name: 'Connect Team OneDrive' }).click()
  await expect(conflict).toBeVisible()
  await expect(page).toHaveURL(/\/settings\?workspace=team$/)
  expect(signIns).toHaveLength(1)
})

test('switching workspaces while a Team download is in progress', async ({ page, isMobile }, testInfo) => {
  const graphCalls: string[] = []
  const remote: Remote = { sockets: new Map(), edits: new Map() }
  await routeOneDrive(page, graphCalls, remote)
  await connectWorkspaces(page, { waitForPersonalSync: true })
  const chooser = page.getByRole('button', { name: /^Change workspace/ })
  const teamNote = page.getByText('Team note on 2026-11-24', { exact: true })
  const switchTo = async (target: 'Personal' | 'Team') => {
    await chooser.click()
    const started = performance.now()
    await page.getByRole('menuitemradio', { name: new RegExp('^' + target) }).click()
    await expect(chooser).toHaveAccessibleName('Change workspace · ' + target)
    return started
  }

  await expect(teamNote).toBeVisible()
  await expect.poll(() => [...remote.sockets.keys()].sort()).toEqual(['personal-folder', 'team-folder'])
  const started = await switchTo('Personal')
  await expect(page.getByText('Personal note on 2026-11-24', { exact: true })).toBeVisible()
  const personalMs = Math.round(performance.now() - started)
  if (!isMobile) await expect(page.getByRole('button', { name: 'Authors', exact: true })).toHaveCount(0)

  let teamDownloadStarted = false
  const teamResponse = Promise.withResolvers<void>()
  remote.downloadGate = {
    started: () => { teamDownloadStarted = true },
    response: teamResponse.promise,
  }
  remote.edits.set('team-folder-2026-11-24', 'Team note edited by a teammate')
  remote.sockets.get('team-folder')!.send(JSON.stringify({
    type: 'day-changed', item: '/drives/fixture-drive/items/team-folder-2026-11-24',
    dayId: '2026-11-24', revision: 'v2', sender: 'teammate',
  }))
  const updated = page.getByText('Team note edited by a teammate', { exact: true })
  let teamMs: number
  try {
    await expect.poll(() => teamDownloadStarted).toBe(true)
    graphCalls.length = 0
    const back = await switchTo('Team')
    await expect(teamNote).toBeVisible()
    teamMs = Math.round(performance.now() - back)
    await expect(updated).toHaveCount(0)
    expect(graphCalls, 'switching during the download must not start a new Graph pass').toEqual([])
  } finally {
    teamResponse.resolve()
  }
  await expect(updated).toBeVisible()
  await expect(teamNote).toHaveCount(0)
  if (!isMobile) await expect(page.getByRole('button', { name: 'Authors', exact: true })).toBeVisible()
  await testInfo.attach('workspace switch durations', {
    body: JSON.stringify({ personalMs, teamMs }), contentType: 'application/json',
  })
})

test('Team header stays in place between the Timeline and Settings', async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 720 })
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
  await routeOneDrive(page, [], { sockets: new Map(), edits: new Map() })
  await connectWorkspaces(page)
  await expect(page.getByText('Team note on 2026-11-24', { exact: true })).toBeVisible()

  const header = page.getByRole('banner')
  const wordmark = header.getByRole('img', { name: 'Rivolo', exact: true })
  const badge = header.locator('.workspace-badge')
  const timelineWordmark = await wordmark.boundingBox()
  const timelineBadge = await badge.boundingBox()
  expect(timelineWordmark).not.toBeNull()
  expect(timelineBadge).not.toBeNull()

  const chooser = header.getByRole('button', { name: 'Change workspace · Team' })
  const chooserFill = await chooser.evaluate((button) => getComputedStyle(button).backgroundColor)
  const chooserBorder = await chooser.evaluate((button) => getComputedStyle(button).borderTopColor)
  if (isMobile) {
    const help = header.getByRole('button', { name: 'Help and shortcuts' })
    const helpButton = (await help.boundingBox())!
    const trigger = (await chooser.boundingBox())!
    const viewport = page.viewportSize()!
    expect(timelineWordmark!.x + timelineWordmark!.width / 2).toBeCloseTo(viewport.width / 2, 0)
    expect(trigger.x).toBeGreaterThan(timelineWordmark!.x + timelineWordmark!.width)
    expect(trigger.width).toBe(helpButton.width)
    expect(trigger.height).toBe(helpButton.height)
    expect(trigger.y).toBeCloseTo(helpButton.y, 0)
    expect(viewport.width - trigger.x - trigger.width).toBeCloseTo(helpButton.x, 0)
    for (const property of ['border-radius', 'border-top-width', 'box-shadow']) {
      await expect(chooser).toHaveCSS(property, await help.evaluate((button, name) => getComputedStyle(button).getPropertyValue(name), property))
    }
    await expect(chooser).not.toHaveCSS('background-color', await help.evaluate((button) => getComputedStyle(button).backgroundColor))
    await chooser.tap()
    const dialog = page.getByRole('dialog', { name: 'Switch workspace' })
    await expect(dialog.getByRole('menuitemradio', { name: /^Team/ })).toBeChecked()
    const menu = (await dialog.boundingBox())!
    expect(menu.x + menu.width).toBeCloseTo(trigger.x + trigger.width, 0)
    expect(menu.y - (trigger.y + trigger.height)).toBeGreaterThan(0)
    expect(menu.y - (trigger.y + trigger.height)).toBeLessThan(12)
    expect(menu.width).toBeLessThan(viewport.width * 0.8)
    await page.touchscreen.tap(12, Math.round(menu.y + menu.height + 16))
    await expect(dialog).toHaveCount(0)
    await expect(chooser).toBeFocused()
  } else {
    await chooser.press('ArrowDown')
    const menu = page.getByRole('menu', { name: 'Switch workspace' })
    await expect(menu.getByRole('menuitemradio', { name: /^Team/ })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    await expect(chooser).toBeFocused()
  }

  const settings = page.getByRole('link', { name: 'Settings', exact: true })
  if (isMobile) {
    await page.getByRole('button', { name: /^Menu(?:,|$)/ }).tap()
    await settings.tap()
  } else {
    await settings.click()
  }
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
  expect(await wordmark.boundingBox()).toEqual(timelineWordmark)
  expect(await badge.boundingBox()).toEqual(timelineBadge)
  if (isMobile) {
    const indicator = header.getByRole('img', { name: 'Team', exact: true })
    await expect(indicator).toHaveCSS('background-color', chooserFill)
    await expect(indicator).toHaveCSS('border-top-color', chooserBorder)
  }
  await expect(header.getByRole('img', { name: 'Team', exact: true })).toBeVisible()
  await expect(header.getByRole('button', { name: /^Change workspace/ })).toHaveCount(0)

  await header.getByRole('link', { name: 'Back', exact: true }).press('Enter')
  await expect(header.getByRole('button', { name: 'Change workspace · Team' })).toBeVisible()
  expect(await wordmark.boundingBox()).toEqual(timelineWordmark)

  if (isMobile) {
    await page.setViewportSize({ width: 660, height: 550 })
    // Measure both headers at the top. Returning from Settings restores the
    // timeline's scroll position, and resizing can keep that position.
    const wideTimelineWordmark = await wordmark.evaluate((logo) => {
      window.scrollTo({ top: 0, behavior: 'instant' })
      const { x, y, width, height } = logo.getBoundingClientRect()
      return { x, y, width, height }
    })
    await page.goto('/settings')
    await expect(header.getByRole('img', { name: 'Team', exact: true })).toBeVisible()
    expect(await wordmark.boundingBox()).toEqual(wideTimelineWordmark)
    const back = (await header.getByRole('link', { name: 'Back', exact: true }).boundingBox())!
    const indicator = (await header.getByRole('img', { name: 'Team', exact: true }).boundingBox())!
    expect(back.height).toBe(indicator.height)
    expect(back.y).toBeCloseTo(indicator.y, 0)
  }
})

test('All shows Team authors on demand and refreshes background changes', async ({ page, isMobile }) => {
  if (!isMobile) await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }))
  const remote: Remote = { sockets: new Map(), edits: new Map() }
  await routeOneDrive(page, [], remote)
  await connectWorkspaces(page)

  const chooser = page.getByRole('button', { name: /^Change workspace/ })
  const switchTo = async (name: string) => {
    if (!isMobile && name === 'Personal') {
      await page.keyboard.press('Meta+Shift+s')
      await expect(page.getByRole('menu', { name: 'Switch workspace' })).toHaveCount(0)
    } else {
      await chooser.click()
      await page.getByRole('menuitemradio', { name: new RegExp(`^${name}`) }).click()
    }
    await expect(chooser).toHaveAccessibleName(`Change workspace · ${name}`)
  }
  await expect(page.getByText('Team note on 2026-11-24', { exact: true })).toBeVisible()
  await switchTo('Personal')
  await expect(page.getByText('Personal note on 2026-11-24', { exact: true })).toBeVisible()
  const logo = page.getByRole('banner').getByRole('link', { name: 'Home', exact: true })
  const personalHeader = await logo.boundingBox()
  if (isMobile) {
    // The browser can leave the timeline a few pixels down after returning from the editor.
    await page.evaluate(() => window.scrollTo({ top: 16, behavior: 'instant' }))
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeCloseTo(16, 0)
    expect((await logo.boundingBox())!.y).toBeCloseTo(personalHeader!.y, 0)
  }
  await switchTo('All')

  const all = page.getByRole('region', { name: 'All workspaces, read-only timeline' })
  await expect(all.getByText('Personal note on 2026-11-24')).toBeVisible()
  await expect(all.getByText('Team note on 2026-11-24')).toBeVisible()
  const teamAuthor = all.getByRole('button', { name: /^Casey Teammate/ }).first()
  const authors = page.getByRole('button', { name: /^Authors/ })
  const openMobileMenu = () => page.getByRole('button', { name: 'Menu', exact: true }).tap()
  const closeMobileMenu = () => page.locator('.mobile-menu-scrim').tap({ position: { x: 20, y: 100 } })
  if (isMobile) {
    expect((await logo.boundingBox())!.y).toBeCloseTo(personalHeader!.y, 0)
    const menuButton = (await page.getByRole('button', { name: 'Menu', exact: true }).boundingBox())!
    const helpButton = (await page.getByRole('button', { name: 'Help and shortcuts' }).boundingBox())!
    expect(menuButton.x).toBeCloseTo(helpButton.x, 0)
    await expect(teamAuthor).toHaveCount(0)
    await openMobileMenu()
    await authors.tap()
    await closeMobileMenu()
  }
  await expect(teamAuthor).toBeVisible()
  await expect(all.getByRole('button', { name: /^Alex Personal/ })).toHaveCount(0)
  await teamAuthor[isMobile ? 'tap' : 'click']()
  await expect(all.getByRole('dialog', { name: 'Line author details' })).toContainText('Nov 25, 2026')
  await page.getByRole('button', { name: 'Close author details' })[isMobile ? 'tap' : 'click']()
  if (isMobile) {
    await page.setViewportSize({ width: 320, height: 650 })
    await expect(teamAuthor).toBeVisible()
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  }
  if (isMobile) await openMobileMenu()
  await expect(authors).toHaveAttribute('aria-pressed', 'true')
  await authors[isMobile ? 'tap' : 'click']()
  await expect(authors).toHaveAttribute('aria-pressed', 'false')
  if (isMobile) await closeMobileMenu()
  await expect(teamAuthor).toHaveCount(0)

  await expect.poll(() => remote.sockets.has('team-folder')).toBe(true)
  remote.edits.set('team-folder-2026-11-24', 'Team note refreshed while All stayed open')
  remote.sockets.get('team-folder')!.send(JSON.stringify({
    type: 'day-changed', item: '/drives/fixture-drive/items/team-folder-2026-11-24',
    dayId: '2026-11-24', revision: 'v2', sender: 'teammate',
  }))
  await expect(all.getByText('Team note refreshed while All stayed open')).toBeVisible()
  await expect(all.getByText('Team note on 2026-11-24')).toHaveCount(0)
  await expect(all.getByText('Personal note on 2026-11-24')).toBeVisible()
  await expect(chooser).toHaveAccessibleName('Change workspace · All')

  if (isMobile) {
    await page.setViewportSize({ width: 320, height: 430 })
    const menu = (await page.getByRole('button', { name: 'Menu', exact: true }).boundingBox())!
    const source = all.getByRole('button', { name: /^Open Team on / }).last()
    const tapY = menu.y + menu.height / 2
    await source.evaluate((button, y) => {
      const rect = button.getBoundingClientRect()
      window.scrollBy({ top: rect.top + rect.height / 2 - y, behavior: 'instant' })
    }, tapY)
    const sourceBox = (await source.boundingBox())!
    expect(sourceBox.x).toBeGreaterThan(menu.x + menu.width)
    expect(sourceBox.y + sourceBox.height / 2).toBeCloseTo(tapY, -1)
    await page.touchscreen.tap(sourceBox.x + sourceBox.width / 2, sourceBox.y + sourceBox.height / 2)
    await expect(chooser).toHaveAccessibleName('Change workspace · Team')
    await page.setViewportSize({ width: 320, height: 650 })
    await switchTo('All')
  }

  await page.goto('/settings?syncProvider=dropbox#settings-sync')
  const workspaces = page.getByRole('region', { name: 'Workspaces', exact: true })
  // From the read-only All view, Team's own sync and data are editable in
  // place and the Timeline stays on All.
  await workspaces.getByRole('link', { name: /^Team / }).click()
  await expect(page).toHaveURL(/\/settings\?syncProvider=dropbox&workspace=team#settings-sync$/)
  await expect(page.locator('#settings-sync').getByRole('button', { name: /^Dropbox / })).toHaveAttribute('aria-expanded', 'true')
  await expect(workspaces.getByRole('link', { name: /^Team / })).toHaveAttribute('aria-current', 'true')
  await expect(workspaces.getByRole('button', { name: /^Switch to/ })).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Team', exact: true }).locator('#settings-sync')).toContainText('OneDrive')
  await expect(page.getByRole('region', { name: 'Team', exact: true }).getByRole('heading', { name: 'Data', exact: true })).toBeVisible()
  await page.goto('/settings#settings-data')
  await workspaces.getByRole('link', { name: /^Team / }).click()
  await expect(page).toHaveURL(/\/settings\?workspace=team#settings-data$/)
  await expect(page.locator('#settings-data').getByRole('heading', { name: 'Data', exact: true })).toBeVisible()
  await page.goto('/')
  await expect(all).toBeVisible()
  await switchTo('Team')
})

test('AIT OpenAI keeps managed settings visible and asks before sending Personal context', async ({ page, isMobile }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.goto('/settings')
  test.skip(!(await hasWorkspaces(page)), 'Single-notebook build')
  const assistantSettings = page.locator('#settings-ai')
  expect((await page.request.post('/__fixtures/new?ait=1')).ok()).toBe(true)
  await routeOneDrive(page, [], { sockets: new Map(), edits: new Map() })
  await page.goto('/')
  await page.getByRole('button', { name: /Start Today$/ })[isMobile ? 'tap' : 'click']()
  const personalNote = page.locator('.cm-content[contenteditable="true"]').first()
  await personalNote.fill('Synthetic Personal note for the assistant')
  await personalNote.blur()
  await waitForPersistedContent(page, saved => saved.days.some(day => day.content_md.includes('Synthetic Personal note')))
  await page.goto('/settings?tab=assistant')
  const assistant = assistantSettings.getByRole('button', { name: /^AIT OpenAI/ })
  const model = assistantSettings.getByRole('textbox', { name: 'Model ID', exact: true })
  const thinking = assistantSettings.getByRole('combobox', { name: 'Thinking', exact: true })
  const activate = isMobile ? 'tap' : 'click'
  if (isMobile) await page.setViewportSize({ width: 320, height: 650 })
  await expect(assistant).toContainText('Sign-in needed')
  await assistant[activate]()
  await expect(assistantSettings.getByRole('link', { name: 'Connect OneDrive with your AIT work email' })).toBeVisible()
  await expect(model).toHaveCount(0)
  await openWorkspaceSettings(page, 'Personal')
  await openSyncProvider(page, 'OneDrive')
  await page.getByRole('button', { name: 'Connect OneDrive', exact: true }).click()
  await expect(page).toHaveURL(/\/settings\?workspace=personal#settings-sync$/)
  await openAssistantSettings(page)
  await expect(assistant).toContainText('GPT-6.1 Terra · Model default')
  await expect(assistantSettings.getByRole('heading', { name: 'Chat in Rivolo', exact: true })).toBeVisible()
  const layout = await assistant.getByText('GPT-6.1 Terra · Model default', { exact: true }).evaluate((element) => {
    // A sync notice can move the row. Measure all three elements together.
    const row = element.closest('button')
    const label = Array.from(row?.querySelectorAll('span') ?? []).find((span) => span.textContent === 'AIT OpenAI')
    if (!row || !label) throw new Error('AIT OpenAI row label is missing')
    const text = document.createRange()
    text.selectNodeContents(element)
    const summary = text.getBoundingClientRect()
    const title = label.getBoundingClientRect()
    return { summaryTop: summary.top, summaryRight: summary.right, labelTop: title.top, labelBottom: title.bottom, rowRight: row.getBoundingClientRect().right }
  })
  if (isMobile) expect(layout.summaryTop).toBeGreaterThanOrEqual(layout.labelBottom)
  else {
    expect(Math.abs(layout.summaryTop - layout.labelTop)).toBeLessThan(8)
    expect(layout.rowRight - layout.summaryRight).toBeLessThan(52)
  }
  const directProviders = assistantSettings.getByRole('button', { name: /^(Gemini|Claude|OpenAI|OpenAI-compatible) / })
  await expect(directProviders).toHaveCount(0)
  const alternatives = assistantSettings.getByText('Other AI providers', { exact: true })
  await alternatives[activate]()
  await expect(directProviders).toHaveCount(4)
  await alternatives[activate]()
  await expect(directProviders).toHaveCount(0)
  if (isMobile) {
    await assistant.tap()
  } else {
    await assistant.focus()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Tab')
    await expect(model).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(thinking).toBeFocused()
  }
  await expect(model).toHaveValue('')
  await expect(model).toHaveAttribute('placeholder', 'gpt-6.1-terra')
  await expect(thinking).toHaveValue('default')
  await expect(assistantSettings.getByRole('button', { name: 'Use AIT OpenAI', exact: true })).toHaveCount(0)
  if (isMobile) {
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
    const modelBounds = (await model.boundingBox())!
    const thinkingBounds = (await thinking.boundingBox())!
    expect(modelBounds.height).toBeGreaterThanOrEqual(44)
    expect(thinkingBounds.height).toBeGreaterThanOrEqual(44)
    expect(thinkingBounds.y).toBeGreaterThanOrEqual(modelBounds.y + modelBounds.height)
    await thinking.tap()
  }

  await thinking.selectOption('none')
  await expect(assistant).toContainText('GPT-6.1 Terra · Off')
  await model[activate]()
  await model.fill('gpt-6.2-sol')
  await model.press('Enter')
  await expect(assistant).toContainText('GPT-6.2 Sol · Model default')
  await expect(thinking.locator('option[value="none"]')).toHaveCount(0)
  await thinking.selectOption('low')
  await expect(assistant).toContainText('GPT-6.2 Sol · Low')

  await page.reload()
  await expect(assistant).toContainText('GPT-6.2 Sol · Low')
  await assistant[activate]()
  await expect(model).toHaveValue('gpt-6.2-sol')
  await expect(thinking).toHaveValue('low')
  await model.fill('')
  await assistant[activate]()
  await expect(assistant).toContainText('GPT-6.1 Terra · Low')
  await assistant[activate]()
  await expect(model).toHaveValue('')
  await model.fill('  gpt-4.1-mini  ')
  await model.press('Tab')
  await expect(assistant).toContainText('gpt-4.1-mini')
  await expect(thinking).toHaveCount(0)
  await page.reload()
  await assistant[activate]()
  await expect(model).toHaveValue('gpt-4.1-mini')

  await page.goto('/')
  await expect(page.locator('.cm-content').first()).toBeVisible()
  if (!isMobile) await page.getByRole('button', { name: 'Chat', exact: true }).click()
  const composer = page.getByPlaceholder('Ask Rivolo')
  await composer.fill('Summarize my notebook')
  const send = () => page.getByRole('button', { name: 'Send', exact: true })[isMobile ? 'tap' : 'click']()
  const requests: string[] = []
  page.on('request', request => { if (request.url().endsWith('/api/ait-assistant/responses')) requests.push(request.headers().authorization ?? '') })
  page.once('dialog', async (dialog) => {
    expect(dialog.message()).toContain('Personal notes')
    await dialog.dismiss()
  })
  await send()
  await expect(composer).toHaveValue('Summarize my notebook')
  expect(requests).toEqual([])
  page.once('dialog', dialog => dialog.accept())
  await send()
  await expect(page.getByText('AIT fixture answer from gpt-4.1-mini with default thinking.', { exact: true })).toBeVisible()
  expect(requests).toEqual([''])
})
