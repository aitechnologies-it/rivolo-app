import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { getPendingAuthWorkspaceId } from '../lib/workspaceProviders'
import { discardOneDriveSetup, finishOneDriveSetup, isOneDriveSetupSignIn, oneDriveSetupConnections } from '../lib/workspaceSetup'
import { requestOnboardingAgentAccess } from '../lib/agentAccessOnboarding'
import { getWorkspaceProviders, isActiveWorkspace, openWorkspaceForCallback, settingsPathForCallback } from '../lib/workspaceRuntime'
import { useOneDriveStore } from '../store/useOneDriveStore'
import { useSyncStore } from '../store/useSyncStore'
import { resyncHiddenNotebook } from '../store/workspaceRelays'

export default function OneDriveCallback() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const { loadState: loadOneDriveState } = useOneDriveStore()
  const loadSyncState = useSyncStore((state) => state.loadState)
  const errorParam = searchParams.get('error_description') ?? searchParams.get('error')
  const code = searchParams.get('code')
  const state = searchParams.get('state')
  const initialError = errorParam ? `OneDrive auth failed: ${errorParam}` : code ? null : 'Missing OneDrive authorization code.'
  const [status, setStatus] = useState(initialError ? 'OneDrive connection could not be completed.' : 'Connecting to OneDrive...')
  const [error, setError] = useState<string | null>(initialError)
  // Read once, before completion clears the pending sign-in.
  const [workspaceId] = useState(() => getPendingAuthWorkspaceId('onedrive'))

  useEffect(() => {
    if (initialError || !code) {
      discardOneDriveSetup()
      return
    }

    void (async () => {
      try {
        // The Timeline's first-run setup opens the notebook it set up. A
        // sign-in from Settings returns there and leaves the Timeline as it was.
        const settingsPath = isOneDriveSetupSignIn(state) ? null : await settingsPathForCallback(workspaceId)
        if (!settingsPath) await openWorkspaceForCallback(workspaceId)
        // First-run setup also gives Team its own copy of this sign-in.
        const providers = getWorkspaceProviders(workspaceId)
        const activeProviderBefore = await providers.sync.getActiveProviderId()
        const alsoConnect = await oneDriveSetupConnections(workspaceId, state)
        const signIn = await providers.oneDriveAuth.completeOneDriveAuth(code, state, alsoConnect)
        // Revalidate before activating OneDrive: another tab may have switched
        // providers or altered OneDrive settings during redirect, exchange, or /me.
        const expectedProvider = signIn.startedActiveProvider !== undefined ? signIn.startedActiveProvider : activeProviderBefore
        const [activeProviderNow, stateNow] = await Promise.all([
          providers.sync.getActiveProviderId(),
          providers.oneDriveState.getOneDriveState(),
        ])
        if (activeProviderNow !== expectedProvider || activeProviderNow !== activeProviderBefore || stateNow.targetGeneration !== signIn.targetGeneration) {
          throw new Error('OneDrive settings changed during sign-in. Please connect again.')
        }
        await providers.sync.setActiveProviderId('onedrive')
        if (isActiveWorkspace(workspaceId)) {
          await loadOneDriveState()
          await loadSyncState()
        } else {
          // Connected from Settings while the Timeline shows another notebook.
          void resyncHiddenNotebook(workspaceId)
        }
        // The first-run setup returns to the timeline; Settings otherwise.
        const onboardingBindings = await finishOneDriveSetup(workspaceId, state, signIn.alsoConnected, signIn.targetGeneration)
        const fromSetup = onboardingBindings !== null
        // First-run only: Agent access turns on only for workspaces confirmed
        // bound and unchanged by this sign-in, and a later reconnect never repeats this.
        if (onboardingBindings?.length) requestOnboardingAgentAccess(onboardingBindings)
        setStatus('OneDrive connected. Redirecting...')
        navigate(fromSetup || !settingsPath ? '/' : settingsPath, { replace: true })
      } catch (err) {
        discardOneDriveSetup()
        setError(err instanceof Error ? err.message : 'OneDrive connect failed.')
      }
    })()
  }, [code, initialError, loadOneDriveState, loadSyncState, navigate, state, workspaceId])

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
      <h2 className="text-sm font-semibold text-slate-600">OneDrive Connect</h2>
      <p className="mt-3 text-sm text-slate-500">{error ?? status}</p>
      {!error && (
        <p className="mt-2 text-xs text-slate-400">You can close this tab if it does not redirect.</p>
      )}
    </section>
  )
}
