import { renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceAgentCandidate } from '../../lib/workspaceAgentAccess'
import { onboardingRequest, requestOnboardingAgentAccess } from '../../lib/agentAccessOnboarding'
import { useOnboardingAgentAccess } from './useOnboardingAgentAccess'

const mocks = vi.hoisted(() => ({
  getAgentAccessStatus: vi.fn(),
  startAgentAccessSetup: vi.fn(),
  stageAgentAccessTarget: vi.fn(),
  commitAgentAccessSetup: vi.fn(),
  disableAgentAccess: vi.fn(),
  loadWorkspaceAgentCandidates: vi.fn(),
}))

vi.mock('../../lib/deploymentPolicy', () => ({ fixedWorkspacesEnabled: () => true }))
vi.mock('../../lib/workspaceRuntime', () => ({
  useWorkspaceStore: (selector: (state: { status: string; registry: object }) => unknown) =>
    selector({ status: 'ready', registry: { personal: 'legacy', team: 'team-ws' } }),
}))
vi.mock('../../lib/agentAccess', async () => {
  const actual = await vi.importActual<typeof import('../../lib/agentAccess')>('../../lib/agentAccess')
  return {
    ...actual,
    getAgentAccessStatus: (...args: unknown[]) => mocks.getAgentAccessStatus(...args),
    startAgentAccessSetup: (...args: unknown[]) => mocks.startAgentAccessSetup(...args),
    stageAgentAccessTarget: (...args: unknown[]) => mocks.stageAgentAccessTarget(...args),
    commitAgentAccessSetup: (...args: unknown[]) => mocks.commitAgentAccessSetup(...args),
    disableAgentAccess: (...args: unknown[]) => mocks.disableAgentAccess(...args),
  }
})
vi.mock('../../lib/workspaceAgentAccess', () => ({
  loadWorkspaceAgentCandidates: (...args: unknown[]) => mocks.loadWorkspaceAgentCandidates(...args),
}))

const makeCandidate = (
  role: 'personal' | 'team',
  overrides: Partial<WorkspaceAgentCandidate> = {},
): WorkspaceAgentCandidate => ({
  role,
  workspaceId: role === 'personal' ? 'legacy' : 'team-ws',
  label: role === 'personal' ? 'Personal' : 'Team',
  provider: 'onedrive',
  connected: true,
  accountId: 'alice',
  accountLabel: 'alice@example.com',
  targetLabel: role === 'personal' ? '/Rivolo' : '/Team',
  targetGeneration: 1,
  daily: true,
  dailyFolderId: `/drives/d/items/${role}`,
  offlineReady: true,
  localDirty: false,
  enableTarget: { provider: 'onedrive', folder: `/drives/d/items/${role}`, accountId: 'alice' },
  ready: true,
  notReadyReason: null,
  ...overrides,
})

describe('useOnboardingAgentAccess consent revalidation', () => {
  beforeEach(() => {
    window.localStorage.clear()
    window.sessionStorage.clear()
    vi.clearAllMocks()
    mocks.getAgentAccessStatus.mockResolvedValue({ enabled: false })
    mocks.startAgentAccessSetup.mockResolvedValue({ transactionId: 'tx-1', roles: ['personal', 'team'], expiresAt: '' })
    mocks.stageAgentAccessTarget.mockResolvedValue({ staged: true })
    mocks.commitAgentAccessSetup.mockResolvedValue({ enabled: true })
  })

  it('aborts before commit if a workspace targetGeneration changes during async staging', async () => {
    requestOnboardingAgentAccess([
      { role: 'personal', workspaceId: 'legacy', accountId: 'alice', targetGeneration: 1 },
      { role: 'team', workspaceId: 'team-ws', accountId: 'alice', targetGeneration: 1 },
    ])
    let teamGeneration = 1
    mocks.loadWorkspaceAgentCandidates.mockImplementation(async () => ({
      personal: makeCandidate('personal'),
      team: makeCandidate('team', { targetGeneration: teamGeneration }),
    }))
    mocks.stageAgentAccessTarget.mockImplementation(async (_target, _tz, _ws, _tx, role) => {
      // Simulate the user reconfiguring Team while staging is in flight.
      if (role === 'team') teamGeneration = 2
      return { staged: true }
    })

    renderHook(() => useOnboardingAgentAccess())

    await waitFor(() => expect(mocks.stageAgentAccessTarget).toHaveBeenCalledTimes(2))
    await waitFor(() => expect(onboardingRequest()).toBeNull())
    expect(mocks.commitAgentAccessSetup).not.toHaveBeenCalled()
  })

  it('drops stale onboarding bindings without staging or committing', async () => {
    requestOnboardingAgentAccess([
      { role: 'team', workspaceId: 'team-ws', accountId: 'alice', targetGeneration: 1 },
    ])
    mocks.loadWorkspaceAgentCandidates.mockResolvedValue({
      personal: makeCandidate('personal'),
      team: makeCandidate('team', { accountId: 'bob', targetGeneration: 2 }),
    })

    renderHook(() => useOnboardingAgentAccess())

    await waitFor(() => expect(onboardingRequest()).toBeNull())
    expect(mocks.startAgentAccessSetup).not.toHaveBeenCalled()
    expect(mocks.commitAgentAccessSetup).not.toHaveBeenCalled()
  })
})
