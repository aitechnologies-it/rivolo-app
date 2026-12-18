import { createDailySync, type DailySyncDriver, type DailySyncStorage } from './dailySync'
import { dayPath } from './notebookDays'
import { createOneDriveDailyRemote, type OneDriveFile } from './oneDriveDailyRemote'
import { assertTarget, assertTargetInDatabase, type NotebookTarget } from './oneDriveDailyState'
import * as legacyGraph from './oneDriveGraph'
import { childAtPath, itemAddress, type DriveItem } from './oneDriveGraph'
import { recheckOneDriveFolder } from './oneDriveMigration'
import { getOneDriveState, updateOneDriveSyncSummary } from './oneDriveState'
import { lazy } from './lazy'
import { LEGACY_WORKSPACE_ID } from './workspaceIds'
import { assertWorkspaceSyncGate } from './workspaceSyncGate'

type Graph = Pick<typeof legacyGraph, 'assertNotebookFolder' | 'deleteItem' | 'downloadItem' | 'ensureDayParent' | 'getItem' | 'inventoryDays' | 'uploadDay'>

export type OneDriveDailySyncDeps = {
  workspaceId?: string
  graph: Graph
  assertTarget: typeof assertTarget
  getOneDriveState: typeof getOneDriveState
  updateOneDriveSyncSummary: typeof updateOneDriveSyncSummary
  recheckOneDriveFolder: typeof recheckOneDriveFolder
  // Omitted for LEGACY, which keeps the engine's module-bound storage.
  storage?: DailySyncStorage
}

export const createOneDriveDailySync = ({
  workspaceId = LEGACY_WORKSPACE_ID,
  graph,
  assertTarget,
  getOneDriveState,
  updateOneDriveSyncSummary,
  recheckOneDriveFolder,
  storage,
}: OneDriveDailySyncDeps) => {
  const { assertNotebookFolder, deleteItem, downloadItem, ensureDayParent, getItem, inventoryDays, uploadDay } = graph
  const remote = createOneDriveDailyRemote({ assertNotebookFolder, inventoryDays, getItem, downloadItem, ensureDayParent, uploadDay })
  // The target is still this one, and no other workspace is known to overlap it.
  // Enough for a disposable probe file, which holds no notes.
  const beforeProbe = (check: () => Promise<void>) => async () => {
    await assertWorkspaceSyncGate(workspaceId, 'onedrive')
    await check()
  }
  // The last check before a note changes in OneDrive also asks where the folders
  // are now: one may have moved into or around the other since the previous note.
  const beforeCommit = (check: () => Promise<void>) => async () => {
    await recheckOneDriveFolder()
    await beforeProbe(check)()
  }
  const oneDriveDriver: DailySyncDriver<OneDriveFile> = {
    ...remote,
    prepareWrite: async (folder, dayId, current) => {
      const write = await remote.prepareWrite(folder, dayId, current)
      // Wrap explicitly so the third write argument (dailySync's rememberUpload)
      // is never forwarded as uploadDay's beforeProbe callback.
      return (content, check) => write(content, beforeCommit(check), beforeProbe(check))
    },
    provider: 'onedrive',
    durablePending: true,
    assertTarget,
    assertTargetInDatabase,
    accountName: async () => (await getOneDriveState()).accountName,
    updateSummary: (localDirty) => updateOneDriveSyncSummary({ localDirty, lastSyncAt: Date.now(), lastRemoteRev: null }),
    exists: async (ref) => Boolean(await getItem(ref, true)),
    assertFolder: remote.assertFolder,
    remove: (file, check) => deleteItem(file.item, beforeCommit(check)),
  }

  const verifyDailyItem = async (target: NotebookTarget, item: DriveItem, id: string) => {
    const atPath = await getItem(childAtPath(target.folder, dayPath(id)), true)
    if (!atPath || itemAddress(atPath) !== itemAddress(item)) throw new Error(`OneDrive ${id}: the tracked file was moved or renamed. Restore its path before syncing.`)
    return atPath
  }
  const { pullDailyNotebook, pushDailyNotebook } = createDailySync(oneDriveDriver, storage)
  return { verifyDailyItem, pullDailyNotebook, pushDailyNotebook }
}

export const { verifyDailyItem, pullDailyNotebook, pushDailyNotebook } = createOneDriveDailySync({
  workspaceId: LEGACY_WORKSPACE_ID,
  graph: {
    assertNotebookFolder: lazy(() => legacyGraph.assertNotebookFolder),
    deleteItem: lazy(() => legacyGraph.deleteItem),
    downloadItem: lazy(() => legacyGraph.downloadItem),
    ensureDayParent: lazy(() => legacyGraph.ensureDayParent),
    getItem: lazy(() => legacyGraph.getItem),
    inventoryDays: lazy(() => legacyGraph.inventoryDays),
    uploadDay: lazy(() => legacyGraph.uploadDay),
  },
  assertTarget: lazy(() => assertTarget),
  getOneDriveState: lazy(() => getOneDriveState),
  updateOneDriveSyncSummary: lazy(() => updateOneDriveSyncSummary),
  recheckOneDriveFolder: lazy(() => recheckOneDriveFolder),
})
