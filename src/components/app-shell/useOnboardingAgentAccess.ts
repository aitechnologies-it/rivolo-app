import { useEffect } from 'react'
import {
  AgentAccessRequestError,
  commitAgentAccessSetup,
  disableAgentAccess,
  getAgentAccessStatus,
  stageAgentAccessTarget,
  startAgentAccessSetup,
} from '../../lib/agentAccess'
import {
  AGENT_ACCESS_ONBOARDING_EVENT,
  AGENT_ACCESS_ONBOARDING_RETRY_EVENT,
  failOnboardingAgentAccess,
  onboardingRequest,
  pendingOnboardingRoles,
  planOnboardingAgentEnable,
  settleOnboardingAgentAccess,
  type OnboardingEnableSelection,
} from '../../lib/agentAccessOnboarding'
import { fixedWorkspacesEnabled } from '../../lib/deploymentPolicy'
import { useWorkspaceStore } from '../../lib/workspaceRuntime'
import { loadWorkspaceAgentCandidates } from '../../lib/workspaceAgentAccess'

// The daily OneDrive folder exists only after the first sync, so the request
// survives reloads and a bounded retry per visit.
const RETRY_DELAY_MS = 5000
const MAX_ATTEMPTS = 24
const LOCK_NAME = 'rivolo-agent-access-onboarding'

type NavigatorWithLocks = Navigator & {
  locks?: {
    request: (
      name: string,
      options: { ifAvailable: boolean },
      callback: (lock: unknown) => Promise<void>,
    ) => Promise<void>
  }
}

// One enable per browser, even across tabs: a second run would overwrite the
// setup transaction of the first.
const withOnboardingLock = async (run: () => Promise<void>) => {
  const locks = (navigator as NavigatorWithLocks).locks
  if (!locks?.request) {
    await run()
    return
  }
  await locks.request(LOCK_NAME, { ifAvailable: true }, async (lock) => {
    if (!lock) return
    await run()
  })
}

const isReconnectCode = (error: unknown) =>
  error instanceof AgentAccessRequestError &&
  (error.code === 'AUTH_REQUIRED' || error.code === 'AUTH_RECONNECT')

const failureFor = (error: unknown, roles: OnboardingEnableSelection['role'][]) => {
  if (isReconnectCode(error)) {
    return { roles, code: 'AUTH_REQUIRED', message: 'Reconnect OneDrive to finish turning on Agent access.' }
  }
  if (error instanceof AgentAccessRequestError) {
    return { roles, code: error.code, message: error.message }
  }
  return { roles, code: null, message: 'The request did not complete.' }
}

const enableSelections = async (selections: OnboardingEnableSelection[]) => {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  // Always the staged setup, even for one notebook: it verifies every folder
  // before committing, and a later run cannot replace an existing profile.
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
    if (!onboardingRequest()) return
    let cancelled = false
    let timer = 0
    let attempts = 0

    const announce = () => window.dispatchEvent(new Event(AGENT_ACCESS_ONBOARDING_EVENT))

    const schedule = () => {
      if (cancelled || attempts >= MAX_ATTEMPTS) return
      if (!onboardingRequest()) return
      timer = window.setTimeout(() => { void attempt() }, RETRY_DELAY_MS)
    }

    const attempt = async () => {
      if (cancelled) return
      if (!navigator.onLine) {
        // A brief drop is not a failure; keep the request for the next tick.
        attempts += 1
        schedule()
        return
      }
      attempts += 1
      await withOnboardingLock(async () => {
        if (cancelled) return
        const request = onboardingRequest()
        if (!request) return
        const candidates = await loadWorkspaceAgentCandidates(registry)
        if (cancelled) return
        const plan = planOnboardingAgentEnable(request.roles, candidates)
        if (request.expired) {
          // The folder never appeared. Report only the notebooks that were
          // connected; one that was never signed in is cancelled by the setup.
          const connected = request.roles.filter((role) => candidates[role].connected)
          if (connected.length) {
            failOnboardingAgentAccess({
              roles: connected,
              code: 'TIMEOUT',
              message: 'The notebook folder was not ready in time.',
            })
          }
          settleOnboardingAgentAccess(request.roles)
          announce()
          return
        }
        if (plan.waiting.length || !plan.enable.length) {
          schedule()
          return
        }
        let status: Awaited<ReturnType<typeof getAgentAccessStatus>>
        try {
          status = await getAgentAccessStatus()
        } catch {
          schedule()
          return
        }
        if (cancelled) return
        // Existing access is never replaced from onboarding: the user may
        // have chosen a different notebook in Settings.
        if (status.enabled) {
          settleOnboardingAgentAccess(plan.enable.map((selection) => selection.role))
          return
        }
        try {
          await enableSelections(plan.enable)
        } catch (error) {
          if (cancelled) return
          failOnboardingAgentAccess(failureFor(error, plan.enable.map((selection) => selection.role)))
          settleOnboardingAgentAccess(plan.enable.map((selection) => selection.role))
          announce()
          return
        }
        if (cancelled) return
        // Turning access off while the request ran must win.
        const remaining = pendingOnboardingRoles()
        if (plan.enable.some((selection) => !remaining.includes(selection.role))) {
          await disableAgentAccess().catch(() => undefined)
          settleOnboardingAgentAccess(plan.enable.map((selection) => selection.role))
          return
        }
        settleOnboardingAgentAccess(plan.enable.map((selection) => selection.role))
      })
    }

    const retry = () => {
      attempts = 0
      window.clearTimeout(timer)
      void attempt()
    }

    window.addEventListener(AGENT_ACCESS_ONBOARDING_RETRY_EVENT, retry)
    void attempt()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      window.removeEventListener(AGENT_ACCESS_ONBOARDING_RETRY_EVENT, retry)
    }
  }, [ready, registry])
}
