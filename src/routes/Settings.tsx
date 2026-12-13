import { moveAgentAccessToDailyNotebook, type AgentAccessWorkspaceRole } from '../lib/agentAccess'
import { migrateActiveNotebookAndRefresh, runSyncTargetChange } from '../store/syncActions'
import { followWorkspace, resyncHiddenNotebook } from '../store/workspaceRelays'
import { useSyncPanelNavigation } from './settings/useSyncPanelNavigation'
import { NOTEBOOK_PROGRESS_EVENTS, readNotebookSyncView, useNotebookSyncView, type NotebookSyncView } from './settings/useNotebookSyncView'
import { updateOneDriveTarget, useOneDriveStore } from '../store/useOneDriveStore'
import { validateOneDriveTarget } from '../lib/oneDrive'
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react'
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
  getWorkspaceProviders,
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
import { updateDropboxTarget, useDropboxStore } from '../store/useDropboxStore'
import { updateGoogleDriveTarget, useGoogleDriveStore } from '../store/useGoogleDriveStore'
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
  return settingsTabs.find((tab) => tab === requested) ??
    (params.has('mcp_oauth') && fixedWorkspacesEnabled() ? 'assistant' : 'workspaces')
}

// Banners for the whole page. Sync problems and setup reminders describe the
// notebook the Timeline shows, whichever notebook Settings has selected.
function SettingsNotices({ tab, ready, oauthPending }: {
  tab: SettingsTab
  ready: boolean
  oauthPending: ReturnType<typeof useMcpOAuthPending>
}) {
  const navigate = useNavigate()
  const dismissSetupNotice = useSettingsStore((state) => state.dismissSetupNotice)
  const provider = useSettingsStore((state) => state.provider)
  const providerSettings = useSettingsStore((state) => state.providerSettings)
  const llmSecrets = useSettingsStore((state) => state.llmSecrets)
  const aitAssistant = useAitAssistantStore()
  const aitAssistantChoice = useSettingsStore((state) => state.aitAssistantChoice)
  const dismissedSetupNotices = useSettingsStore((state) => state.dismissedSetupNotices)
  const directAssistantReady = isProviderReady(provider, providerSettings, llmSecrets)
  const managedAssistant = aitAssistantSelected(aitAssistant, aitAssistantChoice, directAssistantReady)
  const activeProvider = useSyncStore((state) => state.activeProvider)
  const syncAttention = useSyncStore((state) => state.syncAttention)
  const syncConnected = useSyncStore((state) => state.status.connected)
  const persistFailureMessage = useDatabasePersistFailure()
  const workspaceStatus = useWorkspaceStore((state) => state.status)
  const workspaceView = useWorkspaceStore((state) => state.view)
  const workspaceRegistry = useWorkspaceStore((state) => state.registry)
  const activeId = useWorkspaceStore((state) => state.activeId)
  const workspacesReady = fixedWorkspacesEnabled() && workspaceStatus === 'ready'
  const shownRole = workspaceRoleOf(workspaceRegistry, activeId)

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
      ? workspacesReady && shownRole ? `${WORKSPACE_LABELS[shownRole].name}: ${syncAttention.message}` : syncAttention.message
      : null,
    activeSyncProvider: activeProvider,
    syncConnected,
    workspaceName: workspacesReady && shownRole ? WORKSPACE_LABELS[shownRole].name : null,
    setupNotices,
  })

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

      {ready &&
        attentionItems.filter((item) =>
          !item.dismissibleSetupNoticeId ||
          (!workspacesReady && tab === (item.settingsSectionId === 'settings-ai' ? 'assistant' : 'workspaces')),
        ).map((item) => (
          <AttentionBanner
            key={item.id}
            item={item}
            onOpen={() => {
              // Opens the shown notebook's sync or data, selecting it in
              // Settings; the Timeline stays as it is.
              const href = getAttentionSettingsHref(item)
              if (workspacesReady && shownRole && item.settingsSectionId !== 'settings-ai') {
                const [route, hash] = href.split('#')
                navigate(`${route}${route.includes('?') ? '&' : '?'}workspace=${shownRole}#${hash}`, { replace: true })
              } else {
                navigate(href, { replace: true })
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
    </>
  )
}

type NotebookSettingsProps = {
  // The notebook these controls read and change, named by ID. It may be one
  // the Timeline does not show.
  workspaceId: string
  online: boolean
  agentAccess: ReturnType<typeof useAgentAccess>
  oauthPending: ReturnType<typeof useMcpOAuthPending>
  resolvedLegacyRole: LegacyProfileRoleResolution | null
  disableAgentAccess: () => Promise<void>
  onChanged: () => void
}

// Cloud sync and Data for one notebook. Settings remounts it for another
// notebook, so drafts and statuses never carry over.
function NotebookSettings(props: NotebookSettingsProps) {
  const { view, refresh } = useNotebookSyncView(props.workspaceId, props.onChanged)
  if (!view) return <p role="status" className="text-sm text-slate-500">Loading notebook settings…</p>
  return <LoadedNotebookSettings {...props} notebook={view} refresh={refresh} />
}

function LoadedNotebookSettings({
  workspaceId: settingsWorkspaceId,
  online,
  agentAccess,
  oauthPending,
  resolvedLegacyRole,
  disableAgentAccess,
  notebook,
  refresh,
}: NotebookSettingsProps & { notebook: NotebookSyncView; refresh: () => Promise<void> }) {
  const location = useLocation()
  const { oneDrive, dropbox, googleDrive, activeProvider, status: activeSyncStatus } = notebook
  const [oneDriveTargetDraft, setOneDriveTargetDraft] = useState<string | null>(null)
  const oneDriveTarget = oneDriveTargetDraft ?? oneDrive.filePath
  // Only the shown notebook drives the Timeline's sync indicator and
  // attention; another notebook reports its own runs here.
  const shown = useWorkspaceStore((state) => state.activeId === settingsWorkspaceId)
  const shownSyncing = useSyncStore((state) => state.syncing)
  const shownAttention = useSyncStore((state) => state.syncAttention)
  const syncAttention = shown ? shownAttention : null
  const [running, setRunning] = useState(false)
  const syncing = (shown && shownSyncing) || running
  const tabSync = useTabSyncState()

  const [syncStatus, setSyncStatus] = useState<string | null>(null)
  const [dropboxPathDraft, setDropboxPathDraft] = useState<string | null>(null)
  const [googleDriveFileNameDraft, setGoogleDriveFileNameDraft] = useState<string | null>(null)
  const workspaceStatus = useWorkspaceStore((state) => state.status)
  const workspaceRegistry = useWorkspaceStore((state) => state.registry)
  const workspacesReady = fixedWorkspacesEnabled() && workspaceStatus === 'ready'
  const settingsRole = workspaceRoleOf(workspaceRegistry, settingsWorkspaceId)

  const { provider: selectedSyncProvider, selectProvider: setSyncProviderDraft, openRequest: syncOpenRequest } =
    useSyncPanelNavigation(activeProvider, true, workspacesReady ? 'onedrive' : 'dropbox')
  // Team connects before it takes notes, whichever notebook the Timeline shows.
  const teamNeedsSetup = workspacesReady && settingsRole === 'team' && !activeProvider

  const savedDropboxPath = dropbox.filePath || DEFAULT_DROPBOX_PATH
  const dropboxPath = dropboxPathDraft ?? savedDropboxPath
  const isDropboxPathDirty = dropboxPath.trim() !== savedDropboxPath
  const savedGoogleDriveFileName = googleDrive.fileName || DEFAULT_GOOGLE_DRIVE_FILE_NAME
  const googleFileName = googleDriveFileNameDraft ?? savedGoogleDriveFileName
  const isGoogleFileNameDirty = googleFileName.trim() !== savedGoogleDriveFileName

  useEffect(() => {
    if (selectedSyncProvider !== 'google-drive') return
    void prepareGoogleDriveAuth().catch(() => undefined)
  }, [selectedSyncProvider])

  const accountLabel = (name: string | null, email: string | null) =>
    name && email ? `${name} · ${email}` : email ?? name ?? '—'

  const dropboxSummary = {
    connected: dropbox.hasAuth,
    lastSync: formatSyncTime(dropbox.lastSyncAt),
    remoteVersion: dropbox.lastRemoteRev ?? '—',
    dirty: dropbox.localDirty,
    account: accountLabel(dropbox.accountName, dropbox.accountEmail),
    target: activeProvider === 'dropbox' && activeSyncStatus.daily ? activeSyncStatus.targetName ?? savedDropboxPath : savedDropboxPath,
  }

  const googleDriveSummary = {
    connected: googleDrive.connected,
    lastSync: formatSyncTime(googleDrive.lastSyncAt),
    remoteVersion: googleDrive.lastRemoteVersion ?? '—',
    dirty: googleDrive.localDirty,
    account: accountLabel(googleDrive.accountName, googleDrive.accountEmail),
    target: activeProvider === 'google-drive' && activeSyncStatus.daily ? activeSyncStatus.targetName ?? getGoogleDrivePath(savedGoogleDriveFileName) : getGoogleDrivePath(savedGoogleDriveFileName),
  }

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

  const runWithAgentSafety = async (
    actionLabel: string,
    action: () => Promise<void>,
    requiresDisable = agentAccessEnabledHere,
  ) => {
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
    // The action names this notebook by ID, so it runs on it even if the
    // selection or the Timeline changed while Agent access was disabled.
    const result = await runWithAgentAccessSafety({
      statusKnown: agentAccess.statusKnown,
      enabled: requiresDisable,
      confirmDisable: () => window.confirm(confirmMessage),
      disable:
        useScopedRoleDisable && settingsRole
          ? () => agentAccess.disableRole(settingsRole)
          : agentAccess.disable,
      action,
    })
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
        const conflict = await findNotebookTargetConflict('onedrive', nextTarget, settingsWorkspaceId)
        if (conflict) throw new Error(conflict)
        if (!(await runWithAgentSafety(
          'change the sync target',
          () => runSyncTargetChange(() => updateOneDriveTarget(settingsWorkspaceId, nextTarget)),
          agentAccessBoundToSelectedProvider && nextTarget !== oneDrive.filePath,
        ))) return
        setOneDriveTargetDraft(null)
      } catch (error) {
        setSyncStatus(error instanceof Error ? error.message : 'Invalid OneDrive target.')
        return
      }
    } else if (selectedSyncProvider === 'dropbox') {
      const nextPath = dropboxPath.trim() || DEFAULT_DROPBOX_PATH
      const conflict = await findNotebookTargetConflict('dropbox', nextPath, settingsWorkspaceId)
      if (conflict) {
        setSyncStatus(conflict)
        return
      }
      if (
        !(await runWithAgentSafety(
          'change the sync target',
          () => runSyncTargetChange(() => updateDropboxTarget(settingsWorkspaceId, nextPath)),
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
          () => runSyncTargetChange(() => updateGoogleDriveTarget(settingsWorkspaceId, nextFileName)),
          agentAccessBoundToSelectedProvider && selectedTargetDirty,
        ))
      ) {
        return
      }
      setGoogleDriveFileNameDraft(null)
    }
    await refresh()
    resyncInBackground()
  }

  // A notebook the Timeline does not show syncs its new binding in the
  // background; the shown one does through its own auto-sync.
  const resyncInBackground = () => {
    void resyncHiddenNotebook(settingsWorkspaceId).then(refresh, (error: unknown) => {
      console.error('[Settings] background sync failed', { workspaceId: settingsWorkspaceId, error })
    })
  }

  const setActiveProvider = async (providerId: typeof activeProvider) => {
    await getWorkspaceProviders(settingsWorkspaceId).sync.setActiveProviderId(providerId)
    await refresh()
    resyncInBackground()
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
      workspaceId: settingsWorkspaceId,
      provider: selectedSyncProvider,
      activeProvider,
      connected: selectedSummary.connected,
      localDirty: selectedSummary.dirty,
      daily: activeProvider === selectedSyncProvider && activeSyncStatus.daily,
      online,
      setStatus: setSyncStatus,
      loadProviderStates: refresh,
      loadSyncState: refresh,
      setActiveProvider,
      onConnected: async () => {
        resyncInBackground()
        await oauthPending.continueAfterEnable()
      },
    })

  // Runs for a notebook the Timeline does not show have no header indicator;
  // this keeps its buttons busy while they run.
  const whileRunning = (action: () => Promise<void>) => async () => {
    setRunning(true)
    try {
      await action()
    } finally {
      setRunning(false)
    }
  }

  const finishAgentUpgrade = async () => {
    const { activeProvider: active, status } = await readNotebookSyncView(settingsWorkspaceId)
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
      const result = await migrateActiveNotebookAndRefresh({
        workspaceId: settingsWorkspaceId,
        quiet: !isActiveWorkspace(settingsWorkspaceId),
      })
      if (result.status === 'pushed' && result.attention) {
        setSyncStatus(result.attention)
        return
      }
      if (agentAccessBoundToSelectedProvider) await finishAgentUpgrade()
    } catch (error) {
      setSyncStatus(error instanceof Error ? error.message : 'Daily sync upgrade failed. Retry when online.')
    } finally {
      if (!isActiveWorkspace(settingsWorkspaceId)) await followWorkspace(settingsWorkspaceId)
      await refresh()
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
    } else if (!(await runWithAgentSafety(`disconnect ${selectedSyncProvider}`, handleDisconnect))) {
      return
    }
    resyncInBackground()
  }

  const handleActivateWithAgentSafety = async () => {
    await runWithAgentSafety(
      'switch sync providers',
      handleActivate,
      agentAccessEnabledHere && activeProvider !== selectedSyncProvider,
    )
  }

  const handleConnectWithAgentSafety = async () => {
    if (selectedSyncProvider === 'onedrive') {
      try {
        const conflict = await findNotebookTargetConflict('onedrive', oneDrive.filePath, settingsWorkspaceId)
        if (conflict) throw new Error(conflict)
      } catch (error) {
        setSyncStatus(error instanceof Error ? error.message : 'Could not verify the OneDrive folder.')
        return
      }
    }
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
    const googleFile = googleDrive.fileId ?? dailyFolderId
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

  // Sync attention belongs to the active provider of the shown notebook; only
  // surface it (and the force action it calls for) while that provider's
  // panel is the one shown.
  const selectedAttention = activeProvider === selectedSyncProvider ? syncAttention : null

  // Deep links to this notebook's sections land once its controls exist.
  useEffect(() => {
    const sectionId = location.hash.slice(1)
    if (sectionId !== 'settings-sync' && sectionId !== 'settings-data') return
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(sectionId)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [location.hash, location.key, syncOpenRequest])

  return (
    <>
      <div id="settings-sync" className="scroll-mt-24 space-y-3">
        <SyncSection
          recommendedProvider={teamNeedsSetup ? null : workspacesReady ? 'onedrive' : 'dropbox'}
          setup={teamNeedsSetup ? <TeamNotebookSetup workspaceId={settingsWorkspaceId} notebook={teamNotebookDefault()} online={online} /> : undefined}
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
          onMigrate={selectedSyncProvider === 'onedrive' ? undefined : whileRunning(handleDailyUpgrade)}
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
          onSaveTarget={whileRunning(async () => {
            try {
              await handleSaveSyncTarget()
            } catch (error) {
              setSyncStatus(error instanceof Error ? error.message : 'Could not save the sync target.')
            }
          })}
          onPull={whileRunning(handlePull)}
          onForcePull={whileRunning(handleForcePull)}
          onPush={(force?: boolean) => whileRunning(() => handlePush(force))()}
          agentAccess={agentAccessHere ? {
            view: agentAccess.view,
            busy: agentAccess.busy,
            online,
            targetReady:
              selectedSyncProvider === 'dropbox'
                ? Boolean(savedDropboxPath.trim())
                : selectedSyncProvider === 'onedrive'
                  ? Boolean(oneDrive.notebookFolder)
                  : Boolean(googleDrive.fileId || activeSyncStatus.daily && activeSyncStatus.notebookChannel),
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
      <NotebookDataSettings workspaceId={settingsWorkspaceId} role={workspacesReady ? settingsRole : null} notebook={notebook} refresh={refresh} />
    </>
  )
}

// Agent access manages both notebooks and stays mounted when the selection
// or the Timeline changes. Sync drafts and data controls reset with their
// notebook.
export default function Settings() {
  const location = useLocation()
  const navigate = useNavigate()
  const tab = getSettingsTab(location.search, location.hash)
  const requestedRole = new URLSearchParams(location.search).get('workspace')
  const workspaceView = useWorkspaceStore((state) => state.view)
  const detailRole = requestedRole === 'personal' || requestedRole === 'team'
    ? requestedRole
    : workspaceView !== 'all' ? workspaceView : null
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
  // The notebook Settings edits: the selected one with workspaces, the only
  // one otherwise. It need not be the one the Timeline shows.
  const settingsWorkspaceId = workspacesReady
    ? detailRole && workspaceRegistry ? workspaceIdForRole(workspaceRegistry, detailRole) : null
    : activeId
  // Each reload of the edited notebook refreshes the workspace rows' summaries.
  const [notebookVersion, notebookChanged] = useReducer((version: number) => version + 1, 0)
  const onNotebookChanged = useCallback(() => notebookChanged(), [])
  const pageRef = useRef<HTMLDivElement>(null)
  const [initialLoadDone, setInitialLoadDone] = useState(false)
  const loadSettings = useSettingsStore((state) => state.loadSettings)
  const activeProvider = useSyncStore((state) => state.activeProvider)
  const loadSyncState = useSyncStore((state) => state.loadState)
  const syncing = useSyncStore((state) => state.syncing)
  const activeSyncStatus = useSyncStore((state) => state.status)
  const oneDrive = useOneDriveStore()
  const loadOneDriveState = oneDrive.loadState
  const dropboxHasAuth = useDropboxStore((state) => state.hasAuth)
  const loadDropboxState = useDropboxStore((state) => state.loadState)
  const savedDropboxPath = useDropboxStore((state) => state.filePath) || DEFAULT_DROPBOX_PATH
  const googleDriveConnected = useGoogleDriveStore((state) => state.connected)
  const googleDriveFileId = useGoogleDriveStore((state) => state.fileId)
  const loadGoogleDriveState = useGoogleDriveStore((state) => state.loadState)
  const savedGoogleDriveFileName = useGoogleDriveStore((state) => state.fileName) || DEFAULT_GOOGLE_DRIVE_FILE_NAME

  useEffect(() => {
    window.scrollTo(0, 0)
  }, [])

  // The visible stores describe the Timeline's notebook for the banners and
  // the app shell.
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
    const refreshOneDrive = () => { void loadOneDriveState().catch(() => undefined) }
    window.addEventListener('rivolo:onedrive-progress', refreshOneDrive)
    return () => window.removeEventListener('rivolo:onedrive-progress', refreshOneDrive)
  }, [loadOneDriveState])

  // A notebook the Timeline does not show syncs quietly; its progress still
  // refreshes the workspace rows and Agent access readiness.
  useEffect(() => {
    let timer: number | undefined
    const changed = () => {
      window.clearTimeout(timer)
      timer = window.setTimeout(notebookChanged, 300)
    }
    for (const event of NOTEBOOK_PROGRESS_EVENTS) window.addEventListener(event, changed)
    return () => {
      window.clearTimeout(timer)
      for (const event of NOTEBOOK_PROGRESS_EVENTS) window.removeEventListener(event, changed)
    }
  }, [])

  useEffect(() => {
    if (!initialLoadDone) return
    const sectionId = location.hash.slice(1)
    if (sectionId !== 'settings-ai' && sectionId !== 'settings-agent-access') return
    const frame = window.requestAnimationFrame(() => {
      document.getElementById(sectionId)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [initialLoadDone, location.hash, location.key])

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
    notebookVersion,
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
    <div ref={pageRef} className="w-full space-y-4">
      {/* A centred masthead; the tabs read as page navigation (text and an
          underline), so they never look like the capsule controls below. */}
      <header className="mx-4 pt-2 text-center sm:mx-0">
        <h1 className="settings-masthead sm:text-[2rem]">Settings</h1>
        <nav aria-label="Settings" className="mx-auto mt-2 grid max-w-sm grid-cols-3 gap-1 border-b border-[var(--theme-border)]">
          {settingsTabs.map((item) => (
            <Link
              key={item}
              replace
              to={item === 'workspaces' ? '/settings' : `/settings?tab=${item}`}
              aria-current={tab === item ? 'page' : undefined}
              className="settings-tab group flex min-h-11 items-center justify-center px-0.5 text-center text-[13px] font-semibold sm:text-sm outline-none"
            >
              {/* The focus ring hugs the label, clear of the active underline. */}
              <span className="rounded-md px-1.5 py-1 group-focus-visible:ring-2 group-focus-visible:ring-[var(--theme-accent-text)]">
                {item === 'workspaces' ? workspacesReady ? 'Workspaces' : 'Notebook' : item === 'appearance' ? 'Appearance' : 'Assistant'}
              </span>
            </Link>
          ))}
        </nav>
      </header>
      <SettingsNotices tab={tab} ready={initialLoadDone} oauthPending={oauthPending} />
      {tab === 'workspaces' && (() => {
        const notebookSettings = settingsWorkspaceId && (
          <NotebookSettings
            key={settingsWorkspaceId}
            workspaceId={settingsWorkspaceId}
            online={online}
            agentAccess={agentAccess}
            oauthPending={oauthPending}
            resolvedLegacyRole={resolvedLegacyRole}
            disableAgentAccess={handleDisableAgentAccess}
            onChanged={onNotebookChanged}
          />
        )
        return workspacesReady ? (
          <WorkspacesSection
            role={detailRole}
            refreshKey={`${notebookVersion}:${activeId}:${syncing}:${activeSyncStatus.lastSyncAt ?? ''}:${activeProvider ?? ''}`}
          >
            {notebookSettings}
          </WorkspacesSection>
        ) : <div className="space-y-4">{notebookSettings}</div>
      })()}
      {tab === 'assistant' && <LlmSettings />}
      {workspacesReady && (
        <div hidden={tab !== 'assistant'}>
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
    <div id="settings-ai" className="scroll-mt-2 sm:scroll-mt-20">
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
  const updateAutocorrection = useSettingsStore((state) => state.updateAutocorrection)
  const updateAnimations = useSettingsStore((state) => state.updateAnimations)
  const updateFontPreset = useSettingsStore((state) => state.updateFontPreset)
  const updateTitleFont = useSettingsStore((state) => state.updateTitleFont)
  const updateBodyFontChoice = useSettingsStore((state) => state.updateBodyFontChoice)
  const themePreference = useSettingsStore((state) => state.themePreference)
  const appIdentity = useSettingsStore((state) => state.appIdentity)
  const updateAppIdentity = useSettingsStore((state) => state.updateAppIdentity)
  const wallpaper = useSettingsStore((state) => state.wallpaper)
  const autocorrection = useSettingsStore((state) => state.autocorrection)
  const animations = useSettingsStore((state) => state.animations)
  const fontPreference = useSettingsStore((state) => state.fontPreference)
  const bodyFont = useSettingsStore((state) => state.bodyFont)
  const monospaceFont = useSettingsStore((state) => state.monospaceFont)
  const titleFont = useSettingsStore((state) => state.titleFont)
  const fontPreset = getFontPreset(fontPreference, bodyFont, monospaceFont, titleFont)
  const bodyFontChoice = getBodyFontChoice(fontPreference, monospaceFont)

  return (
    <div>
      <AppearanceSection
        advanced
        themePreference={themePreference}
        appIdentity={appIdentity}
        onAppIdentityChange={updateAppIdentity}
        wallpaper={wallpaper}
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

function NotebookDataSettings({ workspaceId: settingsWorkspaceId, role, notebook, refresh }: {
  workspaceId: string
  role: AgentAccessWorkspaceRole | null
  notebook: NotebookSyncView
  refresh: () => Promise<void>
}) {
  const [importStatus, setImportStatus] = useState<string | null>(null)
  const loadTimeline = useDaysStore((state) => state.loadTimeline)
  const { oneDrive, dropbox, googleDrive, activeProvider, status: activeSyncStatus } = notebook
  const savedDropboxPath = dropbox.filePath || DEFAULT_DROPBOX_PATH
  const savedGoogleDriveFileName = googleDrive.fileName || DEFAULT_GOOGLE_DRIVE_FILE_NAME
  const cloudHistory: CloudVersionHistory | null =
    activeProvider === 'onedrive' && oneDrive.hasAuth
      ? { provider: 'onedrive', fileName: 'shared notebook folder', url: 'https://onedrive.live.com/' }
      : activeProvider === 'dropbox' && dropbox.hasAuth
      ? {
          provider: 'dropbox',
          fileName: savedDropboxPath.split('/').pop() || DEFAULT_DROPBOX_PATH.slice(1),
          url: 'https://www.dropbox.com/home',
        }
      : activeProvider === 'google-drive' && googleDrive.connected
        ? {
            provider: 'google-drive',
            fileName: savedGoogleDriveFileName,
            url: googleDrive.folderId
              ? `https://drive.google.com/drive/folders/${googleDrive.folderId}`
              : 'https://drive.google.com/drive/my-drive',
          }
        : null

  // The Timeline reloads only when it shows the notebook that changed.
  const reloadShownTimeline = async () => {
    if (isActiveWorkspace(settingsWorkspaceId)) await loadTimeline()
  }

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
    // The file goes to this notebook by its ID, whichever one the Timeline shows.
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
      await reloadShownTimeline()
      await refresh()
      const warningText = result.warnings.length ? ` Warnings: ${result.warnings.join(' ')}` : ''
      setImportStatus(`Imported ${result.imported} day(s).${warningText}`)
    } catch (error) {
      setImportStatus(error instanceof Error ? error.message : 'Import failed.')
    }
    event.target.value = ''
  }

  const exportFileName = (role === 'team' && !activeProvider) || activeProvider === 'onedrive' || activeSyncStatus.targetName?.startsWith('https://')
    ? 'rivolo-notes.md'
    : (activeSyncStatus.targetName || savedDropboxPath).split('/').pop() || 'inbox.md'

  const handleExport = async () => {
    const content = await getWorkspaceStorage(settingsWorkspaceId).importer.exportMarkdownFromDb()
    await shareOrDownload(exportFileName, content)
  }

  return (
    <div id="settings-data" className="scroll-mt-24">
      <DataSection
        workspaceId={settingsWorkspaceId}
        exportFileName={exportFileName}
        importStatus={importStatus}
        onImport={handleImport}
        onExport={handleExport}
        cloudHistory={cloudHistory}
        targetName={role ? WORKSPACE_LABELS[role].name : null}
        onRestored={async () => {
          await reloadShownTimeline()
          await refresh()
        }}
      />
    </div>
  )
}

function SettingsFooter() {
  const appIdentity = useSettingsStore((state) => state.appIdentity)
  const deploymentIdentity = fixedWorkspacesEnabled() ? 'ait' : appIdentity
  return (
    <p className="mx-4 text-center text-xs text-slate-500 sm:mx-0">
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
