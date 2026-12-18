// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeStorage, createStorage, reopenStorage, type Storage } from '../test/helpers/storage'
import { createGraphFixture } from '../test/oneDriveGraphFixture'

// OneDrive sync against upstream's durable persistence layer: real SQLite,
// real draft registry and real IndexedDB snapshots.
let storage: Storage
beforeEach(async () => { storage = await createStorage() })
afterEach(() => { closeStorage(storage) })

const dayId = '2026-10-01'
const target = { provider: 'onedrive' as const, folder: '/drives/owner/items/notebook', account: 'alice', generation: 1 }
const connect = async () => {
  await storage.settings.setJsonSetting('sync.state', { activeProvider: 'onedrive' })
  await storage.settings.setJsonSetting('onedrive.state', {
    connected: true, accountId: target.account, folderId: target.folder, targetGeneration: target.generation,
    localDirty: false, localRevision: 0,
  })
}
const oneDriveState = async () => storage.settings.getJsonSetting<{ localDirty: boolean; localRevision: number }>('onedrive.state')
const checkpoint = (localRevision: number) => ({
  dayId, item: null, eTag: null, baseline: null, uploadedHash: null, localRevision, deleted: false,
})
const remoteDocument = (contentMd: string) => `<!-- day:${dayId} -->\nThursday\n---\n\n${contentMd}`

