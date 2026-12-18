// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOneDrive } from './oneDrive'
import { closeStorage, createStorage, reopenStorage, type Storage } from '../test/helpers/storage'
import { createGraphFixture } from '../test/oneDriveGraphFixture'
import { encodeNotebookDay } from './notebookDays'

// A sharing link resolves to its folder during preparation. The workspace
// check must run on that folder before any day is read or written.
it('checks the workspace after resolving the folder and before transferring notes', async () => {
  const target = { provider: 'onedrive' as const, folder: '/drives/d/items/rivolo', account: 'alice', generation: 1 }
  const pullDailyNotebook = vi.fn()
  const pushDailyNotebook = vi.fn()
  const { pullFromOneDrive, pushToOneDrive } = createOneDrive({
    disconnectOneDriveAuth: vi.fn(),
    getOneDriveState: vi.fn(),
    updateOneDriveState: vi.fn(),
    getNotebookProgress: vi.fn(),
    listDirtyDays: vi.fn(),
    prepareOneDriveNotebook: vi.fn(async () => target),
    pullDailyNotebook,
    pushDailyNotebook,
    flushDailyOneDriveEvents: vi.fn(),
    assertCanSync: async () => { throw new Error('Personal already syncs with this OneDrive folder.') },
  })

  await expect(pullFromOneDrive()).rejects.toThrow('Personal already syncs')
  await expect(pushToOneDrive()).rejects.toThrow('Personal already syncs')
  expect(pullDailyNotebook).not.toHaveBeenCalled()
  expect(pushDailyNotebook).not.toHaveBeenCalled()
})

it('refuses a sharing link inside the other workspace folder before storing or reading it', async () => {
  const { createOneDriveMigration } = await import('./oneDriveMigration')
  const state = {
    connected: true, filePath: 'https://contoso-my.sharepoint.com/:f:/g/personal/alice/child', lastRemoteRev: null, lastPushedHash: null,
    mergeBaseContent: null, lastSyncAt: null, localDirty: false, localRevision: 0, accountId: 'alice', accountEmail: null,
    accountName: null, folderId: null, targetGeneration: 1, migrationStatus: 'pending' as const, migrationMessage: null, migrationSource: null,
  }
  const items: Record<string, object> = {
    '/drives/d/items/rivolo': { id: 'rivolo', name: 'Rivolo', eTag: 'r', folder: {}, parentReference: { driveId: 'd', id: 'root' } },
    '/drives/d/items/root': { id: 'root', name: 'root', eTag: 'x', folder: {}, parentReference: { driveId: 'd' } },
  }
  const updateOneDriveState = vi.fn(async () => state)
  const inventoryDays = vi.fn()
  const assertFolderAvailable = vi.fn(async () => { throw new Error('Personal already syncs with this OneDrive folder.') })
  const { prepareOneDriveNotebook } = createOneDriveMigration({
    graph: {
      resolveTarget: vi.fn(async () => ({ id: 'child', name: 'child', eTag: 'c', folder: {}, parentReference: { driveId: 'd', id: 'rivolo' } })),
      getItem: vi.fn(async (address: string) => items[address] ?? null),
      inventoryDays, downloadItem: vi.fn(), ensureDayParent: vi.fn(), ensureFolder: vi.fn(), graphRequest: vi.fn(),
      uploadDay: vi.fn(), deleteItem: vi.fn(), listChildren: vi.fn(),
    } as never,
    authorizedOneDriveFetch: vi.fn(),
    getOneDriveState: vi.fn(async () => state),
    updateOneDriveState,
    saveOneDriveAncestors: vi.fn(async (_folder: string, { ancestors }: { ancestors: string[] }) => ancestors),
    runOneDriveStateExclusive: vi.fn(),
    getJsonSetting: vi.fn(),
    setJsonSetting: vi.fn(),
    exportMarkdownFromDb: vi.fn(),
    saveRollbackBackup: vi.fn(),
    listAllDays: vi.fn(),
    runAtomicDatabaseMutation: vi.fn(),
    getPendingEditorDayIds: vi.fn(() => new Set<string>()),
    markSyncLocalDirty: vi.fn(),
    persistDailyCheckpoint: vi.fn(),
    assertFolderAvailable,
  } as never)

  await expect(prepareOneDriveNotebook()).rejects.toThrow('Personal already syncs')
  expect(assertFolderAvailable).toHaveBeenCalledWith('/drives/d/items/child', ['/drives/d/items/rivolo', '/drives/d/items/root'])
  expect(updateOneDriveState).not.toHaveBeenCalledWith(expect.objectContaining({ folderId: expect.anything() }))
  expect(inventoryDays).not.toHaveBeenCalled()
})

