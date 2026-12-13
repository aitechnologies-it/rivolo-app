import type { SetupNotice, SetupNoticeId } from './setupAttention'
import { SYNC_PROVIDER_LABELS, type SyncProviderId } from './syncState'

export type AttentionItem = {
  id: string
  title: string
  description: string
  settingsSectionId: 'settings-ai' | 'settings-sync' | 'settings-data'
  dismissibleSetupNoticeId?: SetupNoticeId
  syncProvider?: SyncProviderId
  // The notebook it belongs to. All shows both notebooks, so Settings needs
  // it to open the right one.
  workspaceRole?: 'personal' | 'team'
}

export const getAttentionSettingsHref = (item: AttentionItem) => {
  const params = new URLSearchParams()
  if (item.syncProvider) params.set('syncProvider', item.syncProvider)
  if (item.workspaceRole) params.set('workspace', item.workspaceRole)
  const query = params.toString()
  return `/settings${query ? `?${query}` : ''}#${item.settingsSectionId}`
}

type BuildAttentionItemsOptions = {
  persistFailureMessage: string | null
  syncAttentionMessage: string | null
  setupNotices: SetupNotice[]
  activeSyncProvider?: SyncProviderId | null
  // False when the chosen provider lost its sign-in. A deliberate Disconnect
  // clears the provider instead, so this is never the person's own choice.
  syncConnected?: boolean
  // The shown notebook, when there are workspaces.
  workspaceRole?: 'personal' | 'team' | null
  workspaceName?: string | null
}

export const buildAttentionItems = ({
  persistFailureMessage,
  syncAttentionMessage,
  setupNotices,
  activeSyncProvider,
  syncConnected = true,
  workspaceRole,
  workspaceName,
}: BuildAttentionItemsOptions): AttentionItem[] => {
  const disconnectedProvider = activeSyncProvider && !syncConnected ? activeSyncProvider : null
  const providerLabel = disconnectedProvider ? SYNC_PROVIDER_LABELS[disconnectedProvider] : ''
  const notebook = workspaceRole ? { workspaceRole } : {}
  return [
    ...(persistFailureMessage
      ? [
          {
            id: 'persist-attention',
            title: "Notes aren't saving",
            description: persistFailureMessage,
            settingsSectionId: 'settings-data' as const,
            ...notebook,
          },
        ]
      : []),
    ...(disconnectedProvider
      ? [
          {
            id: 'sync-disconnected',
            title: workspaceName ? `${workspaceName} notebook is disconnected` : `${providerLabel} is disconnected`,
            description: `Sign in to ${providerLabel} again to sync. Until then, notes stay on this device.`,
            settingsSectionId: 'settings-sync' as const,
            syncProvider: disconnectedProvider,
            ...notebook,
          },
        ]
      : []),
    // Kept beside the disconnection: it may say why, such as a sign-in to
    // another account, and which account to sign in with.
    ...(syncAttentionMessage
      ? [
          {
            id: 'sync-attention',
            title: 'Sync needs attention',
            description: syncAttentionMessage,
            settingsSectionId: 'settings-sync' as const,
            syncProvider: activeSyncProvider ?? undefined,
            ...notebook,
          },
        ]
      : []),
    ...setupNotices.map((notice) => ({
      ...notice,
      dismissibleSetupNoticeId: notice.id,
    })),
  ]
}
