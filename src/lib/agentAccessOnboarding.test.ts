import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_ACCESS_ONBOARDING_RETRY_EVENT,
  cancelOnboardingAgentAccess,
  clearOnboardingAgentFailure,
  dismissOnboardingAgentFailureForSession,
  failOnboardingAgentAccess,
  onboardingAgentFailure,
  onboardingAgentFailureDismissed,
  onboardingRequest,
  pendingOnboardingRoles,
  planOnboardingAgentEnable,
  requestOnboardingAgentAccess,
  retryOnboardingAgentAccess,
  settleOnboardingAgentAccess,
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
    window.sessionStorage.clear()
    vi.useRealTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps the roles the sign-in set up until each is settled', () => {
    requestOnboardingAgentAccess(['personal', 'team'])
    expect(pendingOnboardingRoles()).toEqual(['personal', 'team'])

    settleOnboardingAgentAccess(['personal'])
    expect(pendingOnboardingRoles()).toEqual(['team'])

    settleOnboardingAgentAccess(['team'])
    expect(onboardingRequest()).toBeNull()
  })

  it('enables only ready notebooks and waits for the others', () => {
    const plan = planOnboardingAgentEnable(['personal', 'team'], {
      personal: candidate('personal'),
      team: candidate('team', {
        ready: false,
        enableTarget: null,
        dailyFolderId: null,
        notReadyReason: 'Sync OneDrive once so its daily notebook folder is ready.',
      }),
    })

    expect(plan.enable).toEqual([
      {
        role: 'personal',
        workspaceId: 'personal-workspace',
        target: { provider: 'onedrive', folder: '/drives/one/items/folder' },
      },
    ])
    expect(plan.waiting).toEqual(['team'])

    // A disconnected workspace may simply have an expired sign-in: it waits
    // instead of dropping the request.
    const disconnected = planOnboardingAgentEnable(['team'], {
      personal: candidate('personal'),
      team: candidate('team', { connected: false, ready: false, enableTarget: null }),
    })
    expect(disconnected.enable).toEqual([])
    expect(disconnected.waiting).toEqual(['team'])
  })

  it('reports a request older than two days as expired and keeps its roles', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-01T09:00:00.000Z'))
    requestOnboardingAgentAccess(['personal'])

    vi.setSystemTime(new Date('2026-12-02T09:00:00.000Z'))
    expect(onboardingRequest()?.expired).toBe(false)

    vi.setSystemTime(new Date('2026-12-04T09:00:01.000Z'))
    const expired = onboardingRequest()
    expect(expired?.expired).toBe(true)
    // The owner of the request decides what to report; nothing is dropped here.
    expect(expired?.roles).toEqual(['personal'])
  })

  it('stores a failure until it is cleared or retried', () => {
    requestOnboardingAgentAccess(['personal', 'team'])
    failOnboardingAgentAccess({
      roles: ['team'],
      code: 'AUTH_REQUIRED',
      message: 'Reconnect OneDrive to finish turning on Agent access.',
    })

    expect(onboardingAgentFailure()).toMatchObject({
      roles: ['team'],
      code: 'AUTH_REQUIRED',
      message: 'Reconnect OneDrive to finish turning on Agent access.',
    })

    dismissOnboardingAgentFailureForSession()
    expect(onboardingAgentFailureDismissed()).toBe(true)
    // Hiding it for the session keeps the record for Settings and the next visit.
    expect(onboardingAgentFailure()).not.toBeNull()

    clearOnboardingAgentFailure()
    expect(onboardingAgentFailure()).toBeNull()

    failOnboardingAgentAccess({ roles: ['team'], message: 'The request did not complete.' })
    requestOnboardingAgentAccess(['team'])
    expect(onboardingAgentFailure()).toBeNull()
    expect(onboardingAgentFailureDismissed()).toBe(false)
  })

  it('a retry after a reload reopens the request and clears the failure', () => {
    requestOnboardingAgentAccess(['personal'])
    // The first visit settled the role after a reconnect failure, so the next
    // visit has no pending request when the card is shown.
    settleOnboardingAgentAccess(['personal'])
    failOnboardingAgentAccess({
      roles: ['personal'],
      code: 'AUTH_REQUIRED',
      message: 'Reconnect OneDrive, then try again.',
    })
    const seen: string[] = []
    const listener = (event: Event) => { seen.push(event.type) }
    window.addEventListener(AGENT_ACCESS_ONBOARDING_RETRY_EVENT, listener)

    retryOnboardingAgentAccess()

    window.removeEventListener(AGENT_ACCESS_ONBOARDING_RETRY_EVENT, listener)
    expect(pendingOnboardingRoles()).toEqual(['personal'])
    expect(onboardingAgentFailure()).toBeNull()
    expect(seen).toContain(AGENT_ACCESS_ONBOARDING_RETRY_EVENT)
  })

  it('stops waiting for a notebook the user turned off in Settings', () => {
    requestOnboardingAgentAccess(['personal', 'team'])

    cancelOnboardingAgentAccess(['personal'])
    expect(pendingOnboardingRoles()).toEqual(['team'])

    failOnboardingAgentAccess({ roles: ['team'], message: 'The request did not complete.' })
    cancelOnboardingAgentAccess()
    expect(pendingOnboardingRoles()).toEqual([])
    expect(onboardingAgentFailure()).toBeNull()
  })
})
