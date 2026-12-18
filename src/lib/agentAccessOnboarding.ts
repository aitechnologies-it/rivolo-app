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

export type OnboardingBinding = {
  role: AgentAccessWorkspaceRole
  workspaceId: string
  accountId: string
  targetGeneration: number
}

const isValidBinding = (value: unknown): value is OnboardingBinding => {
  if (!value || typeof value !== 'object') return false
  const entry = value as Partial<OnboardingBinding>
  return (
    isRole(entry.role) &&
    typeof entry.workspaceId === 'string' && entry.workspaceId.length > 0 &&
    typeof entry.accountId === 'string' && entry.accountId.length > 0 &&
    typeof entry.targetGeneration === 'number' && Number.isFinite(entry.targetGeneration)
  )
}

const bindingsFrom = (value: unknown): OnboardingBinding[] => {
  if (!Array.isArray(value)) return []
  const seen = new Set<AgentAccessWorkspaceRole>()
  const result: OnboardingBinding[] = []
  for (const item of value) {
    if (!isValidBinding(item) || seen.has(item.role)) continue
    seen.add(item.role)
    result.push({
      role: item.role,
      workspaceId: item.workspaceId,
      accountId: item.accountId,
      targetGeneration: item.targetGeneration,
    })
  }
  return result
}

export type OnboardingRequest = {
  roles: AgentAccessWorkspaceRole[]
  bindings: OnboardingBinding[]
  startedAt: number
  expired: boolean
}

export type OnboardingFailure = {
  roles: AgentAccessWorkspaceRole[]
  bindings: OnboardingBinding[]
  code: string | null
  message: string
  at: number
}

// Records the exact workspaces bound by the first-run sign-in, including each
// workspace's account and targetGeneration so changed or skipped targets can
// never be enabled automatically.
export const requestOnboardingAgentAccess = (bindings: OnboardingBinding[]) => {
  const unique = bindingsFrom(bindings)
  if (!unique.length) return
  writeJson(PENDING_KEY, {
    roles: unique.map((binding) => binding.role),
    bindings: unique,
    startedAt: Date.now(),
  })
  removeItem(FAILURE_KEY)
  try {
    sessionStore()?.removeItem(DISMISSED_KEY)
  } catch {
    // Nothing else to clear.
  }
}

export const onboardingRequest = (): OnboardingRequest | null => {
  const value = readJson<{ bindings?: unknown; startedAt?: unknown }>(PENDING_KEY)
  if (!value) return null
  const bindings = bindingsFrom(value.bindings)
  if (!bindings.length) {
    // Reject legacy role-only records that lack verified workspace/account/generation bindings.
    removeItem(PENDING_KEY)
    return null
  }
  const startedAt = typeof value.startedAt === 'number' ? value.startedAt : Date.now()
  return {
    roles: bindings.map((binding) => binding.role),
    bindings,
    startedAt,
    expired: Date.now() - startedAt > REQUEST_TTL_MS,
  }
}

export const pendingOnboardingRoles = (): AgentAccessWorkspaceRole[] =>
  onboardingRequest()?.roles ?? []

export type OnboardingEnableSelection = {
  role: AgentAccessWorkspaceRole
  workspaceId: string
  target: AgentAccessEnableTarget
  binding: OnboardingBinding
}

export type OnboardingEnablePlan = {
  enable: OnboardingEnableSelection[]
  waiting: AgentAccessWorkspaceRole[]
  stale: AgentAccessWorkspaceRole[]
}

export const matchesOnboardingBinding = (
  binding: OnboardingBinding,
  candidate: WorkspaceAgentCandidate | undefined,
): boolean => {
  if (!candidate) return false
  if (candidate.workspaceId !== binding.workspaceId) return false
  if (candidate.provider !== 'onedrive') return false
  if (candidate.accountId !== binding.accountId) return false
  if (candidate.targetGeneration !== binding.targetGeneration) return false
  return true
}

// Only notebooks whose workspace, account, and targetGeneration still match
// the original first-run sign-in remain eligible. Changed targets become stale
// and are dropped rather than enabled automatically.
export const planOnboardingAgentEnable = (
  bindings: OnboardingBinding[],
  candidates: Record<AgentAccessWorkspaceRole, WorkspaceAgentCandidate>,
): OnboardingEnablePlan => {
  const plan: OnboardingEnablePlan = { enable: [], waiting: [], stale: [] }
  for (const binding of bindings) {
    const candidate = candidates[binding.role]
    if (!matchesOnboardingBinding(binding, candidate)) {
      plan.stale.push(binding.role)
      continue
    }
    if (candidate.ready && candidate.enableTarget) {
      plan.enable.push({
        role: binding.role,
        workspaceId: candidate.workspaceId,
        target: candidate.enableTarget,
        binding,
      })
    } else {
      plan.waiting.push(binding.role)
    }
  }
  return plan
}

// An enabled, stale, or reported role is settled; only a role still waiting
// for its notebook stays in the request.
export const settleOnboardingAgentAccess = (roles: AgentAccessWorkspaceRole[]) => {
  const pending = readJson<{ bindings?: unknown; startedAt?: unknown }>(PENDING_KEY)
  const current = bindingsFrom(pending?.bindings)
  if (!current.length) {
    if (pending) removeItem(PENDING_KEY)
    return
  }
  const settled = new Set(roles)
  const remaining = current.filter((binding) => !settled.has(binding.role))
  if (!remaining.length) {
    removeItem(PENDING_KEY)
    return
  }
  writeJson(PENDING_KEY, {
    roles: remaining.map((binding) => binding.role),
    bindings: remaining,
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
// and offers a retry bound to the original sign-in targets.
export const failOnboardingAgentAccess = (failure: {
  bindings: OnboardingBinding[]
  code?: string | null
  message: string
}) => {
  const bindings = bindingsFrom(failure.bindings)
  if (!bindings.length) return
  writeJson(FAILURE_KEY, {
    roles: bindings.map((binding) => binding.role),
    bindings,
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
  if (!value) return null
  const bindings = bindingsFrom(value.bindings)
  if (!bindings.length || typeof value.message !== 'string') {
    // Reject legacy role-only failure records lacking consent bindings.
    removeItem(FAILURE_KEY)
    return null
  }
  return {
    roles: bindings.map((binding) => binding.role),
    bindings,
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

// Retrying reopens the request with the original consent bindings.
export const retryOnboardingAgentAccess = () => {
  const failure = onboardingAgentFailure()
  if (!failure) return
  clearOnboardingAgentFailure()
  requestOnboardingAgentAccess(failure.bindings)
  window.dispatchEvent(new Event(AGENT_ACCESS_ONBOARDING_RETRY_EVENT))
  window.dispatchEvent(new Event(AGENT_ACCESS_ONBOARDING_EVENT))
}
