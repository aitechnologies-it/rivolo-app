import { create } from 'zustand'
import type { OneDriveState } from '../lib/oneDriveState'
import { targetFromState } from '../lib/oneDriveDailyState'
import {
  getActiveWorkspaceId,
  getWorkspaceProviders,
  getWorkspaceStorage,
  isActiveWorkspace,
  useWorkspaceStore,
} from '../lib/workspaceRuntime'

export type OneDriveViewState = {
  filePath: string
  lastRemoteRev: string | null
  lastSyncAt: number | null
  localDirty: boolean
  hasAuth: boolean
  accountId: string | null
  accountEmail: string | null
  accountName: string | null
  migrationMessage: string | null
  notebookFolder: string | null
  offlineProgress: string | null
  loadState: () => Promise<void>
  updateFilePath: (path: string) => Promise<void>
}

const stateToView = async (workspaceId: string, state: OneDriveState) => {
  const target = targetFromState(state)
  const progress = target ? await getWorkspaceStorage(workspaceId).dailyState.getNotebookProgress(target) : null
  const status = await getWorkspaceProviders(workspaceId).oneDrive.getOneDriveStatus()
  return ({
  filePath: state.filePath ?? '',
  lastRemoteRev: state.lastRemoteRev,
  lastSyncAt: state.lastSyncAt,
  localDirty: status.localDirty,
  hasAuth: state.connected,
  accountId: state.accountId,
  accountEmail: state.accountEmail,
  accountName: state.accountName,
  migrationMessage: state.migrationMessage,
  notebookFolder: state.migrationStatus === 'complete' ? state.folderId : null,
  offlineProgress: progress && !progress.inventoryComplete ? `Loading notebook for offline use: ${progress.loaded} of ${progress.total} days. Keep Rivolo open to finish.` : null,
}) }

export type OneDriveView = Awaited<ReturnType<typeof stateToView>>

// One notebook's OneDrive state, read by its workspace ID whether or not it is shown.
export const readOneDriveView = async (workspaceId: string) =>
  stateToView(workspaceId, await getWorkspaceProviders(workspaceId).oneDriveState.getOneDriveState())

export const updateOneDriveTarget = async (workspaceId: string, path: string) =>
  stateToView(workspaceId, await getWorkspaceProviders(workspaceId).oneDriveState.updateOneDriveFilePath(path))

export const useOneDriveStore = create<OneDriveViewState>((set) => ({
  filePath: '',
  lastRemoteRev: null,
  lastSyncAt: null,
  localDirty: false,
  hasAuth: false,
  accountId: null,
  accountEmail: null,
  accountName: null,
  migrationMessage: null,
  notebookFolder: null,
  offlineProgress: null,

  loadState: async () => {
    const workspaceId = getActiveWorkspaceId()
    const view = await readOneDriveView(workspaceId)
    if (isActiveWorkspace(workspaceId)) set(view)
  },
  updateFilePath: async (path: string) => {
    const workspaceId = getActiveWorkspaceId()
    const view = await updateOneDriveTarget(workspaceId, path)
    if (isActiveWorkspace(workspaceId)) set(view)
  },
}))

useWorkspaceStore.subscribe((state, previous) => {
  if (state.activeId !== previous.activeId) void useOneDriveStore.getState().loadState()
})
