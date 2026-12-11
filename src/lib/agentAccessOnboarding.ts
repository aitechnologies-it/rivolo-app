import type { AgentAccessEnableTarget, AgentAccessWorkspaceRole } from './agentAccess'
import type { WorkspaceAgentCandidate } from './workspaceAgentAccess'

// The first-run Microsoft sign-in can turn Agent access on without a visit to
// Settings. Only that sign-in writes the request, and only once per browser:
// a later reconnect never re-enables what the user turned off.
const PENDING_KEY = 'rivolo.agent-access.onboarding'
const FAILURE_KEY = 'rivolo.agent-access.onboarding-failure'
const DISMISSED_KEY = 'rivolo.agent-access.onboarding-failure-dismissed'
// The daily folder normally exists after the first sync; a request older than
// this no longer matches a sign-in the user remembers.
const REQUEST_TTL_MS = 2 * 24 * 60 * 60 * 1000

export const AGENT_ACCESS_ONBOARDING_EVENT = 'rivolo:agent-access-onboarding'
export const AGENT_ACCESS_ONBOARDING_RETRY_EVENT = 'rivolo:agent-access-onboarding-retry'

const storage = (): Storage | null => {
  try {
    return window.localStorage
  } catch {
    return null
  }
}

const sessionStore = (): Storage | null => {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

const readJson = <T,>(key: string): T | null => {
  try {
    const raw = storage()?.getItem(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

const writeJson = (key: string, value: unknown) => {
  try {
    storage()?.setItem(key, JSON.stringify(value))
  } catch {
    // Storage is unavailable; the request is simply not kept.
  }
}

const removeItem = (key: string) => {
  try {
    storage()?.removeItem(key)
  } catch {
    // Nothing else to clear.
  }
}

const isRole = (value: unknown): value is AgentAccessWorkspaceRole =>
  value === 'personal' || value === 'team'

const rolesFrom = (value: unknown): AgentAccessWorkspaceRole[] =>
  Array.isArray(value) ? [...new Set(value.filter(isRole))] : []

export type OnboardingRequest = {
  roles: AgentAccessWorkspaceRole[]
  startedAt: number
  expired: boolean
}

export type OnboardingFailure = {
  roles: AgentAccessWorkspaceRole[]
  code: string | null
  message: string
  at: number
}

// Records what the first-run sign-in set up, so the app can enable those
// notebooks once their daily folder exists.
export const requestOnboardingAgentAccess = (roles: AgentAccessWorkspaceRole[]) => {
  const unique = rolesFrom(roles)
  if (!unique.length) return
  writeJson(PENDING_KEY, { roles: unique, startedAt: Date.now() })
  removeItem(FAILURE_KEY)
  try {
    sessionStore()?.removeItem(DISMISSED_KEY)
  } catch {
    // Nothing else to clear.
  }
}

export const onboardingRequest = (): OnboardingRequest | null => {
  const value = readJson<{ roles?: unknown; startedAt?: unknown }>(PENDING_KEY)
  const roles = rolesFrom(value?.roles)
  if (!roles.length) return null
  const startedAt = typeof value?.startedAt === 'number' ? value.startedAt : Date.now()
  return { roles, startedAt, expired: Date.now() - startedAt > REQUEST_TTL_MS }
}

export const pendingOnboardingRoles = (): AgentAccessWorkspaceRole[] =>
  onboardingRequest()?.roles ?? []

export type OnboardingEnableSelection = {
  role: AgentAccessWorkspaceRole
  workspaceId: string
  target: AgentAccessEnableTarget
}

export type OnboardingEnablePlan = {
  enable: OnboardingEnableSelection[]
  waiting: AgentAccessWorkspaceRole[]
}

// A notebook that is not ready yet waits, including one whose connection has
// expired: that is temporary and must not drop the request.
export const planOnboardingAgentEnable = (
  roles: AgentAccessWorkspaceRole[],
  candidates: Record<AgentAccessWorkspaceRole, WorkspaceAgentCandidate>,
): OnboardingEnablePlan => {
  const plan: OnboardingEnablePlan = { enable: [], waiting: [] }
  for (const role of roles) {
    const candidate = candidates[role]
    if (candidate.ready && candidate.enableTarget) {
      plan.enable.push({ role, workspaceId: candidate.workspaceId, target: candidate.enableTarget })
    } else {
      plan.waiting.push(role)
    }
  }
  return plan
}

// An enabled or reported role is settled; only a role still waiting for its
// notebook stays in the request.
export const settleOnboardingAgentAccess = (roles: AgentAccessWorkspaceRole[]) => {
  const pending = readJson<{ roles?: unknown; startedAt?: unknown }>(PENDING_KEY)
  const current = rolesFrom(pending?.roles)
  if (!current.length) return
  const settled = new Set(roles)
  const remaining = current.filter((role) => !settled.has(role))
  if (!remaining.length) {
    removeItem(PENDING_KEY)
    return
  }
  writeJson(PENDING_KEY, {
    roles: remaining,
    startedAt: typeof pending?.startedAt === 'number' ? pending.startedAt : Date.now(),
  })
}

// The user turned access off: never enable these roles later.
export const cancelOnboardingAgentAccess = (roles?: AgentAccessWorkspaceRole[]) => {
  if (roles) {
    settleOnboardingAgentAccess(roles)
    return
  }
  removeItem(PENDING_KEY)
  removeItem(FAILURE_KEY)
  try {
    sessionStore()?.removeItem(DISMISSED_KEY)
  } catch {
    // Nothing else to clear.
  }
}

// A failure is reported, not retried silently: the notice names the notebook
// and offers a retry, and it returns on the next visit until resolved.
export const failOnboardingAgentAccess = (failure: {
  roles: AgentAccessWorkspaceRole[]
  code?: string | null
  message: string
}) => {
  const roles = rolesFrom(failure.roles)
  if (!roles.length) return
  writeJson(FAILURE_KEY, {
    roles,
    code: failure.code ?? null,
    message: failure.message,
    at: Date.now(),
  })
  try {
    sessionStore()?.removeItem(DISMISSED_KEY)
  } catch {
    // Nothing else to clear.
  }
}

export const onboardingAgentFailure = (): OnboardingFailure | null => {
  const value = readJson<Partial<OnboardingFailure>>(FAILURE_KEY)
  const roles = rolesFrom(value?.roles)
  if (!roles.length || typeof value?.message !== 'string') return null
  return {
    roles,
    code: typeof value.code === 'string' ? value.code : null,
    message: value.message,
    at: typeof value.at === 'number' ? value.at : Date.now(),
  }
}

export const clearOnboardingAgentFailure = () => removeItem(FAILURE_KEY)

export const dismissOnboardingAgentFailureForSession = () => {
  try {
    sessionStore()?.setItem(DISMISSED_KEY, '1')
  } catch {
    // The notice simply reappears.
  }
}

export const onboardingAgentFailureDismissed = () => {
  try {
    return sessionStore()?.getItem(DISMISSED_KEY) === '1'
  } catch {
    return false
  }
}

// Retrying reopens the request for the failed notebooks.
export const retryOnboardingAgentAccess = () => {
  const failure = onboardingAgentFailure()
  if (!failure) return
  clearOnboardingAgentFailure()
  requestOnboardingAgentAccess(failure.roles)
  window.dispatchEvent(new Event(AGENT_ACCESS_ONBOARDING_RETRY_EVENT))
  window.dispatchEvent(new Event(AGENT_ACCESS_ONBOARDING_EVENT))
}
