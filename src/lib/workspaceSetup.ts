import { teamNotebookDefault } from './deploymentPolicy'
import type { AgentAccessWorkspaceRole } from './agentAccess'
import type { OnboardingBinding } from './agentAccessOnboarding'
import { DEFAULT_ONEDRIVE_PATH } from './oneDriveGraphApi'
import type { SyncProviderId } from './syncState'
import { workspaceIdForRole } from './workspaceRegistry'
import { getWorkspaceProviders, useWorkspaceStore } from './workspaceRuntime'

// One Microsoft sign-in sets up both AIT workspaces: Personal syncs with the
// person's own Rivolo folder and Team with the deployment's shared folder.
const SETUP_KEY = 'rivolo.workspace.onedrive-setup'
export const PERSONAL_ONEDRIVE_FOLDER = DEFAULT_ONEDRIVE_PATH

type WorkspaceSnapshot = {
  targetGeneration: number
  activeProvider: SyncProviderId | null
}

type SetupRequest = {
  personalId: string | null
  team: { id: string; folder: string } | null
}

// The request belongs to the sign-in that made it, by its OAuth state, so a
// later sign-in from Settings in the same tab cannot complete a cancelled setup.
type StoredRequest = SetupRequest & {
  oauthState: string
  snapshots?: Record<string, WorkspaceSnapshot>
}

const isValidSnapshot = (value: unknown): value is WorkspaceSnapshot => {
  if (!value || typeof value !== 'object') return false
  const entry = value as Partial<WorkspaceSnapshot>
  return typeof entry.targetGeneration === 'number' && Number.isFinite(entry.targetGeneration) &&
    (entry.activeProvider === null || entry.activeProvider === 'dropbox' || entry.activeProvider === 'google-drive' || entry.activeProvider === 'onedrive')
}

const readRequest = (): StoredRequest | null => {
  try {
    const raw = window.sessionStorage.getItem(SETUP_KEY)
    if (!raw) return null
    const value = JSON.parse(raw) as Partial<StoredRequest>
    if (typeof value.oauthState !== 'string' || !value.oauthState) return null
    const snapshots: Record<string, WorkspaceSnapshot> = {}
    if (value.snapshots && typeof value.snapshots === 'object') {
      for (const [id, entry] of Object.entries(value.snapshots)) {
        if (isValidSnapshot(entry)) snapshots[id] = entry
      }
    }
    return {
      oauthState: value.oauthState,
      personalId: typeof value.personalId === 'string' ? value.personalId : null,
      team: value.team && typeof value.team.id === 'string' && typeof value.team.folder === 'string' ? value.team : null,
      snapshots,
    }
  } catch {
    return null
  }
}

export const discardOneDriveSetup = () => {
  try {
    window.sessionStorage.removeItem(SETUP_KEY)
  } catch {
    // Nothing else to clear.
  }
}

// Which workspaces one sign-in would set up now. Each only when it has no
// sync yet; Team only when the deployment names its shared folder.
export const planOneDriveSetup = async (): Promise<SetupRequest | null> => {
  const { registry, status } = useWorkspaceStore.getState()
  if (status !== 'ready' || !registry) return null
  const personalId = workspaceIdForRole(registry, 'personal')
  const teamId = workspaceIdForRole(registry, 'team')
  const folder = teamNotebookDefault()?.folder ?? null
  const [personalProvider, teamProvider] = await Promise.all([
    getWorkspaceProviders(personalId).sync.getActiveProviderId(),
    getWorkspaceProviders(teamId).sync.getActiveProviderId(),
  ])
  const request: SetupRequest = {
    personalId: personalProvider ? null : personalId,
    team: folder && !teamProvider ? { id: teamId, folder } : null,
  }
  return request.personalId || request.team ? request : null
}

// The sign-in runs in the workspace whose screen started it, so it returns
// there; the other requested workspace gets its own copy of the sign-in.
export const startOneDriveSetup = async (startingWorkspaceId?: string) => {
  const request = await planOneDriveSetup()
  if (!request) throw new Error('Both workspaces already sync.')
  const covered = [request.personalId, request.team?.id].filter((id): id is string => Boolean(id))
  const signInId = startingWorkspaceId && covered.includes(startingWorkspaceId) ? startingWorkspaceId : covered[0]
  if (request.personalId) {
    await getWorkspaceProviders(request.personalId).oneDriveState.updateOneDriveFilePath(PERSONAL_ONEDRIVE_FOLDER)
  }
  if (request.team && request.team.id === signInId) {
    await getWorkspaceProviders(request.team.id).oneDriveState.updateOneDriveFilePath(request.team.folder)
  }
  // Snapshot every covered workspace after applying initial paths so changes
  // made while Microsoft sign-in is open stop stale completion or binding.
  const snapshots: Record<string, WorkspaceSnapshot> = {}
  for (const id of covered) {
    const providers = getWorkspaceProviders(id)
    const [state, activeProvider] = await Promise.all([
      providers.oneDriveState.getOneDriveState(),
      providers.sync.getActiveProviderId(),
    ])
    snapshots[id] = { targetGeneration: state.targetGeneration, activeProvider }
  }
  try {
    await getWorkspaceProviders(signInId).oneDriveAuth.startOneDriveAuth((oauthState) => {
      try {
        window.sessionStorage.setItem(SETUP_KEY, JSON.stringify({ ...request, oauthState, snapshots }))
      } catch {
        // The sign-in still connects the workspace that starts it.
      }
    })
  } catch (error) {
    discardOneDriveSetup()
    throw error
  }
}

