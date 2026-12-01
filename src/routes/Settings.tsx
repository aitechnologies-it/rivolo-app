import { moveAgentAccessToDailyNotebook, type AgentAccessWorkspaceRole } from '../lib/agentAccess'
import { migrateActiveNotebookAndRefresh } from '../store/syncActions'
import { useSyncPanelNavigation } from './settings/useSyncPanelNavigation'
import { useOneDriveStore } from '../store/useOneDriveStore'
import { validateOneDriveTarget } from '../lib/oneDrive'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import AppearanceSection from '../components/settings/AppearanceSection'
import { appIdentities } from '../lib/appIdentity'
import DataSection, { type CloudVersionHistory } from '../components/settings/DataSection'
import LlmSection from '../components/settings/LlmSection'
import AttentionBanner from '../components/settings/AttentionBanner'
import McpOAuthPendingBanner from '../components/settings/McpOAuthPendingBanner'
import SyncSection from '../components/settings/SyncSection'
import WorkspaceAgentAccessSection from '../components/settings/WorkspaceAgentAccessSection'
import {
  agentAccessWorkspaceId,
  assertWorkspaceTakesNotes,
  claimAgentAccessWorkspace,
  findNotebookTargetConflict,
  getActiveWorkspaceId,
  getWorkspaceStorage,
  isActiveWorkspace,
  storedAgentAccessWorkspaceMarker,
  useWorkspaceStore,
  workspaceRoleOf,
} from '../lib/workspaceRuntime'
import {
  loadWorkspaceAgentCandidates,
  resolveLegacyProfileRole,
  type LegacyProfileRoleResolution,
  type WorkspaceAgentCandidate,
} from '../lib/workspaceAgentAccess'
import { WORKSPACE_LABELS } from '../lib/workspacePresentation'
import { workspaceIdForRole } from '../lib/workspaceRegistry'
import { dropSettingsPlace, peekSettingsPlace, switchWorkspaceFromSettings } from '../lib/settingsPlace'
import { fixedWorkspacesEnabled, teamNotebookDefault } from '../lib/deploymentPolicy'
import WorkspacesSection from '../components/settings/WorkspacesSection'
import TeamNotebookSetup from '../components/settings/TeamNotebookSetup'
import { getBodyFontChoice, getFontPreset } from '../lib/fonts'
import { shareOrDownload } from '../lib/share'
import { DEFAULT_DROPBOX_PATH } from '../lib/dropbox'
import { prepareGoogleDriveAuth } from '../lib/googleDriveAuth'
import { isProviderReady } from '../lib/llm/readiness'
import { aitAssistantSelected, useAitAssistantStore } from '../lib/llm/aitAssistant'
import { getSetupNotices } from '../lib/setupAttention'
import { buildAttentionItems, getAttentionSettingsHref } from '../lib/attention'
import { DEFAULT_GOOGLE_DRIVE_FILE_NAME, getGoogleDrivePath } from '../lib/googleDriveState'
import { claimPrimaryTabForSync } from '../lib/tabSyncCoordinator'
import { useTabSyncState } from '../hooks/useTabSyncState'
import {
  agentAccessDisableWarning,
  agentAccessRemoveNotebookWarning,
  runConfirmedAgentAccessDisable,
  runWithAgentAccessSafety,
  useAgentAccess,
} from './settings/useAgentAccess'
import { useDatabasePersistFailure } from '../hooks/useDatabasePersistFailure'
import { useMcpOAuthPending } from './settings/useMcpOAuthPending'
import { useSyncProviderActions } from './settings/useSyncProviderActions'
import { useDaysStore } from '../store/useDaysStore'
import { useDropboxStore } from '../store/useDropboxStore'
import { useGoogleDriveStore } from '../store/useGoogleDriveStore'
import { useSettingsStore } from '../store/useSettingsStore'
import { useSyncStore } from '../store/useSyncStore'

const formatSyncTime = (timestamp: number | null) => {
  if (!timestamp) return 'Never'
  return new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(timestamp))
}

type SettingsTab = 'workspaces' | 'appearance' | 'assistant'

const settingsTabs = ['workspaces', 'appearance', 'assistant'] as const
const workspaceDeepLinks = ['#settings-sync', '#settings-data']
const assistantDeepLinks = ['#settings-ai', '#settings-agent-access']

function getSettingsTab(search: string, hash: string): SettingsTab {
  if (assistantDeepLinks.includes(hash)) return 'assistant'
  if (workspaceDeepLinks.includes(hash)) return 'workspaces'
  const params = new URLSearchParams(search)
  const requested = params.get('tab')
  return settingsTabs.find((tab) => tab === requested) ?? (params.has('mcp_oauth') ? 'assistant' : 'workspaces')
}

// How long a kept place is held while late banners settle.
const SETTINGS_PLACE_SETTLE_MS = 1500

type NotebookSettingsProps = {
  online: boolean
  agentAccess: ReturnType<typeof useAgentAccess>
  oauthPending: ReturnType<typeof useMcpOAuthPending>
  tab: SettingsTab
  detailRole: AgentAccessWorkspaceRole | null
  resolvedLegacyRole: LegacyProfileRoleResolution | null
  disableAgentAccess: () => Promise<void>
  pageRef: RefObject<HTMLDivElement | null>
}

