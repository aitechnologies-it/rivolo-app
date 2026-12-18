import { StrictMode } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import OneDriveCallback from './OneDriveCallback'

const mocks = vi.hoisted(() => ({
  activeProvider: null as 'dropbox' | 'google-drive' | 'onedrive' | null,
  targetGeneration: 1,
  isActiveWorkspace: true,
  settingsPath: '/settings' as string | null,
  isSetup: false,
  alsoConnect: [] as string[],
  completeOneDriveAuth: vi.fn(),
  setActiveProviderId: vi.fn(),
  finishOneDriveSetup: vi.fn(async () => null as unknown[] | null),
  discardOneDriveSetup: vi.fn(),
  requestOnboardingAgentAccess: vi.fn(),
  loadOneDriveState: vi.fn(async () => undefined),
  loadSyncState: vi.fn(async () => undefined),
  navigate: vi.fn(),
}))

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom')
  return { ...actual, useNavigate: () => mocks.navigate }
})
vi.mock('../lib/workspaceProviders', () => ({ getPendingAuthWorkspaceId: () => 'legacy' }))
vi.mock('../lib/workspaceSetup', () => ({
  discardOneDriveSetup: () => mocks.discardOneDriveSetup(),
  finishOneDriveSetup: (...args: unknown[]) => mocks.finishOneDriveSetup(...args),
  isOneDriveSetupSignIn: () => mocks.isSetup,
  oneDriveSetupConnections: async () => mocks.alsoConnect,
  oneDriveSetupRoles: () => [],
}))
vi.mock('../lib/agentAccessOnboarding', () => ({
  requestOnboardingAgentAccess: (...args: unknown[]) => mocks.requestOnboardingAgentAccess(...args),
}))
vi.mock('../lib/workspaceRuntime', () => ({
  isActiveWorkspace: () => mocks.isActiveWorkspace,
  openWorkspaceForCallback: vi.fn(async () => undefined),
  settingsPathForCallback: async () => mocks.settingsPath,
  getWorkspaceProviders: () => ({
    sync: {
      getActiveProviderId: async () => mocks.activeProvider,
      setActiveProviderId: (...args: unknown[]) => mocks.setActiveProviderId(...args),
    },
    oneDriveState: {
      getOneDriveState: async () => ({ targetGeneration: mocks.targetGeneration }),
    },
    oneDriveAuth: {
      completeOneDriveAuth: (...args: unknown[]) => mocks.completeOneDriveAuth(...args),
    },
  }),
}))
vi.mock('../store/useOneDriveStore', () => ({
  useOneDriveStore: () => ({ loadState: mocks.loadOneDriveState }),
}))
vi.mock('../store/useSyncStore', () => ({
  useSyncStore: (selector: (state: { loadState: typeof mocks.loadSyncState }) => unknown) => selector({ loadState: mocks.loadSyncState }),
}))
vi.mock('../store/workspaceRelays', () => ({ resyncHiddenNotebook: vi.fn() }))

const renderCallback = (strict = false) => {
  const tree = (
    <MemoryRouter initialEntries={['/auth/onedrive/callback?code=ok&state=expected']}>
      <Routes>
        <Route path="/auth/onedrive/callback" element={<OneDriveCallback />} />
      </Routes>
    </MemoryRouter>
  )
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree)
}

describe('OneDriveCallback activation guards', () => {
  beforeEach(() => {
    mocks.activeProvider = null
    mocks.targetGeneration = 1
    mocks.isActiveWorkspace = true
    mocks.settingsPath = '/settings'
    mocks.isSetup = false
    mocks.alsoConnect = []
    mocks.completeOneDriveAuth.mockReset()
    mocks.setActiveProviderId.mockReset().mockImplementation(async (provider) => { mocks.activeProvider = provider })
    mocks.finishOneDriveSetup.mockReset().mockResolvedValue(null)
    mocks.discardOneDriveSetup.mockReset()
    mocks.requestOnboardingAgentAccess.mockReset()
    mocks.loadOneDriveState.mockReset().mockResolvedValue(undefined)
    mocks.loadSyncState.mockReset().mockResolvedValue(undefined)
    mocks.navigate.mockReset()
  })

  it('activates OneDrive when sign-in produces its expected generation increment', async () => {
    mocks.completeOneDriveAuth.mockImplementation(async () => {
      mocks.targetGeneration = 2
      return { account: 'alice', alsoConnected: [], targetGeneration: 2, startedActiveProvider: null }
    })

    renderCallback()
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/settings', { replace: true }))
    expect(mocks.setActiveProviderId).toHaveBeenCalledExactlyOnceWith('onedrive')
    expect(mocks.finishOneDriveSetup).toHaveBeenCalledWith('legacy', 'expected', [], 2)
  })

  it('refuses activation if another tab switched active provider during exchange or /me', async () => {
    mocks.completeOneDriveAuth.mockImplementation(async () => {
      mocks.targetGeneration = 2
      mocks.activeProvider = 'dropbox'
      return { account: 'alice', alsoConnected: [], targetGeneration: 2, startedActiveProvider: null }
    })

    renderCallback()
    await screen.findByText(/OneDrive settings changed during sign-in/)
    expect(mocks.setActiveProviderId).not.toHaveBeenCalled()
    expect(mocks.discardOneDriveSetup).toHaveBeenCalled()
  })

  it('refuses activation if an external change bumped targetGeneration before activation', async () => {
    mocks.completeOneDriveAuth.mockImplementation(async () => {
      mocks.targetGeneration = 3
      return { account: 'alice', alsoConnected: [], targetGeneration: 2, startedActiveProvider: null }
    })

    renderCallback()
    await screen.findByText(/OneDrive settings changed during sign-in/)
    expect(mocks.setActiveProviderId).not.toHaveBeenCalled()
  })

  it('handles StrictMode double effect without double-activating when completeOneDriveAuth shares one promise', async () => {
    let shared: Promise<unknown> | null = null
    mocks.completeOneDriveAuth.mockImplementation(() => {
      shared ??= Promise.resolve().then(() => {
        mocks.targetGeneration = 2
        return { account: 'alice', alsoConnected: [], targetGeneration: 2, startedActiveProvider: null }
      })
      return shared
    })

    renderCallback(true)
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith('/settings', { replace: true }))
    expect(mocks.setActiveProviderId).toHaveBeenCalledWith('onedrive')
  })
})
