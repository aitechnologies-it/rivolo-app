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

const binding = (role: 'personal' | 'team', targetGeneration = 1, accountId = 'account') => ({
  role,
  workspaceId: `${role}-workspace`,
  accountId,
  targetGeneration,
})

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
  targetGeneration: 1,
  daily: true,
  dailyFolderId: '/drives/one/items/folder',
  offlineReady: false,
  localDirty: false,
  enableTarget: { provider: 'onedrive', folder: '/drives/one/items/folder', accountId: 'account' },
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

  it('keeps the bound workspaces the sign-in set up until each is settled', () => {
    requestOnboardingAgentAccess([binding('personal'), binding('team')])
    expect(pendingOnboardingRoles()).toEqual(['personal', 'team'])

    settleOnboardingAgentAccess(['personal'])
    expect(pendingOnboardingRoles()).toEqual(['team'])

    settleOnboardingAgentAccess(['team'])
    expect(onboardingRequest()).toBeNull()
  })

  it('enables only ready matching notebooks, waits for unready ones, and marks changed targets stale', () => {
    const plan = planOnboardingAgentEnable([binding('personal'), binding('team')], {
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
        target: { provider: 'onedrive', folder: '/drives/one/items/folder', accountId: 'account' },
        binding: binding('personal'),
      },
    ])
    expect(plan.waiting).toEqual(['team'])
    expect(plan.stale).toEqual([])

    const changed = planOnboardingAgentEnable([binding('personal'), binding('team')], {
      personal: candidate('personal', { targetGeneration: 2 }),
      team: candidate('team', { accountId: 'other-account' }),
    })
    expect(changed.enable).toEqual([])
    expect(changed.waiting).toEqual([])
    expect(changed.stale).toEqual(['personal', 'team'])
  })

  it('rejects and clears legacy role-only pending and failure records lacking bindings', () => {
    window.localStorage.setItem(
      'rivolo.agent-access.onboarding',
      JSON.stringify({ roles: ['personal', 'team'], startedAt: Date.now() }),
    )
    expect(onboardingRequest()).toBeNull()
    expect(window.localStorage.getItem('rivolo.agent-access.onboarding')).toBeNull()

    window.localStorage.setItem(
      'rivolo.agent-access.onboarding-failure',
      JSON.stringify({ roles: ['personal'], code: 'TIMEOUT', message: 'Legacy failure', at: Date.now() }),
    )
    expect(onboardingAgentFailure()).toBeNull()
    expect(window.localStorage.getItem('rivolo.agent-access.onboarding-failure')).toBeNull()
  })

  it('reports a request older than two days as expired and keeps its bindings', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-01T09:00:00.000Z'))
    requestOnboardingAgentAccess([binding('personal')])

    vi.setSystemTime(new Date('2026-12-02T09:00:00.000Z'))
    expect(onboardingRequest()?.expired).toBe(false)

    vi.setSystemTime(new Date('2026-12-04T09:00:01.000Z'))
    const expired = onboardingRequest()
    expect(expired?.expired).toBe(true)
    expect(expired?.roles).toEqual(['personal'])
  })

  it('stores a failure with its bindings until it is cleared or retried', () => {
    requestOnboardingAgentAccess([binding('personal'), binding('team')])
    failOnboardingAgentAccess({
      bindings: [binding('team')],
      code: 'AUTH_REQUIRED',
      message: 'Reconnect OneDrive to finish turning on Agent access.',
    })

    expect(onboardingAgentFailure()).toMatchObject({
      roles: ['team'],
      bindings: [binding('team')],
      code: 'AUTH_REQUIRED',
      message: 'Reconnect OneDrive to finish turning on Agent access.',
    })

    dismissOnboardingAgentFailureForSession()
    expect(onboardingAgentFailureDismissed()).toBe(true)
    expect(onboardingAgentFailure()).not.toBeNull()

    clearOnboardingAgentFailure()
    expect(onboardingAgentFailure()).toBeNull()

    failOnboardingAgentAccess({ bindings: [binding('team')], message: 'The request did not complete.' })
    requestOnboardingAgentAccess([binding('team')])
    expect(onboardingAgentFailure()).toBeNull()
    expect(onboardingAgentFailureDismissed()).toBe(false)
  })

  it('a retry after a reload reopens the request with original bindings and clears the failure', () => {
    requestOnboardingAgentAccess([binding('personal', 3, 'alice')])
    settleOnboardingAgentAccess(['personal'])
    failOnboardingAgentAccess({
      bindings: [binding('personal', 3, 'alice')],
      code: 'AUTH_REQUIRED',
      message: 'Reconnect OneDrive, then try again.',
    })
    const seen: string[] = []
    const listener = (event: Event) => { seen.push(event.type) }
    window.addEventListener(AGENT_ACCESS_ONBOARDING_RETRY_EVENT, listener)

    retryOnboardingAgentAccess()

    window.removeEventListener(AGENT_ACCESS_ONBOARDING_RETRY_EVENT, listener)
    expect(onboardingRequest()?.bindings).toEqual([binding('personal', 3, 'alice')])
    expect(onboardingAgentFailure()).toBeNull()
    expect(seen).toContain(AGENT_ACCESS_ONBOARDING_RETRY_EVENT)
  })

  it('stops waiting for a notebook the user turned off in Settings', () => {
    requestOnboardingAgentAccess([binding('personal'), binding('team')])

    cancelOnboardingAgentAccess(['personal'])
    expect(pendingOnboardingRoles()).toEqual(['team'])

    failOnboardingAgentAccess({ bindings: [binding('team')], message: 'The request did not complete.' })
    cancelOnboardingAgentAccess()
    expect(pendingOnboardingRoles()).toEqual([])
    expect(onboardingAgentFailure()).toBeNull()
  })
})