it('checks a folder saved before its containing folders were recorded, once', async () => {
  const { createOneDriveMigration } = await import('./oneDriveMigration')
  let state = {
    connected: true, filePath: 'https://contoso-my.sharepoint.com/:f:/g/personal/alice/child', lastRemoteRev: null, lastPushedHash: null,
    mergeBaseContent: null, lastSyncAt: null, localDirty: false, localRevision: 0, accountId: 'alice', accountEmail: null,
    accountName: null, folderId: '/drives/d/items/child', targetGeneration: 1, migrationStatus: 'complete' as const,
    migrationMessage: null, migrationSource: null, folderAncestors: undefined as string[] | undefined,
  }
  const items: Record<string, object> = {
    '/drives/d/items/child': { id: 'child', name: 'child', eTag: 'c', folder: {}, parentReference: { driveId: 'd', id: 'rivolo' } },
    '/drives/d/items/rivolo': { id: 'rivolo', name: 'Rivolo', eTag: 'r', folder: {}, parentReference: { driveId: 'd' } },
  }
  const getItem = vi.fn(async (address: string) => items[address] ?? null)
  const updateOneDriveState = vi.fn(async (patch: object) => { state = { ...state, ...patch }; return state })
  let refuse = true
  const assertFolderAvailable = vi.fn(async () => { if (refuse) throw new Error('Personal already syncs with this OneDrive folder.') })
  const { prepareOneDriveNotebook } = createOneDriveMigration({
    graph: { getItem, resolveTarget: vi.fn(), inventoryDays: vi.fn(), downloadItem: vi.fn(), ensureDayParent: vi.fn(), ensureFolder: vi.fn(),
      graphRequest: vi.fn(), uploadDay: vi.fn(), deleteItem: vi.fn(), listChildren: vi.fn() } as never,
    getOneDriveState: vi.fn(async () => state),
    updateOneDriveState,
    saveOneDriveAncestors: vi.fn(async (_folder: string, { ancestors }: { ancestors: string[] }) => ancestors),
    getPendingEditorDayIds: vi.fn(() => new Set<string>()),
    assertFolderAvailable,
  } as never)

  await expect(prepareOneDriveNotebook()).rejects.toThrow('Personal already syncs')
  expect(assertFolderAvailable).toHaveBeenCalledWith('/drives/d/items/child', ['/drives/d/items/rivolo'])
  expect(state.folderAncestors).toBeUndefined()

  refuse = false
  await expect(prepareOneDriveNotebook()).resolves.toMatchObject({ folder: '/drives/d/items/child' })
  expect(state.folderAncestors).toEqual(['/drives/d/items/rivolo'])
  const lookups = getItem.mock.calls.length
  await prepareOneDriveNotebook()
  expect(getItem).toHaveBeenCalledTimes(lookups)
})

it('does not save a folder chain cut short by a passing Graph error', async () => {
  const { createOneDriveMigration } = await import('./oneDriveMigration')
  let state = {
    connected: true, filePath: '/Team', lastRemoteRev: null, lastPushedHash: null, mergeBaseContent: null, lastSyncAt: null,
    localDirty: false, localRevision: 0, accountId: 'alice', accountEmail: null, accountName: null, folderId: '/drives/d/items/team',
    targetGeneration: 1, migrationStatus: 'complete' as const, migrationMessage: null, migrationSource: null,
    folderAncestors: undefined as string[] | undefined,
  }
  let parentFails: number | null = 503
  const getItem = vi.fn(async (address: string) => {
    if (address === '/drives/d/items/team') return { id: 'team', name: 'Team', eTag: 't', folder: {}, parentReference: { driveId: 'd', id: 'shared' } }
    if (parentFails) throw Object.assign(new Error('OneDrive request failed'), { status: parentFails })
    return { id: 'shared', name: 'Shared', eTag: 's', folder: {}, parentReference: { driveId: 'd' } }
  })
  const updateOneDriveState = vi.fn(async (patch: object) => { state = { ...state, ...patch }; return state })
  const { prepareOneDriveNotebook } = createOneDriveMigration({
    graph: { getItem, resolveTarget: vi.fn(), inventoryDays: vi.fn(), downloadItem: vi.fn(), ensureDayParent: vi.fn(), ensureFolder: vi.fn(),
      graphRequest: vi.fn(), uploadDay: vi.fn(), deleteItem: vi.fn(), listChildren: vi.fn() } as never,
    getOneDriveState: vi.fn(async () => state),
    updateOneDriveState,
    saveOneDriveAncestors: vi.fn(async (_folder: string, { ancestors }: { ancestors: string[] }) => ancestors),
    getPendingEditorDayIds: vi.fn(() => new Set<string>()),
    assertFolderAvailable: vi.fn(async () => undefined),
  } as never)

  await expect(prepareOneDriveNotebook()).rejects.toThrow('OneDrive request failed')
  expect(state.folderAncestors).toBeUndefined()

  // A folder this account may not read ends the chain where access ends.
  parentFails = 403
  await prepareOneDriveNotebook()
  expect(state.folderAncestors).toEqual(['/drives/d/items/shared'])
})

