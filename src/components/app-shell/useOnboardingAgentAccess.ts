import { useEffect } from 'react'
import {
  AgentAccessRequestError,
  commitAgentAccessSetup,
  enableAgentAccess,
  stageAgentAccessTarget,
  startAgentAccessSetup,
} from '../../lib/agentAccess'
import {
  AGENT_ACCESS_ONBOARDING_EVENT,
  pendingOnboardingRoles,
  planOnboardingAgentEnable,
  settleOnboardingAgentAccess,
  showOnboardingAgentNotice,
  type OnboardingEnableSelection,
} from '../../lib/agentAccessOnboarding'
import { fixedWorkspacesEnabled } from '../../lib/deploymentPolicy'
import { useWorkspaceStore } from '../../lib/workspaceRuntime'
import { loadWorkspaceAgentCandidates } from '../../lib/workspaceAgentAccess'

// The daily OneDrive folder exists only after the first sync, so the request
// survives reloads and a bounded retry per visit.
const RETRY_DELAY_MS = 5000
const MAX_ATTEMPTS = 24

const isReconnectError = (error: unknown) =>
  error instanceof AgentAccessRequestError &&
  (error.status === 401 ||
    error.code === 'AUTH_REQUIRED' ||
    error.code === 'AUTH_RECONNECT')

const enableSelections = async (selections: OnboardingEnableSelection[]) => {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  if (selections.length === 1) {
    const [selection] = selections
    await enableAgentAccess(selection.target, timeZone, selection.workspaceId)
    return
  }
  // A first-run sign-in can set up Personal and Team together; the staged
  // setup commits them only after Graph verified both folders.
  const started = await startAgentAccessSetup(selections.map((selection) => selection.role))
  for (const selection of selections) {
    await stageAgentAccessTarget(
      selection.target,
      timeZone,
      selection.workspaceId,
      started.transactionId,
      selection.role,
    )
  }
  await commitAgentAccessSetup(started.transactionId)
}

// Enables Agent access for the notebooks the first-run sign-in set up, once
// their daily folder is ready. It never runs for a reconnect.
export const useOnboardingAgentAccess = () => {
  const registry = useWorkspaceStore((state) => state.registry)
  const ready = useWorkspaceStore((state) => state.status) === 'ready'

  useEffect(() => {
    if (!fixedWorkspacesEnabled() || !ready || !registry) return
    if (!pendingOnboardingRoles().length) return
    let cancelled = false
    let timer = 0
    let attempts = 0

    const run = async () => {
      if (cancelled || !navigator.onLine) return
      const roles = pendingOnboardingRoles()
      if (!roles.length) return
      attempts += 1
      const candidates = await loadWorkspaceAgentCandidates(registry)
      if (cancelled) return
      const plan = planOnboardingAgentEnable(roles, candidates)
      if (plan.unavailable.length) settleOnboardingAgentAccess(plan.unavailable)
      if (plan.enable.length) {
        try {
          await enableSelections(plan.enable)
          if (cancelled) return
          const enabled = plan.enable.map((selection) => selection.role)
          settleOnboardingAgentAccess(enabled)
          showOnboardingAgentNotice(enabled)
          window.dispatchEvent(new Event(AGENT_ACCESS_ONBOARDING_EVENT))
        } catch (error) {
          // A revoked grant cannot succeed on retry; anything else stays
          // pending for the next visit instead of failing the sync.
          if (isReconnectError(error)) settleOnboardingAgentAccess(plan.enable.map((s) => s.role))
          return
        }
      }
      if (cancelled || attempts >= MAX_ATTEMPTS) return
      if (!pendingOnboardingRoles().length) return
      timer = window.setTimeout(() => { void run() }, RETRY_DELAY_MS)
    }

    void run()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [ready, registry])
}
