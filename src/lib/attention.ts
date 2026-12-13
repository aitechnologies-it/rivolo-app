import type { SetupNotice, SetupNoticeId } from './setupAttention'
import { SYNC_PROVIDER_LABELS, type SyncProviderId } from './syncState'

export type AttentionItem = {
  id: string
  title: string
  description: string
  settingsSectionId: 'settings-ai' | 'settings-sync' | 'settings-data'
  dismissibleSetupNoticeId?: SetupNoticeId
  syncProvider?: SyncProviderId
}

export const getAttentionSettingsHref = (item: AttentionItem) =>
  `/settings${item.syncProvider ? `?syncProvider=${item.syncProvider}` : ''}#${item.settingsSectionId}`

type BuildAttentionItemsOptions = {
  persistFailureMessage: string | null
  syncAttentionMessage: string | null
  setupNotices: SetupNotice[]
  activeSyncProvider?: SyncProviderId | null
  // False when the chosen provider lost its sign-in. A deliberate Disconnect
  // clears the provider instead, so this is never the person's own choice.
  syncConnected?: boolean
  // The notebook the sync belongs to, when there are workspaces.
  workspaceName?: string | null
}

export const buildAttentionItems = ({
  persistFailureMessage,
  syncAttentionMessage,
  setupNotices,
  activeSyncProvider,
  syncConnected = true,
  workspaceName,
}: BuildAttentionItemsOptions): AttentionItem[] => {
  const disconnectedProvider = activeSyncProvider && !syncConnected ? activeSyncProvider : null
  const providerLabel = disconnectedProvider ? SYNC_PROVIDER_LABELS[disconnectedProvider] : ''
  return [
    ...(persistFailureMessage
      ? [
          {
            id: 'persist-attention',
            title: "Notes aren't saving",
            description: persistFailureMessage,
            settingsSectionId: 'settings-data' as const,
          },
        ]
      : []),
    // Signing in again settles any sync error, so the disconnection stands in
    // for it rather than adding a second warning with the same fix.
    ...(disconnectedProvider
      ? [
          {
            id: 'sync-disconnected',
            title: workspaceName ? `${workspaceName} notebook is disconnected` : `${providerLabel} is disconnected`,
            description: `Sign in to ${providerLabel} again to sync. Until then, notes stay on this device.`,
            settingsSectionId: 'settings-sync' as const,
            syncProvider: disconnectedProvider,
          },
        ]
      : syncAttentionMessage
        ? [
            {
              id: 'sync-attention',
              title: 'Sync needs attention',
              description: syncAttentionMessage,
              settingsSectionId: 'settings-sync' as const,
              syncProvider: activeSyncProvider ?? undefined,
            },
          ]
        : []),
    ...setupNotices.map((notice) => ({
      ...notice,
      dismissibleSetupNoticeId: notice.id,
    })),
  ]
}