describe('OneDrive with durable note persistence', () => {
  it('marks OneDrive dirty in the same transaction as a note save, so it survives a reopen', async () => {
    await connect()
    await storage.repository.saveDay(dayId, 'Typed')
    expect(await oneDriveState()).toMatchObject({ localDirty: true, localRevision: 1 })

    storage = await reopenStorage(storage)
    expect(await oneDriveState()).toMatchObject({ localDirty: true, localRevision: 1 })
    const daily = await import('./dailySyncState')
    expect((await daily.getDayChange(dayId)).revision).toBe(1)
  })

  it('refuses a remote day while its editor draft is only registered, and after the draft is written', async () => {
    await connect()
    const { assertTargetInDatabase } = await import('./oneDriveDailyState')
    await storage.repository.saveDay(dayId, 'Saved')
    const daily = await import('./dailySyncState')
    const { getPendingEditorDayIds } = await import('./pendingEditorSaves')
    const sourceRevision = (await daily.getDayChange(dayId)).revision

    const generation = storage.db.registerPendingDayDraft(dayId, 'Saved and still typing', storage.repository.commitDayDraftInDatabase)
    expect(generation).toBeGreaterThan(0)
    expect(getPendingEditorDayIds().has(dayId)).toBe(true)
    await expect(daily.applyDailyDocument(target, assertTargetInDatabase, dayId, remoteDocument('Remote'), sourceRevision, checkpoint(sourceRevision)))
      .rejects.toThrow('local edits are waiting')

    // Persisting writes the draft, which advances the day's change revision.
    await storage.db.flushDatabaseSave()
    expect(getPendingEditorDayIds().has(dayId)).toBe(false)
    expect((await daily.getDayChange(dayId)).revision).toBeGreaterThan(sourceRevision)
    await expect(daily.applyDailyDocument(target, assertTargetInDatabase, dayId, remoteDocument('Remote'), sourceRevision, checkpoint(sourceRevision)))
      .rejects.toThrow('local edits are waiting')
    expect((await storage.repository.getDay(dayId))?.contentMd).toBe('Saved and still typing')
  })

  // The SQLite repository owns compatibility with existing OneDrive rows.
  it('reopens pre-extraction checkpoints and outbox entries without sharing them across providers', async () => {
    await connect()
    await storage.repository.saveDay(dayId, 'Saved')
    const legacyKey = '["alice","/drives/owner/items/notebook"]'
    const baseline = remoteDocument('Earlier')
    const state = { ...checkpoint(0), baseline, pending: { hash: 'pending-hash', base: baseline } }
    const event = { type: 'day-changed', dayId, item: '/drives/owner/items/day', revision: 'version-1' }
    const entry = { context: legacyKey, folder: target.folder, account: target.account, event }
    await storage.db.run('INSERT INTO onedrive_daily_state VALUES (?, ?, ?, ?, ?)',
      [legacyKey, dayId, 0, JSON.stringify(state), null])
    await storage.db.run('INSERT INTO onedrive_outbox VALUES (?, ?, ?)',
      [legacyKey, event.item, JSON.stringify(entry)])
    await storage.settings.setJsonSetting(`onedrive.progress:${legacyKey}`, {
      inventoryComplete: true, loaded: 1, total: 1, lastReconciledAt: 42,
    })

    storage = await reopenStorage(storage)
    const daily = await import('./dailySyncState')
    expect(await daily.getDailyState(target, dayId)).toEqual(state)
    expect(await daily.listDirtyDays(target)).toMatchObject([{ dayId }])
    expect(await daily.getNotebookProgress(target)).toMatchObject({ completedOnce: true, loaded: 1 })
    expect(await daily.readDailyOutbox(target)).toMatchObject([{ entry }])

    const other = { ...target, provider: 'dropbox' as const }
    expect(await daily.getDailyState(other, dayId)).toBeNull()
    expect(await daily.getNotebookProgress(other)).toMatchObject({ completedOnce: false, loaded: 0 })
    expect(await daily.readDailyOutbox(other)).toEqual([])
  })

  it('applies a remote day when no local edit is pending', async () => {
    await connect()
    const { assertTargetInDatabase } = await import('./oneDriveDailyState')
    await storage.repository.saveDay(dayId, 'Saved')
    const daily = await import('./dailySyncState')
    const sourceRevision = (await daily.getDayChange(dayId)).revision

    await daily.applyDailyDocument(target, assertTargetInDatabase, dayId, remoteDocument('Remote'), sourceRevision, checkpoint(sourceRevision))
    storage = await reopenStorage(storage)
    expect((await storage.repository.getDay(dayId))?.contentMd).toBe('Remote')
  })

  it('rejects a remote day when the active sync provider switches away from OneDrive', async () => {
    await connect()
    const { assertTargetInDatabase } = await import('./oneDriveDailyState')
    await storage.repository.saveDay(dayId, 'Saved')
    const daily = await import('./dailySyncState')
    const sourceRevision = (await daily.getDayChange(dayId)).revision
    await storage.settings.setJsonSetting('sync.state', { activeProvider: 'dropbox' })

    await expect(daily.applyDailyDocument(target, assertTargetInDatabase, dayId, remoteDocument('Remote'), sourceRevision, checkpoint(sourceRevision)))
      .rejects.toThrow('account or notebook changed')
    expect((await storage.repository.getDay(dayId))?.contentMd).toBe('Saved')
  })

  it('persists a pending OneDrive upload before commit so restart recovers a lost Graph reply', async () => {
    const graph = createGraphFixture()
    const dayDoc = remoteDocument('Original')
    const item = graph.addDay(dayId, dayDoc)
    await storage.settings.setJsonSetting('sync.state', { activeProvider: 'onedrive' })
    await storage.settings.setJsonSetting('onedrive.state', {
      connected: true, accountId: 'alice', accountName: 'Alice', filePath: '/Rivolo', folderId: graph.folder,
      targetGeneration: 1, migrationStatus: 'complete', localDirty: false, localRevision: 0,
    })
    await storage.repository.saveDay(dayId, 'Original', 'Thursday')
    const dailyState = await import('./dailySyncState')
    const liveTarget = { provider: 'onedrive' as const, folder: graph.folder, account: 'alice', generation: 1 }
    await dailyState.writeDailyState(liveTarget, {
      dayId, item: `/drives/drive/items/${item.id}`, eTag: item.eTag, baseline: dayDoc,
      uploadedHash: await (await import('./syncHash')).hashSyncContent(dayDoc),
      localRevision: (await dailyState.getDayChange(dayId)).revision, deleted: false,
    })
    await storage.repository.saveDay(dayId, 'Edited offline', 'Thursday')

    let dropCommitReply = true
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/onedrive/token') return Response.json({ accessToken: 'token', expiresAt: Date.now() + 3600_000 })
      if (url.includes('/me?$select=')) return Response.json({ id: 'alice', displayName: 'Alice', mail: 'alice@example.com', userPrincipalName: 'alice@example.com' })
      const response = await graph.fetch(input, init)
      if (dropCommitReply && url.endsWith(`/file-${dayId}`) && init?.method === 'PUT') {
        dropCommitReply = false
        throw new TypeError('Failed to fetch')
      }
      return response
    })
    try {
      const { pushToOneDrive } = await import('./oneDrive')
      await expect(pushToOneDrive()).rejects.toThrow('Failed to fetch')
      expect(graph.counters.commits).toEqual([dayId])

      // Simulate a full app restart: durablePending must survive reopen and recover without re-uploading.
      storage = await reopenStorage(storage)
      const reopenedDaily = await import('./dailySyncState')
      expect((await reopenedDaily.getDailyState(liveTarget, dayId))?.pending).toBeTruthy()
      const reopenedOneDrive = await import('./oneDrive')
      expect(await reopenedOneDrive.pushToOneDrive()).toMatchObject({ status: 'clean' })
      expect(graph.counters.commits).toEqual([dayId])
      expect((await reopenedDaily.getDailyState(liveTarget, dayId))?.pending).toBeNull()
      expect((await storage.repository.getDay(dayId))?.contentMd).toBe('Edited offline')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('bounds the daily outbox to MAX_QUEUED_EVENTS and keeps replaced entries when an older send acknowledges', async () => {
    await connect()
    const daily = await import('./dailySyncState')
    for (let i = 1; i <= daily.MAX_QUEUED_EVENTS; i++) {
      await daily.queueDailyEvent(target, {
        type: 'day-changed',
        dayId: `2026-01-${String((i % 28) + 1).padStart(2, '0')}`,
        item: `/drives/owner/items/day-${i}`,
        revision: `v-${i}`,
      })
    }
    expect(await daily.readDailyOutbox(target)).toHaveLength(daily.MAX_QUEUED_EVENTS)

    // Queuing one more collapses the outbox into a single inventory-invalidated entry.
    await daily.queueDailyEvent(target, {
      type: 'day-changed', dayId: '2026-02-01', item: '/drives/owner/items/day-overflow', revision: 'v-overflow',
    })
    const collapsed = await daily.readDailyOutbox(target)
    expect(collapsed).toHaveLength(1)
    expect(collapsed[0].item).toBe('inventory')
    expect(collapsed[0].entry.event.type).toBe('inventory-invalidated')

    // Another queued event replaces the inventory entry with a fresh revision so
    // acknowledging the older in-flight snapshot does not delete the newer one.
    await daily.queueDailyEvent(target, {
      type: 'day-changed', dayId: '2026-02-02', item: '/drives/owner/items/day-next', revision: 'v-next',
    })
    await daily.acknowledgeDailyEvent(collapsed[0].entry.context, collapsed[0].item, collapsed[0].value)
    const remaining = await daily.readDailyOutbox(target)
    expect(remaining).toHaveLength(1)
    expect(remaining[0].value).not.toBe(collapsed[0].value)
  })
})