describe('OneDrive folder isolation across AIT workspaces', () => {
  const LINK = 'https://contoso-my.sharepoint.com/:f:/g/personal/alice/shared'
  const dayId = '2026-10-01'
  const address = (id: string) => `/drives/drive/items/${id}`
  const doc = (contentMd: string) => encodeNotebookDay({ dayId, humanTitle: 'Thursday', contentMd })

  let storage: Storage
  let graph: ReturnType<typeof createGraphFixture>
  let personalId: string
  let teamId: string
  let accountsBySlot: Map<string, string>
  let denied: Set<string>
  let shares: Map<string, string>
  let moveHandler: ((url: string, init?: RequestInit) => void) | null

  const createMultiAccountFetch = () => vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    const headers = new Headers(init?.headers)
    if (url === '/api/onedrive/token') {
      const slot = headers.get('X-Rivolo-Connection') ?? ''
      const account = accountsBySlot.get(slot)
      if (!account) return Response.json({ message: 'Expired' }, { status: 401 })
      return Response.json({ accessToken: `token:${account}`, expiresAt: Date.now() + 3600_000 })
    }
    if (url === '/api/onedrive/disconnect') {
      accountsBySlot.delete(headers.get('X-Rivolo-Connection') ?? '')
      return Response.json({ ok: true })
    }
    if (url === '/api/onedrive/exchange') {
      const slot = headers.get('X-Rivolo-Connection') ?? ''
      const account = accountsBySlot.get(slot) ?? 'bob'
      accountsBySlot.set(slot, account)
      return Response.json({ accessToken: `token:${account}`, expiresAt: Date.now() + 3600_000, alsoConnected: [] })
    }
    if (url === '/api/onedrive/migration') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { action?: string; destination?: string }
      moveHandler?.(url, init)
      if (body.action === 'lookup') return Response.json({})
      if (body.action === 'claim') return Response.json({ destination: body.destination, status: 'running', generation: 1, lease: 'l1', expires: Date.now() + 60_000 })
      if (body.action === 'renew') return Response.json({ destination: body.destination, status: 'running', generation: 1, lease: 'l1', expires: Date.now() + 60_000 })
      if (body.action === 'complete') return Response.json({ destination: body.destination, status: 'complete' })
      return Response.json({})
    }
    if (url.endsWith('/me/drive?$select=id')) return Response.json({ id: 'drive' })
    if (url.includes('/me?$select=')) {
      const account = headers.get('Authorization')?.replace('Bearer token:', '') ?? 'bob'
      return Response.json({ id: account, displayName: account, mail: `${account}@example.com`, userPrincipalName: `${account}@example.com` })
    }
    if (url.endsWith('/permissions')) {
      return Response.json({ value: [{ roles: ['owner'], grantedToV2: { user: { id: 'bob' } } }] })
    }
    const account = headers.get('Authorization')?.replace('Bearer token:', '') ?? ''
    const graphPath = url.replace('https://graph.microsoft.com/v1.0', '').split('?')[0]
    if (graphPath.startsWith('/shares/') && graphPath.endsWith('/driveItem')) {
      const encoded = graphPath.slice('/shares/u!'.length, -'/driveItem'.length)
      const target = shares.get(encoded)
      const item = target ? graph.items.get(target) : undefined
      return item ? Response.json(item) : new Response(null, { status: 404 })
    }
    if (account && denied.has(`${account}:${graphPath}`)) return new Response(null, { status: 403 })
    const response = await graph.fetch(input, init)
    moveHandler?.(url, init)
    return response
  })

  let multiFetch: ReturnType<typeof createMultiAccountFetch>

  const shareUrl = (link: string, target: string) => {
    const encoded = Buffer.from(link).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    shares.set(encoded, target)
  }
  const deny = (account: string, target: string) => { denied.add(`${account}:${target}`) }
  const move = (item: string, parent: string) => { graph.items.get(address(item))!.parentReference!.id = parent }

  const runtime = () => import('./workspaceRuntime')
  const openAs = async (workspaceId: string, account: string, filePath: string) => {
    const { getWorkspaceProviders } = await runtime()
    const { connectionSlot } = await import('./connectionSlot')
    const providers = getWorkspaceProviders(workspaceId)
    accountsBySlot.set(connectionSlot(workspaceId), account)
    await providers.oneDriveState.updateOneDriveFilePath(filePath)
    await providers.oneDriveState.updateOneDriveState({
      connected: true, accountId: account, accountName: account, migrationStatus: 'complete',
    })
    await providers.sync.setActiveProviderId('onedrive')
    return providers
  }
  const note = async (workspaceId: string, text: string) =>
    (await runtime()).getWorkspaceStorage(workspaceId).days.saveDay(dayId, text, 'Thursday')

  beforeEach(async () => {
    vi.stubEnv('VITE_APP_IDENTITY', 'ait')
    storage = await createStorage()
    graph = createGraphFixture()
    graph.addFolder('child', 'Project', 'notebook')
    graph.addFolder('work', 'Work', 'root')
    accountsBySlot = new Map()
    denied = new Set()
    shares = new Map()
    moveHandler = null
    multiFetch = createMultiAccountFetch()
    vi.stubGlobal('fetch', multiFetch)
    const { useWorkspaceStore } = await runtime()
    await useWorkspaceStore.getState().initialize()
    const { workspaceIdForRole } = await import('./workspaceRegistry')
    const registry = useWorkspaceStore.getState().registry!
    personalId = workspaceIdForRole(registry, 'personal')
    teamId = workspaceIdForRole(registry, 'team')
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    closeStorage(storage)
  })

  const bothBound = async () => {
    shareUrl(LINK, address('work'))
    const personal = await openAs(personalId, 'alice', '/Rivolo')
    const team = await openAs(teamId, 'bob', LINK)
    await personal.sync.pullFromSync()
    await team.sync.pullFromSync()
    for (const item of ['root', 'notebook', 'child']) deny('bob', address(item))
    return { personal, team }
  }

  it('catches a moved folder on fast-path pull and push, and unblocks after BLOCKED_RECHECK_MS once moved out', async () => {
    const { personal, team } = await bothBound()
    const { assertWorkspaceCanSync } = await runtime()
    await note(teamId, 'Team note')
    move('work', 'child')
    await expect(team.sync.pullFromSync()).rejects.toThrow('Personal already syncs')
    await expect(personal.sync.pullFromSync()).rejects.toThrow('Team already syncs')
    await expect(team.sync.pushToSync()).rejects.toThrow('Personal already syncs')
    expect(graph.counters.commits).toEqual([])

    move('work', 'root')
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now + 11_000)
    try {
      await expect(assertWorkspaceCanSync(teamId)).resolves.toBeUndefined()
      await expect(team.sync.pushToSync()).resolves.toMatchObject({ status: 'pushed' })
      await expect(personal.sync.pullFromSync()).resolves.toMatchObject({ status: 'noop' })
    } finally { clock.mockRestore() }
  })

  it('stops before commit when a folder moves into the other workspace during byte upload, and before delete', async () => {
    const { team } = await bothBound()
    await note(teamId, 'Team note')
    graph.afterBytes(async () => { move('work', 'notebook') })
    await expect(team.sync.pushToSync()).rejects.toThrow('Personal already syncs')
    expect(graph.counters.commits).toEqual([])

    // Move back, upload cleanly, then move into Personal during pre-delete download.
    move('work', 'root')
    await expect(team.sync.pushToSync()).resolves.toMatchObject({ status: 'pushed' })
    await (await runtime()).getWorkspaceStorage(teamId).days.deleteDay(dayId)
    moveHandler = (url) => { if (url.startsWith('https://download.test/')) move('work', 'notebook') }
    await expect(team.sync.pushToSync()).rejects.toThrow('Personal already syncs')
    expect(graph.texts.get(`file-${dayId}`)).toContain('Team note')
  })

  it('catches a destination folder moved mid-migration inside migrateOneDriveFile without lock reentry deadlock', async () => {
    const personal = await openAs(personalId, 'alice', '/Rivolo')
    await personal.sync.pullFromSync()
    const source = {
      id: 'legacy-team', name: 'team.md', eTag: 'v1', file: {},
      parentReference: { driveId: 'drive', id: 'root' }, '@microsoft.graph.downloadUrl': 'https://download.test/legacy-team',
    }
    graph.items.set('/drives/drive/items/legacy-team', source)
    graph.texts.set('legacy-team', doc('Legacy team note'))
    graph.addFolder('dest', 'Rivolo-team-legacy-team', 'root')
    const team = await openAs(teamId, 'bob', '/team.md')
    await team.oneDriveState.updateOneDriveState({ migrationStatus: 'pending', folderId: null })
    // Move the migration destination inside Personal right after migration claims it (before day uploads).
    moveHandler = (url, init) => {
      if (url === '/api/onedrive/migration' && String(init?.body ?? '').includes('"claim"')) move('dest', 'notebook')
    }
    await expect(team.sync.pullFromSync()).rejects.toThrow('Personal already syncs')
    expect(graph.counters.commits).toEqual([])
    expect((await team.oneDriveState.getOneDriveState()).migrationStatus).not.toBe('complete')
  })

  it('preserves known overlap across expired peer credentials, restart, alternate link, and legacy folderAncestors', async () => {
    const otherLink = `${LINK}-alt`
    graph.addFolder('inner', 'Inner', 'child')
    shareUrl(LINK, address('inner'))
    shareUrl(otherLink, address('inner'))
    for (const item of ['root', 'notebook', 'child']) deny('bob', address(item))
    const personal = await openAs(personalId, 'alice', '/Rivolo')
    await personal.sync.pullFromSync()
    const teamBefore = await openAs(teamId, 'bob', LINK)
    await expect(teamBefore.sync.pullFromSync()).rejects.toThrow('Personal already syncs')

    // Reopen storage and expire Alice's credential: persisted ancestry still blocks Bob, even via another link.
    storage = await reopenStorage(storage)
    const { useWorkspaceStore, getWorkspaceProviders, assertWorkspaceCanSync } = await runtime()
    await useWorkspaceStore.getState().initialize()
    await getWorkspaceProviders(personalId).oneDriveAuth.disconnectOneDriveAuth()
    const team = getWorkspaceProviders(teamId)
    await note(teamId, 'Team note')
    await expect(team.sync.pushToSync()).rejects.toThrow('Personal already syncs')
    await team.oneDriveState.updateOneDriveFilePath(otherLink)
    await expect(team.sync.pushToSync()).rejects.toThrow('Personal already syncs')

    // Case-insensitive ID comparison catches differently-cased OneDrive IDs.
    await team.oneDriveState.updateOneDriveState({ folderId: '/drives/DRIVE/items/NOTEBOOK' })
    await expect(assertWorkspaceCanSync(teamId)).rejects.toThrow('Personal already syncs')

    // Candidate-supplied assertWorkspaceCanSync skips blocked recheck (prevents indirect lock reentry).
    const recheckSpy = vi.spyOn(team.oneDriveMigration, 'recheckOneDriveFolder')
    await expect(assertWorkspaceCanSync(teamId, 'onedrive', { ids: [address('notebook')], ancestors: [address('root')] }))
      .rejects.toThrow('Personal already syncs')
    expect(recheckSpy).not.toHaveBeenCalled()
    recheckSpy.mockRestore()

    // Legacy folderAncestors (without folderAncestry) still detects overlap.
    await team.oneDriveState.updateOneDriveState({
      folderId: address('work'),
      folderAncestors: [address('notebook'), address('root')],
      folderAncestry: {},
    })
    await expect(assertWorkspaceCanSync(teamId)).rejects.toThrow('Personal already syncs')
  })
})
