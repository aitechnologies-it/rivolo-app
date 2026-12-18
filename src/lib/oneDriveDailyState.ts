import type { NotebookTarget } from './dailySyncState'
import { getOneDriveState, type OneDriveState } from './oneDriveState'
import { queryFirstRow, type RivoloDatabase } from './sqliteRuntime'
import { lazy } from './lazy'

export {
  acknowledgeDailyEvent, getDailyState, getDayChange, getNotebookProgress, listDirtyDays,
  persistDailyCheckpoint, readDailyOutbox, targetKey, writeDailyState, writeDailyStateInDatabase,
  writeDayInDatabase, type DailyEvent, type NotebookTarget,
} from './dailySyncState'

export const targetFromState = (state: OneDriveState): NotebookTarget | null => state.folderId ?
  { provider: 'onedrive', folder: state.folderId, account: state.accountId, generation: state.targetGeneration } : null
export const createOneDriveTargetGuard = (readState: () => Promise<OneDriveState>) => async (target: NotebookTarget) => {
  const state = await readState()
  if (target.provider !== 'onedrive' || !state.connected || state.folderId !== target.folder || state.accountId !== target.account || state.targetGeneration !== target.generation) {
    throw new Error('OneDrive account or notebook changed during sync. The previous operation was stopped.')
  }
}
export const assertTarget = createOneDriveTargetGuard(lazy(() => getOneDriveState))
export const assertTargetInDatabase = (db: RivoloDatabase, target: NotebookTarget) => {
  const read = (key: string) => {
    const row = queryFirstRow<{ value: string }>(db, 'SELECT value FROM settings WHERE key = ?', [key])
    return row ? JSON.parse(row.value) as unknown : null
  }
  const sync = read('sync.state') as { activeProvider?: string | null } | null
  if (sync?.activeProvider !== 'onedrive') {
    throw new Error('OneDrive account or notebook changed during sync. The previous operation was stopped.')
  }
  const state = read('onedrive.state') as OneDriveState | null
  if (target.provider !== 'onedrive' || !state?.connected || state.accountId !== target.account || state.folderId !== target.folder || state.targetGeneration !== target.generation) {
    throw new Error('OneDrive account or notebook changed during sync. The previous operation was stopped.')
  }
}
