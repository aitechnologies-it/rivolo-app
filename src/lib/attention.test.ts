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
  it('warns when the chosen provider is no longer signed in, in place of its sync error', () => {
    const items = buildAttentionItems({ persistFailureMessage: null, syncAttentionMessage: 'Team: OneDrive authorization failed.',
      setupNotices: [], activeSyncProvider: 'onedrive', syncConnected: false, workspaceName: 'Team' })
    expect(items).toEqual([expect.objectContaining({
      id: 'sync-disconnected',
      title: 'Team notebook is disconnected',
      description: 'Sign in to OneDrive again to sync. Until then, notes stay on this device.',
    })])
    expect(getAttentionSettingsHref(items[0])).toBe('/settings?syncProvider=onedrive#settings-sync')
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
