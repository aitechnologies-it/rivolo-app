import { describe, expect, it } from 'vitest'
import { buildAttentionItems, getAttentionSettingsHref } from './attention'

// Upstream moved general attention coverage to AttentionBanner.test.tsx; this
// fork keeps the OneDrive-specific settings link here.
describe('buildAttentionItems', () => {
  it('links OneDrive notifications directly to its settings panel', () => {
    const [item] = buildAttentionItems({ persistFailureMessage: null, syncAttentionMessage: 'OneDrive is busy.',
      setupNotices: [], activeSyncProvider: 'onedrive' })
    expect(getAttentionSettingsHref(item)).toBe('/settings?syncProvider=onedrive#settings-sync')
  })

  // A lost sign-in leaves the provider chosen, and nothing else reports it.
  it('warns when the chosen provider is no longer signed in, keeping the reason beside it', () => {
    const items = buildAttentionItems({ persistFailureMessage: null,
      syncAttentionMessage: 'Team: OneDrive is signed in to a different account than this workspace uses.',
      setupNotices: [], activeSyncProvider: 'onedrive', syncConnected: false, workspaceRole: 'team', workspaceName: 'Team' })
    expect(items.map((item) => [item.id, item.title, item.description])).toEqual([
      ['sync-disconnected', 'Team notebook is disconnected', 'Sign in to OneDrive again to sync. Until then, notes stay on this device.'],
      ['sync-attention', 'Sync needs attention', 'Team: OneDrive is signed in to a different account than this workspace uses.'],
    ])
    // All shows both notebooks, so the link names the one to open.
    expect(items.map(getAttentionSettingsHref)).toEqual([
      '/settings?syncProvider=onedrive&workspace=team#settings-sync',
      '/settings?syncProvider=onedrive&workspace=team#settings-sync',
    ])
  })

  it('names the provider when there are no workspaces, and says nothing once connected', () => {
    const [item] = buildAttentionItems({ persistFailureMessage: null, syncAttentionMessage: null,
      setupNotices: [], activeSyncProvider: 'google-drive', syncConnected: false })
    expect(item.title).toBe('Google Drive is disconnected')
    expect(buildAttentionItems({ persistFailureMessage: null, syncAttentionMessage: null,
      setupNotices: [], activeSyncProvider: 'google-drive', syncConnected: true })).toEqual([])
    expect(buildAttentionItems({ persistFailureMessage: null, syncAttentionMessage: null,
      setupNotices: [], activeSyncProvider: null, syncConnected: false })).toEqual([])
  })
})