function NotebookSettings({
  online,
  agentAccess,
  oauthPending,
  tab,
  detailRole,
  resolvedLegacyRole,
  disableAgentAccess,
  pageRef,
}: NotebookSettingsProps) {
  const location = useLocation()
  const navigate = useNavigate()
  const loadSettings = useSettingsStore((state) => state.loadSettings)
  const dismissSetupNotice = useSettingsStore((state) => state.dismissSetupNotice)
  const provider = useSettingsStore((state) => state.provider)
  const providerSettings = useSettingsStore((state) => state.providerSettings)
  const llmSecrets = useSettingsStore((state) => state.llmSecrets)
  const aitAssistant = useAitAssistantStore()
  const aitAssistantChoice = useSettingsStore((state) => state.aitAssistantChoice)
  const directAssistantReady = isProviderReady(provider, providerSettings, llmSecrets)
  const managedAssistant = aitAssistantSelected(aitAssistant, aitAssistantChoice, directAssistantReady)
  const dismissedSetupNotices = useSettingsStore((state) => state.dismissedSetupNotices)
  const oneDrive = useOneDriveStore()
  const loadOneDriveState = oneDrive.loadState
  useEffect(() => {
    const refresh = () => { void loadOneDriveState().catch(() => undefined) }
    window.addEventListener('rivolo:onedrive-progress', refresh)
    return () => window.removeEventListener('rivolo:onedrive-progress', refresh)
  }, [loadOneDriveState])
  const [oneDriveTargetDraft, setOneDriveTargetDraft] = useState<string | null>(null)
  const oneDriveTarget = oneDriveTargetDraft ?? oneDrive.filePath
  const dropboxFilePath = useDropboxStore((state) => state.filePath)
  const dropboxRemoteRev = useDropboxStore((state) => state.lastRemoteRev)
  const dropboxLastSyncAt = useDropboxStore((state) => state.lastSyncAt)
  const dropboxLocalDirty = useDropboxStore((state) => state.localDirty)
  const dropboxHasAuth = useDropboxStore((state) => state.hasAuth)
  const dropboxAccountEmail = useDropboxStore((state) => state.accountEmail)
  const dropboxAccountName = useDropboxStore((state) => state.accountName)
  const loadDropboxState = useDropboxStore((state) => state.loadState)
  const updateFilePath = useDropboxStore((state) => state.updateFilePath)
  const googleDriveConnected = useGoogleDriveStore((state) => state.connected)
  const googleDriveFileId = useGoogleDriveStore((state) => state.fileId)
  const googleDriveFileName = useGoogleDriveStore((state) => state.fileName)
  const googleDriveRemoteVersion = useGoogleDriveStore((state) => state.lastRemoteVersion)
  const googleDriveLastSyncAt = useGoogleDriveStore((state) => state.lastSyncAt)
  const googleDriveLocalDirty = useGoogleDriveStore((state) => state.localDirty)
  const googleDriveAccountEmail = useGoogleDriveStore((state) => state.accountEmail)
  const googleDriveAccountName = useGoogleDriveStore((state) => state.accountName)
  const loadGoogleDriveState = useGoogleDriveStore((state) => state.loadState)
  const updateGoogleDriveFileName = useGoogleDriveStore((state) => state.updateFileName)
  const activeProvider = useSyncStore((state) => state.activeProvider)
  const activeSyncStatus = useSyncStore((state) => state.status)
  const loadSyncState = useSyncStore((state) => state.loadState)
  const setActiveSyncProvider = useSyncStore((state) => state.setActiveProvider)
  const syncing = useSyncStore((state) => state.syncing)
  const syncAttention = useSyncStore((state) => state.syncAttention)
  const persistFailureMessage = useDatabasePersistFailure()
  const tabSync = useTabSyncState()

  const [syncStatus, setSyncStatus] = useState<string | null>(null)
  const [dropboxPathDraft, setDropboxPathDraft] = useState<string | null>(null)
  const [googleDriveFileNameDraft, setGoogleDriveFileNameDraft] = useState<string | null>(null)
  const [initialLoadDone, setInitialLoadDone] = useState(false)
  const workspaceStatus = useWorkspaceStore((state) => state.status)
  const workspaceView = useWorkspaceStore((state) => state.view)
  const workspaceRegistry = useWorkspaceStore((state) => state.registry)
  const selectWorkspaceView = useWorkspaceStore((state) => state.selectView)
  const switchingWorkspace = useWorkspaceStore((state) => state.switching)
  const workspacesReady = fixedWorkspacesEnabled() && workspaceStatus === 'ready'
  // This component is remounted for each notebook.
  const [settingsWorkspaceId] = useState(() => getActiveWorkspaceId())
  const settingsRole = workspaceRoleOf(workspaceRegistry, settingsWorkspaceId)

  const { provider: selectedSyncProvider, selectProvider: setSyncProviderDraft, openPanel: openSyncPanel, openRequest: syncOpenRequest } =
    useSyncPanelNavigation(activeProvider, initialLoadDone, workspacesReady ? 'onedrive' : 'dropbox')
  const teamNeedsSetup = workspacesReady && workspaceView === 'team' && !activeProvider
  const canEditNotebook = !switchingWorkspace && detailRole === workspaceView && detailRole === settingsRole

  const activateWorkspace = async (role: AgentAccessWorkspaceRole) => {
    if (!workspaceRegistry) return false
    const targetId = workspaceIdForRole(workspaceRegistry, role)
    const anchorId = `settings-workspace-${role}`
    const switched = await switchWorkspaceFromSettings(
      { anchorId, sectionId: anchorId },
      settingsWorkspaceId,
      targetId,
      () => selectWorkspaceView(role),
    )
    if (switched && targetId === settingsWorkspaceId) {
      document.getElementById(anchorId)?.focus({ preventScroll: true })
    }
    return switched
  }

  const savedDropboxPath = dropboxFilePath || DEFAULT_DROPBOX_PATH
  const dropboxPath = dropboxPathDraft ?? savedDropboxPath
  const isDropboxPathDirty = dropboxPath.trim() !== savedDropboxPath
  const savedGoogleDriveFileName = googleDriveFileName || DEFAULT_GOOGLE_DRIVE_FILE_NAME
  const googleFileName = googleDriveFileNameDraft ?? savedGoogleDriveFileName
  const isGoogleFileNameDirty = googleFileName.trim() !== savedGoogleDriveFileName

  // A workspace chosen from inside Settings brings its place to this mount.
  const [place] = useState(() => peekSettingsPlace(settingsWorkspaceId))
  // That place, not the address's section link, decides where this mount opens.
  const skipHashScroll = useRef(place !== null)

  useEffect(() => {
    if (!place) window.scrollTo(0, 0)
  }, [place])

  // Restore focus as the new workspace opens, before someone can focus one
  // of its controls. Late banners can still move the row until they interact.
  useLayoutEffect(() => {
    if (!place) return
    dropSettingsPlace()
    const anchor = document.getElementById(place.anchorId)
    const section = document.getElementById(place.sectionId)
    if (!anchor || !section) return
    // Something that was above the header lands just below it instead.
    const headerClearance = Number.parseFloat(getComputedStyle(section).scrollMarginTop) || 0
    const targetTop = Math.max(place.top, headerClearance)
    const hold = () => {
      if (anchor.isConnected) window.scrollBy(0, anchor.getBoundingClientRect().top - targetTop)
    }
    hold()
    const target = anchor.matches('button, [tabindex]') ? anchor : section.querySelector<HTMLElement>('button, input, a[href]')
    target?.focus({ preventScroll: true })

    const page = pageRef.current
    if (!page || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(hold)
    observer.observe(page)
    const inputs = ['wheel', 'touchstart', 'keydown', 'pointerdown', 'focusin'] as const
    const release = window.setTimeout(() => stop(), SETTINGS_PLACE_SETTLE_MS)
    const stop = () => {
      observer.disconnect()
      window.clearTimeout(release)
      for (const input of inputs) window.removeEventListener(input, stop)
    }
    for (const input of inputs) window.addEventListener(input, stop, { passive: true })
    return stop
  }, [pageRef, place])

  useEffect(() => {
    void Promise.all([
      loadSettings(),
      loadOneDriveState(),
      loadDropboxState(),
      loadGoogleDriveState(),
      loadSyncState(),
    ]).finally(() => setInitialLoadDone(true))
  }, [loadOneDriveState, loadDropboxState, loadGoogleDriveState, loadSettings, loadSyncState])

  useEffect(() => {
    if (selectedSyncProvider !== 'google-drive') return
    void prepareGoogleDriveAuth().catch(() => undefined)
  }, [selectedSyncProvider])

  const dropboxAccount = useMemo(() => {
    if (dropboxAccountName && dropboxAccountEmail) {
      return `${dropboxAccountName} · ${dropboxAccountEmail}`
    }
    return dropboxAccountEmail ?? dropboxAccountName ?? '—'
  }, [dropboxAccountEmail, dropboxAccountName])

  const dropboxSummary = useMemo(
    () => ({
      connected: dropboxHasAuth,
      lastSync: formatSyncTime(dropboxLastSyncAt),
      remoteVersion: dropboxRemoteRev ?? '—',
      dirty: dropboxLocalDirty,
      account: dropboxAccount,
      target: activeProvider === 'dropbox' && activeSyncStatus.daily ? activeSyncStatus.targetName ?? savedDropboxPath : savedDropboxPath,
    }),
    [
      activeProvider, activeSyncStatus.daily, activeSyncStatus.targetName,
      dropboxAccount,
      dropboxHasAuth,
      dropboxLastSyncAt,
      dropboxLocalDirty,
      dropboxRemoteRev,
      savedDropboxPath,
    ],
  )

  const googleDriveAccount = useMemo(() => {
    if (googleDriveAccountName && googleDriveAccountEmail) {
      return `${googleDriveAccountName} · ${googleDriveAccountEmail}`
    }
    return googleDriveAccountEmail ?? googleDriveAccountName ?? '—'
  }, [googleDriveAccountEmail, googleDriveAccountName])

  const googleDriveSummary = useMemo(
    () => ({
      connected: googleDriveConnected,
      lastSync: formatSyncTime(googleDriveLastSyncAt),
      remoteVersion: googleDriveRemoteVersion ?? '—',
      dirty: googleDriveLocalDirty,
      account: googleDriveAccount,
      target: activeProvider === 'google-drive' && activeSyncStatus.daily ? activeSyncStatus.targetName ?? getGoogleDrivePath(savedGoogleDriveFileName) : getGoogleDrivePath(savedGoogleDriveFileName),
    }),
    [
      activeProvider, activeSyncStatus.daily, activeSyncStatus.targetName,
      googleDriveAccount,
      googleDriveConnected,
      googleDriveLastSyncAt,
      googleDriveLocalDirty,
      googleDriveRemoteVersion,
      savedGoogleDriveFileName,
    ],
  )

  const oneDriveSummary = {
    connected: oneDrive.hasAuth,
    lastSync: formatSyncTime(oneDrive.lastSyncAt),
    remoteVersion: oneDrive.lastRemoteRev ?? '—',
    dirty: oneDrive.localDirty,
    account: oneDrive.accountEmail ?? oneDrive.accountName ?? '—',
    target: oneDrive.filePath,
  }
  const selectedSummary = selectedSyncProvider === 'onedrive' ? oneDriveSummary : selectedSyncProvider === 'dropbox' ? dropboxSummary : googleDriveSummary
  const selectedTarget = selectedSyncProvider === 'onedrive' ? oneDriveTarget : selectedSyncProvider === 'dropbox' ? dropboxPath : googleFileName
  const selectedTargetDirty =
    selectedSyncProvider === 'onedrive' ? oneDriveTarget.trim() !== oneDrive.filePath : selectedSyncProvider === 'dropbox' ? isDropboxPathDirty : isGoogleFileNameDirty

  const activeMemberForSettingsRole = useMemo(() => {
    if (agentAccess.view.state !== 'enabled') return null
    if (!workspacesReady) return agentAccess.view.profile
    if (agentAccess.view.mode === 'connection') {
      return settingsRole
        ? agentAccess.view.members?.find((member) => member.role === settingsRole)?.profile ?? null
        : null
    }
    if (settingsRole && (resolvedLegacyRole === settingsRole || resolvedLegacyRole === 'ambiguous')) {
      return agentAccess.view.profile
    }
    return null
  }, [agentAccess.view, resolvedLegacyRole, settingsRole, workspacesReady])

  const otherWorkspaceAgentEnabled = useMemo(() => {
    if (!workspacesReady || !settingsRole || agentAccess.view.state !== 'enabled') return false
    if (agentAccess.view.mode !== 'connection') return false
    return Boolean(agentAccess.view.members?.some((member) => member.role !== settingsRole))
  }, [agentAccess.view, settingsRole, workspacesReady])

  const agentAccessHere = !workspacesReady
    ? !fixedWorkspacesEnabled() || agentAccess.view.state !== 'enabled' ||
      agentAccessWorkspaceId() === settingsWorkspaceId
    : Boolean(activeMemberForSettingsRole) || agentAccess.view.state !== 'enabled'
  const agentAccessEnabledHere = workspacesReady
    ? Boolean(activeMemberForSettingsRole)
    : agentAccess.enabled && agentAccessHere
  const agentAccessBoundToSelectedProvider = workspacesReady
    ? Boolean(activeMemberForSettingsRole && activeMemberForSettingsRole.provider === selectedSyncProvider)
    : agentAccessHere &&
      agentAccess.view.state === 'enabled' &&
      agentAccess.view.profile.provider === selectedSyncProvider
  const removeHereActionLabel =
    workspacesReady && settingsRole && otherWorkspaceAgentEnabled
      ? `Remove ${WORKSPACE_LABELS[settingsRole].name} from Agent access`
      : undefined

  const loadProviderStates = async () => {
    await Promise.all([loadOneDriveState(), loadDropboxState(), loadGoogleDriveState()])
  }

  const runWithAgentSafety = async (
    actionLabel: string,
    action: () => Promise<void>,
    requiresDisable = agentAccessEnabledHere,
  ) => {
    let skipped = false
    const useScopedRoleDisable = Boolean(
      workspacesReady &&
        settingsRole &&
        agentAccess.view.state === 'enabled' &&
        agentAccess.view.mode === 'connection',
    )
    const otherRole: AgentAccessWorkspaceRole | null =
      settingsRole === 'personal' ? 'team' : settingsRole === 'team' ? 'personal' : null
    const confirmMessage =
      useScopedRoleDisable && settingsRole && otherRole && otherWorkspaceAgentEnabled
        ? agentAccessRemoveNotebookWarning(
            WORKSPACE_LABELS[settingsRole].name,
            WORKSPACE_LABELS[otherRole].name,
            `This will ${actionLabel}`,
          )
        : agentAccessDisableWarning(`This will ${actionLabel} and disable Agent access`)
    const result = await runWithAgentAccessSafety({
      statusKnown: agentAccess.statusKnown,
      enabled: requiresDisable,
      confirmDisable: () => window.confirm(confirmMessage),
      disable:
        useScopedRoleDisable && settingsRole
          ? () => agentAccess.disableRole(settingsRole)
          : agentAccess.disable,
      // An action that waited for confirmation never runs on another notebook.
      action: async () => {
        if (!isActiveWorkspace(settingsWorkspaceId)) {
          skipped = true
          return
        }
        await action()
      },
    })
    if (skipped) return false
    if (result === 'cancelled') {
      setSyncStatus('No changes were made.')
      return false
    }
    if (result === 'status-unknown') {
      setSyncStatus(`Check Agent access before you ${actionLabel}.`)
      return false
    }
    if (result === 'disable-failed') {
      setSyncStatus(`Agent access must be disabled before you ${actionLabel}.`)
      return false
    }
    return true
  }

  const handleSaveSyncTarget = async () => {
    setSyncStatus(null)
    const blockedReason = claimPrimaryTabForSync()
    if (blockedReason) {
      setSyncStatus(blockedReason)
      return
    }

    if (selectedSyncProvider === 'onedrive') {
      try {
        const nextTarget = validateOneDriveTarget(oneDriveTarget)
        const conflict = await findNotebookTargetConflict('onedrive', nextTarget)
        if (conflict) throw new Error(conflict)
        if (!(await runWithAgentSafety(
          'change the sync target',
          () => oneDrive.updateFilePath(nextTarget),
          agentAccessBoundToSelectedProvider && nextTarget !== oneDrive.filePath,
        ))) return
        setOneDriveTargetDraft(null)
      } catch (error) {
        setSyncStatus(error instanceof Error ? error.message : 'Invalid OneDrive target.')
        return
      }
    } else if (selectedSyncProvider === 'dropbox') {
      const nextPath = dropboxPath.trim() || DEFAULT_DROPBOX_PATH
      const conflict = await findNotebookTargetConflict('dropbox', nextPath)
      if (conflict) {
        setSyncStatus(conflict)
        return
      }
      if (
        !(await runWithAgentSafety(
          'change the sync target',
          async () => {
            await updateFilePath(nextPath)
          },
          agentAccessBoundToSelectedProvider && selectedTargetDirty,
        ))
      ) {
        return
      }
      setDropboxPathDraft(null)
    } else {
      const nextFileName = googleFileName.trim() || DEFAULT_GOOGLE_DRIVE_FILE_NAME
      if (nextFileName.includes('/') || !nextFileName.toLowerCase().endsWith('.md')) {
        setSyncStatus('Google Drive file name must be a Markdown file name without folders.')
        return
      }
      const conflict = await findNotebookTargetConflict('google-drive', nextFileName, settingsWorkspaceId)
      if (conflict) {
        setSyncStatus(conflict)
        return
      }
      if (
        !(await runWithAgentSafety(
          'change the sync target',
          async () => {
            await updateGoogleDriveFileName(nextFileName)
          },
          agentAccessBoundToSelectedProvider && selectedTargetDirty,
        ))
      ) {
        return
      }
      setGoogleDriveFileNameDraft(null)
    }
    await loadProviderStates()
    await loadSyncState()
  }

  const {
    handleConnect,
    handleDisconnect,
    handleActivate,
    handlePull,
    handleForcePull,
    handlePush,
    pullRefused,
    pushBlocked,
  } = useSyncProviderActions({
      provider: selectedSyncProvider,
      activeProvider,
      connected: selectedSummary.connected,
      localDirty: selectedSummary.dirty,
      daily: activeProvider === selectedSyncProvider && activeSyncStatus.daily,
      online,
      setStatus: setSyncStatus,
      loadProviderStates,
      loadSyncState,
      setActiveProvider: setActiveSyncProvider,
      onConnected: async () => {
        await oauthPending.continueAfterEnable()
      },
    })

  const finishAgentUpgrade = async () => {
    const { activeProvider: active, status } = useSyncStore.getState()
    if (!active || active === 'onedrive' || active !== selectedSyncProvider ||
        !status.daily || !status.notebookChannel) return
    if (status.localDirty || !status.offlineReady) throw new Error('Finish syncing your days before moving Agent access.')
    await moveAgentAccessToDailyNotebook(active, status.notebookChannel, settingsRole ?? undefined)
    await agentAccess.load()
  }

  const handleDailyUpgrade = async () => {
    if (activeProvider !== selectedSyncProvider || !online) return
    setSyncStatus(null)
    try {
      const result = await migrateActiveNotebookAndRefresh()
      if (result.status === 'pushed' && result.attention) {
        setSyncStatus(result.attention)
        return
      }
      if (agentAccessBoundToSelectedProvider) await finishAgentUpgrade()
    } catch (error) {
      setSyncStatus(error instanceof Error ? error.message : 'Daily sync upgrade failed. Retry when online.')
    } finally {
      await loadProviderStates()
    }
  }

  const handleAgentUpgrade = async () => {
    try {
      await finishAgentUpgrade()
      setSyncStatus('Agent access now uses the daily notebook.')
    } catch (error) {
      setSyncStatus(error instanceof Error ? error.message : 'Agent access could not be updated.')
    }
  }

  const handleDisconnectWithAgentSafety = async () => {
    if (activeProvider !== selectedSyncProvider && !agentAccessBoundToSelectedProvider) {
      await handleDisconnect()
      return
    }
    await runWithAgentSafety(`disconnect ${selectedSyncProvider}`, handleDisconnect)
  }

  const handleActivateWithAgentSafety = async () => {
    await runWithAgentSafety(
      'switch sync providers',
      handleActivate,
      agentAccessEnabledHere && activeProvider !== selectedSyncProvider,
    )
  }

  const handleConnectWithAgentSafety = async () => {
    if (
      activeProvider !== 'onedrive' &&
      !agentAccessBoundToSelectedProvider &&
      !(selectedSyncProvider === 'onedrive' && agentAccessEnabledHere)
    ) {
      handleConnect()
      return
    }
    const blockedReason = claimPrimaryTabForSync()
    if (blockedReason) {
      setSyncStatus(blockedReason)
      return
    }
    await runWithAgentSafety(`connect ${selectedSyncProvider}`, async () => { handleConnect() })
  }

  const handleEnableAgentAccess = async () => {
    let restoreOwner = () => {}
    if (fixedWorkspacesEnabled()) {
      try {
        restoreOwner = claimAgentAccessWorkspace(settingsWorkspaceId)
      } catch (error) {
        setSyncStatus(error instanceof Error ? error.message : 'Agent access could not be enabled.')
        return
      }
    }
    const dailyFolderId = activeSyncStatus.daily ? activeSyncStatus.notebookChannel ?? undefined : undefined
    const googleFile = googleDriveFileId ?? dailyFolderId
    const oneDriveFolder = activeProvider === 'onedrive' ? oneDrive.notebookFolder : null
    const enabled = selectedSyncProvider === 'dropbox'
      ? await agentAccess.enable({ provider: 'dropbox', path: savedDropboxPath, dailyFolderId }, settingsWorkspaceId)
      : selectedSyncProvider === 'google-drive' && googleFile
        ? await agentAccess.enable({ provider: 'google-drive', fileId: googleFile, dailyFolderId }, settingsWorkspaceId)
        : selectedSyncProvider === 'onedrive' && oneDriveFolder
          ? await agentAccess.enable({ provider: 'onedrive', folder: oneDriveFolder }, settingsWorkspaceId)
          : false
    if (!enabled) {
      restoreOwner()
      return
    }
    await oauthPending.continueAfterEnable()
  }

  // Sync attention belongs to the active provider; only surface it (and the
  // force action it calls for) while that provider's panel is the one shown.
  const selectedAttention = activeProvider === selectedSyncProvider ? syncAttention : null

  // As in the app shell: with workspaces, only an unconnected Team needs
  // setup (Personal may stay on the device), and sync problems name their
  // workspace.
  const setupNotices = getSetupNotices({
    aiNeedsSetup: managedAssistant ? !aitAssistant.expiresAt : !directAssistantReady,
    aiSetup: fixedWorkspacesEnabled() ? (aitAssistant.model && aitAssistantChoice !== 'custom' ? 'onedrive' : undefined) : undefined,
    syncNeedsSetup: activeProvider === null && (!workspacesReady || workspaceView === 'team'),
    dismissed: dismissedSetupNotices,
    syncNotice: workspacesReady ? 'team' : 'default',
  })
  const attentionItems = buildAttentionItems({
    persistFailureMessage,
    syncAttentionMessage: syncAttention?.message
      ? workspacesReady && settingsRole ? `${WORKSPACE_LABELS[settingsRole].name}: ${syncAttention.message}` : syncAttention.message
      : null,
    activeSyncProvider: activeProvider,
    setupNotices,
  })

  const scrollToSection = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  useEffect(() => {
    if (!initialLoadDone) return
    if (skipHashScroll.current) {
      skipHashScroll.current = false
      return
    }
    const sectionId = location.hash.slice(1)
    if (
      sectionId !== 'settings-ai' &&
      sectionId !== 'settings-sync' &&
      sectionId !== 'settings-agent-access' &&
      sectionId !== 'settings-data'
    ) return
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(sectionId)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [initialLoadDone, location.hash, location.key, syncOpenRequest, canEditNotebook])

  const syncBlock = (
    <div id="settings-sync" className="scroll-mt-24 space-y-3">
      <SyncSection
        recommendedProvider={teamNeedsSetup ? null : workspacesReady ? 'onedrive' : 'dropbox'}
        setup={teamNeedsSetup ? <TeamNotebookSetup notebook={teamNotebookDefault()} online={online} /> : undefined}
        isTeamWorkspace={settingsRole === 'team'}
        providers={teamNeedsSetup ? ['dropbox', 'google-drive'] : undefined}
        activeProvider={activeProvider}
        provider={selectedSyncProvider}
        openRequest={syncOpenRequest}
        summaries={{
          onedrive: oneDriveSummary,
          dropbox: dropboxSummary,
          'google-drive': googleDriveSummary,
        }}
        online={online}
        syncPaused={!tabSync.isPrimary}
        attention={selectedAttention?.message ?? null}
        targetDraft={selectedTarget}
        targetDirty={selectedTargetDirty}
        syncBusy={syncing}
        status={syncStatus ?? (selectedSyncProvider === 'onedrive' ? oneDrive.migrationMessage ?? oneDrive.offlineProgress : null)}
        advanced
        daily={activeProvider === selectedSyncProvider && activeSyncStatus.daily}
        onMigrate={selectedSyncProvider === 'onedrive' ? undefined : handleDailyUpgrade}
        onMigrateAgent={activeSyncStatus.daily && agentAccessBoundToSelectedProvider &&
          activeMemberForSettingsRole && !activeMemberForSettingsRole.dailyFolderId ? handleAgentUpgrade : undefined}
        showForcePull={pullRefused || selectedAttention?.operation === 'pull'}
        showForcePush={pushBlocked || selectedAttention?.operation === 'push'}
        onProviderChange={(nextProvider) => {
          setSyncProviderDraft(nextProvider)
          setSyncStatus(null)
        }}
        onConnect={handleConnectWithAgentSafety}
        onDisconnect={handleDisconnectWithAgentSafety}
        onActivate={handleActivateWithAgentSafety}
        onTargetChange={(value) => {
          if (selectedSyncProvider === 'onedrive') setOneDriveTargetDraft(value)
          else if (selectedSyncProvider === 'dropbox') setDropboxPathDraft(value)
          else setGoogleDriveFileNameDraft(value)
        }}
        onSaveTarget={handleSaveSyncTarget}
        onPull={handlePull}
        onForcePull={handleForcePull}
        onPush={handlePush}
        agentAccess={agentAccessHere ? {
          view: agentAccess.view,
          busy: agentAccess.busy,
          online,
          targetReady:
            selectedSyncProvider === 'dropbox'
              ? Boolean(savedDropboxPath.trim())
              : selectedSyncProvider === 'onedrive'
                ? Boolean(oneDrive.notebookFolder)
                : Boolean(googleDriveFileId || activeSyncStatus.daily && activeSyncStatus.notebookChannel),
          statusKnown: agentAccess.statusKnown,
          enabled: agentAccessEnabledHere,
          boundToProvider: agentAccessBoundToSelectedProvider,
          hidePanel: workspacesReady,
          removeActionLabel: removeHereActionLabel,
          onEnable: handleEnableAgentAccess,
          onDisable: disableAgentAccess,
          onRetry: agentAccess.load,
        } : undefined}
      />
    </div>
  )

  return (
    <>
      {(oauthPending.view.state === 'pending' ||
        oauthPending.view.state === 'restart' ||
        oauthPending.view.state === 'error') && (
        <McpOAuthPendingBanner
          view={oauthPending.view}
          onContinue={oauthPending.continueNow}
          onCancel={oauthPending.cancel}
          onRetry={() => {
            void oauthPending.load()
          }}
        />
      )}

      {initialLoadDone &&
        attentionItems.filter((item) =>
          !item.dismissibleSetupNoticeId ||
          (!workspacesReady && tab === (item.settingsSectionId === 'settings-ai' ? 'assistant' : 'workspaces')),
        ).map((item) => (
          <AttentionBanner
            key={item.id}
            item={item}
            onOpen={() => {
              if (item.settingsSectionId === 'settings-sync' && tab === 'workspaces' && (!workspacesReady || canEditNotebook)) {
                openSyncPanel(item.syncProvider ?? activeProvider)
                window.requestAnimationFrame(() => scrollToSection(item.settingsSectionId))
              } else {
                const href = getAttentionSettingsHref(item)
                if (workspacesReady && settingsRole && item.settingsSectionId !== 'settings-ai') {
                  const [route, hash] = href.split('#')
                  navigate(`${route}${route.includes('?') ? '&' : '?'}workspace=${settingsRole}#${hash}`)
                } else {
                  navigate(href)
                }
              }
            }}
            onDismiss={
              item.dismissibleSetupNoticeId
                ? () => {
                    void dismissSetupNotice(item.dismissibleSetupNoticeId!).catch((error) => {
                      console.error('[Setup reminder dismissal failed]', error)
                    })
                  }
                : undefined
            }
          />
        ))}

      {tab === 'workspaces' && (workspacesReady ? (
        <div className="mx-3 sm:mx-0">
          <WorkspacesSection
            role={detailRole}
            refreshKey={`${settingsWorkspaceId}:${syncing}:${activeSyncStatus.lastSyncAt ?? ''}:${activeProvider ?? ''}:${oneDrive.hasAuth}:${dropboxHasAuth}:${googleDriveConnected}`}
            readyToEdit={canEditNotebook}
            onActivate={activateWorkspace}
          >
            {initialLoadDone ? (
              <>
                {syncBlock}
                <NotebookDataSettings workspaceId={settingsWorkspaceId} role={settingsRole} />
                <Link
                  to="/settings#settings-agent-access"
                  className="flex min-h-14 items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-slate-700 shadow-sm hover:bg-slate-50"
                >
                  External agent access <span className="text-xl text-slate-400" aria-hidden="true">›</span>
                </Link>
              </>
            ) : <p role="status" className="text-sm text-slate-500">Loading notebook settings…</p>}
          </WorkspacesSection>
        </div>
      ) : (
        <div className="mx-3 space-y-4 sm:mx-0">
          {syncBlock}
          <NotebookDataSettings workspaceId={settingsWorkspaceId} role={null} />
        </div>
      ))}
    </>
  )
}

// Agent access manages both notebooks and stays mounted when the active
// notebook changes. Sync drafts and data controls reset with their notebook.
export default function Settings() {
  const location = useLocation()
  const navigate = useNavigate()
  const tab = getSettingsTab(location.search, location.hash)
  const requestedRole = new URLSearchParams(location.search).get('workspace')
  const workspaceView = useWorkspaceStore((state) => state.view)
  const detailRole = requestedRole === 'personal' || requestedRole === 'team'
    ? requestedRole
    : workspaceDeepLinks.includes(location.hash) && workspaceView !== 'all' ? workspaceView : null
  const [online, setOnline] = useState(navigator.onLine)
  const [workspaceCandidates, setWorkspaceCandidates] =
    useState<Record<AgentAccessWorkspaceRole, WorkspaceAgentCandidate> | null>(null)
  const [chosenLegacyRole, setChosenLegacyRole] = useState<AgentAccessWorkspaceRole | null>(null)
  const [agentActionStatus, setAgentActionStatus] = useState<string | null>(null)
  const agentAccess = useAgentAccess(online)
  const oauthPending = useMcpOAuthPending(online)
  const workspaceStatus = useWorkspaceStore((state) => state.status)
  const workspaceRegistry = useWorkspaceStore((state) => state.registry)
  const activeId = useWorkspaceStore((state) => state.activeId)
  const workspacesReady = fixedWorkspacesEnabled() && workspaceStatus === 'ready'
  const pageRef = useRef<HTMLDivElement>(null)
  const activeProvider = useSyncStore((state) => state.activeProvider)
  const syncing = useSyncStore((state) => state.syncing)
  const activeSyncStatus = useSyncStore((state) => state.status)
  const oneDrive = useOneDriveStore()
  const dropboxHasAuth = useDropboxStore((state) => state.hasAuth)
  const savedDropboxPath = useDropboxStore((state) => state.filePath) || DEFAULT_DROPBOX_PATH
  const googleDriveConnected = useGoogleDriveStore((state) => state.connected)
  const googleDriveFileId = useGoogleDriveStore((state) => state.fileId)
  const savedGoogleDriveFileName = useGoogleDriveStore((state) => state.fileName) || DEFAULT_GOOGLE_DRIVE_FILE_NAME

  useEffect(() => {
    const handleStatus = () => setOnline(navigator.onLine)
    window.addEventListener('online', handleStatus)
    window.addEventListener('offline', handleStatus)
    return () => {
      window.removeEventListener('online', handleStatus)
      window.removeEventListener('offline', handleStatus)
    }
  }, [])

  useEffect(() => {
    if (!workspacesReady || !workspaceRegistry) return
    let cancelled = false
    void loadWorkspaceAgentCandidates(workspaceRegistry)
      .then((next) => {
        if (!cancelled) setWorkspaceCandidates(next)
      })
      .catch((error) => {
        console.error('[AgentAccess] candidate load failed', { error })
      })
    return () => {
      cancelled = true
    }
  }, [
    workspacesReady,
    workspaceRegistry,
    activeId,
    syncing,
    activeProvider,
    activeSyncStatus.lastSyncAt,
    activeSyncStatus.daily,
    activeSyncStatus.notebookChannel,
    oneDrive.hasAuth,
    oneDrive.notebookFolder,
    oneDrive.filePath,
    dropboxHasAuth,
    savedDropboxPath,
    googleDriveConnected,
    googleDriveFileId,
    savedGoogleDriveFileName,
    agentAccess.view,
  ])

  const resolvedLegacyRole = useMemo(() => {
    if (
      !workspacesReady ||
      !workspaceRegistry ||
      !workspaceCandidates ||
      agentAccess.view.state !== 'enabled' ||
      agentAccess.view.mode === 'connection'
    ) {
      return null
    }
    if (chosenLegacyRole) return chosenLegacyRole
    return resolveLegacyProfileRole(
      agentAccess.view.profile,
      workspaceCandidates,
      workspaceRegistry,
      storedAgentAccessWorkspaceMarker(),
    )
  }, [agentAccess.view, chosenLegacyRole, workspaceCandidates, workspaceRegistry, workspacesReady])

  const handleEnableWorkspaceAgentAccess = async (roles: AgentAccessWorkspaceRole[]) => {
    if (!workspaceCandidates) return
    setAgentActionStatus(null)
    const selections = roles
      .map((role) => {
        const candidate = workspaceCandidates[role]
        return candidate.ready && candidate.enableTarget
          ? { role, workspaceId: candidate.workspaceId, target: candidate.enableTarget }
          : null
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)
    if (!selections.length || selections.length !== roles.length) return
    const enabled = await agentAccess.enableWorkspaces(selections)
    if (enabled) {
      setChosenLegacyRole(null)
      await oauthPending.continueAfterEnable()
    }
  }

  const handleRemoveWorkspaceAgentRole = async (role: AgentAccessWorkspaceRole) => {
    setAgentActionStatus(null)
    const otherRole: AgentAccessWorkspaceRole = role === 'personal' ? 'team' : 'personal'
    const keepsOther =
      agentAccess.view.state === 'enabled' &&
      agentAccess.view.mode === 'connection' &&
      Boolean(agentAccess.view.members?.some((member) => member.role === otherRole))
    const prompt = keepsOther
      ? agentAccessRemoveNotebookWarning(
          WORKSPACE_LABELS[role].name,
          WORKSPACE_LABELS[otherRole].name,
        )
      : agentAccessDisableWarning(`Removing ${WORKSPACE_LABELS[role].name} from Agent access`)
    if (!window.confirm(prompt)) return
    if (agentAccess.view.state === 'enabled' && agentAccess.view.mode === 'connection') {
      await agentAccess.disableRole(role)
    } else {
      await agentAccess.disable()
    }
  }

  const handleDisableAgentAccess = async () => {
    setAgentActionStatus(null)
    await runConfirmedAgentAccessDisable({
      confirmDisable: window.confirm,
      disable: agentAccess.disable,
    })
  }

  const handleMigrateRoleDaily = async (role: AgentAccessWorkspaceRole) => {
    const candidate = workspaceCandidates?.[role]
    if (!candidate || !candidate.provider || candidate.provider === 'onedrive' || !candidate.dailyFolderId) return
    if (candidate.localDirty || !candidate.offlineReady) {
      setAgentActionStatus(`Finish syncing ${candidate.label} before moving Agent access to daily sync.`)
      return
    }
    try {
      await moveAgentAccessToDailyNotebook(candidate.provider, candidate.dailyFolderId, role)
      await agentAccess.load()
      setAgentActionStatus(`${candidate.label} Agent access now uses the daily notebook.`)
    } catch (error) {
      setAgentActionStatus(error instanceof Error ? error.message : 'Agent access could not be updated.')
    }
  }

  return (
    <div ref={pageRef} className="space-y-4">
      <header className="mx-3 pt-2 sm:mx-0">
        <h1 className="text-3xl font-bold tracking-tight text-slate-700">Settings</h1>
        <nav aria-label="Settings" className="mt-2 grid grid-cols-3 border-b border-slate-200">
          {settingsTabs.map((item) => (
            <Link
              key={item}
              replace
              to={item === 'workspaces' ? '/settings' : `/settings?tab=${item}`}
              aria-current={tab === item ? 'page' : undefined}
              className={`-mb-px flex min-h-12 items-center justify-center border-b-[3px] px-1 text-center text-sm font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-500 ${
                tab === item
                  ? 'border-[var(--theme-accent)] text-[var(--theme-accent-muted-text)]'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              {item === 'workspaces' ? workspacesReady ? 'Workspaces' : 'Notebook' : item === 'appearance' ? 'Appearance' : 'Assistant'}
            </Link>
          ))}
        </nav>
      </header>
      <NotebookSettings
        key={`sync:${activeId}`}
        online={online}
        agentAccess={agentAccess}
        oauthPending={oauthPending}
        tab={tab}
        detailRole={detailRole}
        resolvedLegacyRole={resolvedLegacyRole}
        disableAgentAccess={handleDisableAgentAccess}
        pageRef={pageRef}
      />
      {tab === 'assistant' && <LlmSettings />}
      {workspacesReady && (
        <div hidden={tab !== 'assistant'} className="mx-3 sm:mx-0">
          <WorkspaceAgentAccessSection
            view={agentAccess.view}
            actionStatus={agentActionStatus}
            busy={agentAccess.busy}
            online={online}
            advanced
            personalColor={workspaceRegistry?.personalColor ?? 'green'}
            candidates={workspaceCandidates}
            legacyRole={resolvedLegacyRole}
            setupFailure={agentAccess.setupFailure}
            onChooseLegacyRole={setChosenLegacyRole}
            onEnableSelected={handleEnableWorkspaceAgentAccess}
            onRemoveRole={handleRemoveWorkspaceAgentRole}
            onDisableAll={handleDisableAgentAccess}
            onRetryStatus={agentAccess.load}
            onOpenWorkspaceSync={(role) => {
              const provider = workspaceCandidates?.[role]?.provider
              navigate(`/settings?workspace=${role}${provider ? `&syncProvider=${provider}` : ''}#settings-sync`)
            }}
            onMigrateRoleDaily={handleMigrateRoleDaily}
          />
        </div>
      )}
      {tab === 'appearance' && <AppearanceSettings />}
      <SettingsFooter />
    </div>
  )
}

function LlmSettings() {
  const selectProvider = useSettingsStore((state) => state.selectProvider)
  const saveProviderSettings = useSettingsStore((state) => state.saveProviderSettings)
  const saveProviderKey = useSettingsStore((state) => state.saveProviderKey)
  const clearProviderKey = useSettingsStore((state) => state.clearProviderKey)
  const updateAllowWebSearch = useSettingsStore((state) => state.updateAllowWebSearch)
  const updateAiLanguage = useSettingsStore((state) => state.updateAiLanguage)
  const provider = useSettingsStore((state) => state.provider)
  const providerSettings = useSettingsStore((state) => state.providerSettings)
  const llmSecrets = useSettingsStore((state) => state.llmSecrets)
  const aitAssistant = useAitAssistantStore()
  const aitAssistantChoice = useSettingsStore((state) => state.aitAssistantChoice)
  const aitAssistantOptions = useSettingsStore((state) => state.aitAssistantOptions)
  const selectAitAssistant = useSettingsStore((state) => state.selectAitAssistant)
  const saveAitAssistantOptions = useSettingsStore((state) => state.saveAitAssistantOptions)
  const settingsError = useSettingsStore((state) => state.settingsError)
  const allowWebSearch = useSettingsStore((state) => state.allowWebSearch)
  const aiLanguage = useSettingsStore((state) => state.aiLanguage)

  const directAssistantReady = isProviderReady(provider, providerSettings, llmSecrets)
  const managedAssistant = aitAssistantSelected(aitAssistant, aitAssistantChoice, directAssistantReady)
  return (
    <div id="settings-ai" className="mx-3 scroll-mt-2 sm:mx-0 sm:scroll-mt-20">
      <LlmSection
        provider={provider}
        aitAssistant={aitAssistant.model ? {
          defaultModel: aitAssistant.model,
          options: aitAssistantOptions,
          onSaveOptions: saveAitAssistantOptions,
          ready: Boolean(aitAssistant.expiresAt),
          active: managedAssistant,
          onSelect: () => selectAitAssistant('managed'),
        } : undefined}
        providerSettings={providerSettings}
        llmSecrets={llmSecrets}
        aiLanguage={aiLanguage}
        allowWebSearch={allowWebSearch}
        settingsError={settingsError}
        advanced
        groupProviders
        onSelectProvider={selectProvider}
        onSaveProviderSettings={saveProviderSettings}
        onSaveProviderKey={saveProviderKey}
        onClearProviderKey={clearProviderKey}
        onFollowLanguage={() => {
          void updateAiLanguage('follow')
        }}
        onAiLanguageChange={(value) => {
          const nextValue = value.trim()
          void updateAiLanguage(nextValue || 'follow')
        }}
        onAllowWebSearchChange={updateAllowWebSearch}
      />
    </div>
  )
}

function AppearanceSettings() {
  const updateThemePreference = useSettingsStore((state) => state.updateThemePreference)
  const updateWallpaper = useSettingsStore((state) => state.updateWallpaper)
  const updateHighlightInputMode = useSettingsStore((state) => state.updateHighlightInputMode)
  const updateAutocorrection = useSettingsStore((state) => state.updateAutocorrection)
  const updateAnimations = useSettingsStore((state) => state.updateAnimations)
  const updateFontPreset = useSettingsStore((state) => state.updateFontPreset)
  const updateTitleFont = useSettingsStore((state) => state.updateTitleFont)
  const updateBodyFontChoice = useSettingsStore((state) => state.updateBodyFontChoice)
  const themePreference = useSettingsStore((state) => state.themePreference)
  const appIdentity = useSettingsStore((state) => state.appIdentity)
  const updateAppIdentity = useSettingsStore((state) => state.updateAppIdentity)
  const wallpaper = useSettingsStore((state) => state.wallpaper)
  const highlightInputMode = useSettingsStore((state) => state.highlightInputMode)
  const autocorrection = useSettingsStore((state) => state.autocorrection)
  const animations = useSettingsStore((state) => state.animations)
  const fontPreference = useSettingsStore((state) => state.fontPreference)
  const bodyFont = useSettingsStore((state) => state.bodyFont)
  const monospaceFont = useSettingsStore((state) => state.monospaceFont)
  const titleFont = useSettingsStore((state) => state.titleFont)
  const fontPreset = getFontPreset(fontPreference, bodyFont, monospaceFont, titleFont)
  const bodyFontChoice = getBodyFontChoice(fontPreference, monospaceFont)

  return (
    <div className="mx-3 sm:mx-0">
      <AppearanceSection
        advanced
        themePreference={themePreference}
        appIdentity={appIdentity}
        onAppIdentityChange={updateAppIdentity}
        wallpaper={wallpaper}
        highlightInputMode={highlightInputMode}
        autocorrection={autocorrection}
        animations={animations}
        fontPreset={fontPreset}
        titleFont={titleFont}
        bodyFontChoice={bodyFontChoice}
        onThemePreferenceChange={(value) => {
          void updateThemePreference(value)
        }}
        onWallpaperChange={(value) => {
          void updateWallpaper(value)
        }}
        onHighlightInputModeChange={(enabled) => {
          void updateHighlightInputMode(enabled)
        }}
        onAutocorrectionChange={(enabled) => {
          void updateAutocorrection(enabled)
        }}
        onAnimationsChange={(enabled) => {
          void updateAnimations(enabled)
        }}
        onFontPresetChange={(value) => {
          void updateFontPreset(value)
        }}
        onTitleFontChange={(value) => {
          void updateTitleFont(value)
        }}
        onBodyFontChoiceChange={(value) => {
          void updateBodyFontChoice(value)
        }}
      />
    </div>
  )
}

function NotebookDataSettings({ workspaceId: settingsWorkspaceId, role }: {
  workspaceId: string
  role: AgentAccessWorkspaceRole | null
}) {
  const [importStatus, setImportStatus] = useState<string | null>(null)
  const loadTimeline = useDaysStore((state) => state.loadTimeline)
  const oneDrive = useOneDriveStore()
  const dropboxFilePath = useDropboxStore((state) => state.filePath)
  const dropboxHasAuth = useDropboxStore((state) => state.hasAuth)
  const loadDropboxState = useDropboxStore((state) => state.loadState)
  const googleDriveConnected = useGoogleDriveStore((state) => state.connected)
  const googleDriveFolderId = useGoogleDriveStore((state) => state.folderId)
  const googleDriveFileName = useGoogleDriveStore((state) => state.fileName)
  const loadGoogleDriveState = useGoogleDriveStore((state) => state.loadState)
  const activeProvider = useSyncStore((state) => state.activeProvider)
  const activeSyncStatus = useSyncStore((state) => state.status)
  const loadSyncState = useSyncStore((state) => state.loadState)
  const savedDropboxPath = dropboxFilePath || DEFAULT_DROPBOX_PATH
  const savedGoogleDriveFileName = googleDriveFileName || DEFAULT_GOOGLE_DRIVE_FILE_NAME
  const cloudHistory: CloudVersionHistory | null =
    activeProvider === 'onedrive' && oneDrive.hasAuth
      ? { provider: 'onedrive', fileName: 'shared notebook folder', url: 'https://onedrive.live.com/' }
      : activeProvider === 'dropbox' && dropboxHasAuth
      ? {
          provider: 'dropbox',
          fileName: savedDropboxPath.split('/').pop() || DEFAULT_DROPBOX_PATH.slice(1),
          url: 'https://www.dropbox.com/home',
        }
      : activeProvider === 'google-drive' && googleDriveConnected
        ? {
            provider: 'google-drive',
            fileName: savedGoogleDriveFileName,
            url: googleDriveFolderId
              ? `https://drive.google.com/drive/folders/${googleDriveFolderId}`
              : 'https://drive.google.com/drive/my-drive',
          }
        : null

  const handleImport = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    // Team notes are shared, so an unconnected, empty Team notebook takes none.
    try {
      await assertWorkspaceTakesNotes(settingsWorkspaceId)
    } catch {
      setImportStatus('Connect the Team notebook before importing notes into it.')
      event.target.value = ''
      return
    }
    // The file goes to the notebook shown when it was chosen.
    const workspace = getWorkspaceStorage(settingsWorkspaceId)
    const blockedReason = claimPrimaryTabForSync()
    if (blockedReason) {
      setImportStatus(blockedReason)
      event.target.value = ''
      return
    }

    const content = await file.text()
    try {
      const result = await workspace.importer.importMarkdownToDb(content)
      if (!isActiveWorkspace(workspace.id)) return
      await loadTimeline()
      const warningText = result.warnings.length ? ` Warnings: ${result.warnings.join(' ')}` : ''
      setImportStatus(`Imported ${result.imported} day(s).${warningText}`)
    } catch (error) {
      setImportStatus(error instanceof Error ? error.message : 'Import failed.')
    }
    event.target.value = ''
  }

  const exportFileName = activeProvider === 'onedrive' || activeSyncStatus.targetName?.startsWith('https://')
    ? 'rivolo-notes.md'
    : (activeSyncStatus.targetName || savedDropboxPath).split('/').pop() || 'inbox.md'

  const handleExport = async () => {
    const content = await getWorkspaceStorage(settingsWorkspaceId).importer.exportMarkdownFromDb()
    await shareOrDownload(exportFileName, content)
  }

  return (
    <div id="settings-data" className="scroll-mt-24">
      <DataSection
        exportFileName={exportFileName}
        importStatus={importStatus}
        onImport={handleImport}
        onExport={handleExport}
        cloudHistory={cloudHistory}
        targetName={role ? WORKSPACE_LABELS[role].name : null}
        onRestored={async () => {
          await loadTimeline()
          await Promise.all([oneDrive.loadState(), loadDropboxState(), loadGoogleDriveState()])
          await loadSyncState()
        }}
      />
    </div>
  )
}

function SettingsFooter() {
  const appIdentity = useSettingsStore((state) => state.appIdentity)
  const deploymentIdentity = fixedWorkspacesEnabled() ? 'ait' : appIdentity
  return (
    <p className="text-center text-xs text-slate-400">
      {appIdentities[deploymentIdentity].name} v{__APP_VERSION__} •{' '}
      <Link to="/privacy" className="underline hover:text-slate-600">
        Privacy Policy
      </Link>{' '}
      •{' '}
      <a
        href={appIdentities[deploymentIdentity].source}
        target="_blank"
        rel="noreferrer"
        className="underline hover:text-slate-600"
      >
        Open source
      </a>{' '}
      • {deploymentIdentity === 'ait' ? 'Original by' : 'Made by'}{' '}
      <a
        href="https://diegobit.com"
        target="_blank"
        rel="noreferrer"
        className="underline hover:text-slate-600"
      >
        diegobit
      </a>
    </p>
  )
}