const matchingRequest = (oauthState: string | null) => {
  const request = readRequest()
  return request && oauthState && request.oauthState === oauthState ? request : null
}

// Whether this sign-in is the first-run setup the Timeline started, read
// before completion clears it.
export const isOneDriveSetupSignIn = (oauthState: string | null) => matchingRequest(oauthState) !== null

// The workspaces this first-run sign-in sets up, for the Agent access request
// that runs once their daily folder exists.
export const oneDriveSetupRoles = (oauthState: string | null): AgentAccessWorkspaceRole[] => {
  const request = matchingRequest(oauthState)
  if (!request) return []
  return [
    ...(request.personalId ? ['personal' as const] : []),
    ...(request.team ? ['team' as const] : []),
  ]
}

// The requested workspaces other than the one that signed in, with the
// folder each syncs.
const otherRequested = (request: StoredRequest, signedInWorkspaceId: string) => [
  ...(request.personalId && request.personalId !== signedInWorkspaceId ? [{ id: request.personalId, folder: PERSONAL_ONEDRIVE_FOLDER }] : []),
  ...(request.team && request.team.id !== signedInWorkspaceId ? [request.team] : []),
]

const workspaceUnchanged = async (workspaceId: string, snapshot?: WorkspaceSnapshot) => {
  const providers = getWorkspaceProviders(workspaceId)
  const [activeProvider, state] = await Promise.all([
    providers.sync.getActiveProviderId(),
    providers.oneDriveState.getOneDriveState(),
  ])
  if (activeProvider !== (snapshot?.activeProvider ?? null)) return false
  if (snapshot && state.targetGeneration !== snapshot.targetGeneration) return false
  return true
}

// Before the code exchange: the other workspaces this sign-in also connects.
// Each gets its own copy of the sign-in only if its sync state is unchanged.
export const oneDriveSetupConnections = async (signedInWorkspaceId: string, oauthState: string | null) => {
  const request = matchingRequest(oauthState)
  if (!request) return []
  const ids: string[] = []
  for (const other of otherRequested(request, signedInWorkspaceId)) {
    if (await workspaceUnchanged(other.id, request.snapshots?.[other.id])) ids.push(other.id)
  }
  return ids
}

// After the sign-in completed into one workspace and its copy reached the
// other, bind that one to the same account. Returns the exact onboarding
// consent bindings established by this sign-in, or null when no matching setup
// was in progress. Workspaces skipped by `alsoConnected` or changed meanwhile
// keep their own settings and are excluded from onboarding.
export const finishOneDriveSetup = async (
  signedInWorkspaceId: string,
  oauthState: string | null,
  alsoConnected: string[] = [],
  expectedGeneration?: number,
): Promise<OnboardingBinding[] | null> => {
  const request = matchingRequest(oauthState)
  discardOneDriveSetup()
  if (!request) return null
  const signedIn = await getWorkspaceProviders(signedInWorkspaceId).oneDriveState.getOneDriveState()
  if (!signedIn.connected || !signedIn.accountId) return []
  if (expectedGeneration !== undefined && signedIn.targetGeneration !== expectedGeneration) return []
  const bindings: OnboardingBinding[] = []
  const signedInRole: AgentAccessWorkspaceRole | null =
    request.personalId === signedInWorkspaceId
      ? 'personal'
      : request.team?.id === signedInWorkspaceId
        ? 'team'
        : null
  if (signedInRole) {
    bindings.push({
      role: signedInRole,
      workspaceId: signedInWorkspaceId,
      accountId: signedIn.accountId,
      targetGeneration: signedIn.targetGeneration,
    })
  }
  for (const other of otherRequested(request, signedInWorkspaceId)) {
    if (!alsoConnected.includes(other.id)) continue
    if (!(await workspaceUnchanged(other.id, request.snapshots?.[other.id]))) continue
    const providers = getWorkspaceProviders(other.id)
    await providers.oneDriveState.updateOneDriveFilePath(other.folder)
    const bound = await providers.oneDriveState.updateOneDriveState({
      connected: true,
      accountId: signedIn.accountId,
      accountEmail: signedIn.accountEmail,
      accountName: signedIn.accountName,
    })
    await providers.sync.setActiveProviderId('onedrive')
    const otherRole: AgentAccessWorkspaceRole = other.id === request.personalId ? 'personal' : 'team'
    bindings.push({
      role: otherRole,
      workspaceId: other.id,
      accountId: signedIn.accountId,
      targetGeneration: bound.targetGeneration,
    })
  }
  return bindings
}
