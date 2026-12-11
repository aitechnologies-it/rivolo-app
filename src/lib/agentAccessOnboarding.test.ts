import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cancelOnboardingAgentAccess,
  dismissOnboardingAgentNotice,
  onboardingAgentNoticeRoles,
  pendingOnboardingRoles,
  planOnboardingAgentEnable,
  requestOnboardingAgentAccess,
  settleOnboardingAgentAccess,
  showOnboardingAgentNotice,
} from './agentAccessOnboarding'
import type { WorkspaceAgentCandidate } from './workspaceAgentAccess'

const candidate = (
  role: 'personal' | 'team',
  overrides: Partial<WorkspaceAgentCandidate> = {},
): WorkspaceAgentCandidate => ({
  role,
  workspaceId: `${role}-workspace`,
  label: role === 'personal' ? 'Personal' : 'Team',
  provider: 'onedrive',
  connected: true,
  accountId: 'account',
  accountLabel: 'Person',
  targetLabel: '/Rivolo',
  daily: true,
  dailyFolderId: '/drives/one/items/folder',
  offlineReady: false,
  localDirty: false,
  enableTarget: { provider: 'onedrive', folder: '/drives/one/items/folder' },
  ready: true,
  notReadyReason: null,
  ...overrides,
})

describe('Agent access during first-run setup', () => {
  beforeEach(() => {
    window.localStorage.clear()
    vi.useRealTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps the roles the sign-in set up until each is settled', () => {
    requestOnboardingAgentAccess(['personal', 'team'])
    expect(pendingOnboardingRoles()).toEqual(['personal', 'team'])

    // Team is still waiting for its first sync; Personal was enabled.
    settleOnboardingAgentAccess(['personal'])
    expect(pendingOnboardingRoles()).toEqual(['team'])

    settleOnboardingAgentAccess(['team'])
    expect(pendingOnboardingRoles()).toEqual([])
  })

  it('enables ready notebooks, waits for connected ones, and drops unconnected ones', () => {
    const plan = planOnboardingAgentEnable(['personal', 'team'], {
      personal: candidate('personal'),
      team: candidate('team', {
        connected: true,
        ready: false,
        enableTarget: null,
        dailyFolderId: null,
        notReadyReason: 'Sync OneDrive once so its daily notebook folder is ready.',
      }),
    })

    // Personal is enabled alone; Team stays pending for a later visit.
    expect(plan.enable).toEqual([
      {
        role: 'personal',
        workspaceId: 'personal-workspace',
        target: { provider: 'onedrive', folder: '/drives/one/items/folder' },
      },
    ])
    expect(plan.waiting).toEqual(['team'])
    expect(plan.unavailable).toEqual([])

    const unconnected = planOnboardingAgentEnable(['team'], {
      personal: candidate('personal'),
      team: candidate('team', { connected: false, ready: false, enableTarget: null }),
    })
    expect(unconnected.unavailable).toEqual(['team'])
  })

  it('stops waiting for a notebook the user turned off in Settings', () => {
    requestOnboardingAgentAccess(['personal', 'team'])

    // Removing one notebook cancels only that role; the other keeps waiting.
    cancelOnboardingAgentAccess(['personal'])
    expect(pendingOnboardingRoles()).toEqual(['team'])

    cancelOnboardingAgentAccess()
    expect(pendingOnboardingRoles()).toEqual([])
  })

  it('ignores a request older than two weeks', () => {    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-01T09:00:00.000Z'))
    requestOnboardingAgentAccess(['personal'])

    vi.setSystemTime(new Date('2026-12-20T09:00:00.000Z'))
    expect(pendingOnboardingRoles()).toEqual([])
    expect(window.localStorage.getItem('rivolo.agent-access.onboarding')).toBeNull()
  })

  it('shows the notice once per enable until the user answers it', () => {
    requestOnboardingAgentAccess(['personal'])
    expect(onboardingAgentNoticeRoles()).toEqual([])

    showOnboardingAgentNotice(['personal'])
    expect(onboardingAgentNoticeRoles()).toEqual(['personal'])

    dismissOnboardingAgentNotice()
    expect(onboardingAgentNoticeRoles()).toEqual([])

    // A new first-run sign-in replaces the previous notice state.
    showOnboardingAgentNotice(['team'])
    requestOnboardingAgentAccess(['personal'])
    expect(onboardingAgentNoticeRoles()).toEqual([])
  })
})
