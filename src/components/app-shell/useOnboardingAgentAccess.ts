import { useEffect, useState } from 'react'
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
  matchesOnboardingBinding,
  onboardingRequest,
  pendingOnboardingRoles,
  planOnboardingAgentEnable,
  settleOnboardingAgentAccess,
  type OnboardingEnableSelection,
} from '../../lib/agentAccessOnboarding'
import { fixedWorkspacesEnabled } from '../../lib/deploymentPolicy'
import type { WorkspaceRegistry } from '../../lib/workspaceRegistry'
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
// setup transaction of the first. False means another run holds the lock.
const withOnboardingLock = async (run: () => Promise<void>) => {
  const locks = (navigator as NavigatorWithLocks).locks
  if (!locks?.request) {
    await run()
    return true
  }
  let ran = false
  await locks.request(LOCK_NAME, { ifAvailable: true }, async (lock) => {
    if (!lock) return
    ran = true
    await run()
  })
  return ran
}

// Copy the app owns, keyed by code: the server messages describe the Settings
// flow, not this card. null means a transient transport error.
const failureCopy = (error: unknown) => {
  if (!(error instanceof AgentAccessRequestError)) return null
  switch (error.code) {
    case 'AUTH_REQUIRED':
    case 'AUTH_RECONNECT':
      return { code: 'AUTH_REQUIRED', message: 'Reconnect OneDrive, then try again.' }
    case 'DUPLICATE_TARGET':
      return {
        code: 'DUPLICATE_TARGET',
        message: 'Personal and Team point to the same notebook. Choose another folder in Settings.',
      }
    case 'SETUP_EXPIRED':
      return { code: 'SETUP_EXPIRED', message: 'The setup expired. Try again.' }
    default:
      return { code: error.code, message: 'The request did not complete. Try again.' }
  }
}

class StaleOnboardingBindingError extends Error {}

const verifySelectionsStillBound = async (
  selections: OnboardingEnableSelection[],
  registry: WorkspaceRegistry,
) => {
  const active = onboardingRequest()
  const activeByRole = new Map(active?.bindings.map((binding) => [binding.role, binding]) ?? [])
  const freshCandidates = await loadWorkspaceAgentCandidates(registry)
  for (const selection of selections) {
    const pending = activeByRole.get(selection.role)
    const candidate = freshCandidates[selection.role]
    const target = candidate?.enableTarget
    if (
      !pending ||
      pending.workspaceId !== selection.binding.workspaceId ||
      pending.accountId !== selection.binding.accountId ||
      pending.targetGeneration !== selection.binding.targetGeneration ||
      !matchesOnboardingBinding(selection.binding, candidate) ||
      !candidate.ready ||
      !target ||
      target.provider !== 'onedrive' ||
      selection.target.provider !== 'onedrive' ||
      target.folder !== selection.target.folder ||
      target.accountId !== selection.target.accountId
    ) {
      throw new StaleOnboardingBindingError('OneDrive settings changed during onboarding.')
    }
  }
}

const enableSelections = async (
  selections: OnboardingEnableSelection[],
  registry: WorkspaceRegistry,
) => {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  // Always the staged setup, even for one notebook: it verifies every folder
  // before committing, and a later run cannot replace an existing profile.
  const started = await startAgentAccessSetup(selections.map((selection) => selection.role))
  for (const selection of selections) {
    await verifySelectionsStillBound([selection], registry)
    await stageAgentAccessTarget(
      selection.target,
      timeZone,
      selection.workspaceId,
      started.transactionId,
      selection.role,
    )
  }
  // Revalidate every original consent binding immediately before final commit.
  await verifySelectionsStillBound(selections, registry)
  await commitAgentAccessSetup(started.transactionId)
}

// Enables Agent access for the notebooks the first-run sign-in set up, once
// their daily folder is ready. It never runs for a reconnect.
export const useOnboardingAgentAccess = () => {
  const registry = useWorkspaceStore((state) => state.registry)
  const ready = useWorkspaceStore((state) => state.status) === 'ready'
  // Retrying after a reload must start a run even though no request is
  // pending yet, so the listener lives outside the run effect.
  const [retryTick, setRetryTick] = useState(0)

  useEffect(() => {
    const retry = () => setRetryTick((tick) => tick + 1)
    window.addEventListener(AGENT_ACCESS_ONBOARDING_RETRY_EVENT, retry)
    return () => window.removeEventListener(AGENT_ACCESS_ONBOARDING_RETRY_EVENT, retry)
  }, [])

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
      const ran = await withOnboardingLock(async () => {
        if (cancelled) return
        const request = onboardingRequest()
        if (!request) return
        const candidates = await loadWorkspaceAgentCandidates(registry)
        if (cancelled) return
        const plan = planOnboardingAgentEnable(request.bindings, candidates)
        if (plan.stale.length) {
          settleOnboardingAgentAccess(plan.stale)
        }
        const activeBindings = request.bindings.filter((binding) => !plan.stale.includes(binding.role))
        if (!activeBindings.length) return
        if (request.expired) {
          const connected = activeBindings.some((binding) => candidates[binding.role].connected)
          failOnboardingAgentAccess({
            bindings: activeBindings,
            code: connected ? 'TIMEOUT' : 'AUTH_REQUIRED',
            message: connected
              ? 'Setup didn’t finish in time. Try again.'
              : 'Reconnect OneDrive, then try again.',
          })
          settleOnboardingAgentAccess(activeBindings.map((binding) => binding.role))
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
          await enableSelections(plan.enable, registry)
        } catch (error) {
          if (cancelled) return
          if (error instanceof StaleOnboardingBindingError) {
            settleOnboardingAgentAccess(plan.enable.map((selection) => selection.role))
            return
          }
          const failure = failureCopy(error)
          if (!failure) {
            // Transport failure: keep the request and try again later.
            schedule()
            return
          }
          failOnboardingAgentAccess({
            ...failure,
            bindings: plan.enable.map((selection) => selection.binding),
          })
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
      // Another run holds the lock; this tab tries again on the next tick.
      if (!ran) schedule()
    }

    void attempt()
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [ready, registry, retryTick])
}
