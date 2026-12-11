import type { AgentAccessEnableTarget, AgentAccessWorkspaceRole } from './agentAccess'
import type { WorkspaceAgentCandidate } from './workspaceAgentAccess'

// The first-run Microsoft sign-in can turn Agent access on without a visit to
// Settings. Only that sign-in writes the request, and only once per browser:
// a later reconnect never re-enables what the user turned off.
const PENDING_KEY = 'rivolo.agent-access.onboarding'
const NOTICE_KEY = 'rivolo.agent-access.onboarding-notice'
const REQUEST_TTL_MS = 14 * 24 * 60 * 60 * 1000

export const AGENT_ACCESS_ONBOARDING_EVENT = 'rivolo:agent-access-onboarding'

const storage = (): Storage | null => {
  try {
    return window.localStorage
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

const liveRoles = (value: unknown, startedAt: unknown): AgentAccessWorkspaceRole[] => {
  if (!Array.isArray(value)) return []
  const started = typeof startedAt === 'number' ? startedAt : 0
  if (Date.now() - started > REQUEST_TTL_MS) return []
  return [...new Set(value.filter(isRole))]
}

const readPending = () => {
  const value = readJson<{ roles?: unknown; startedAt?: unknown }>(PENDING_KEY)
  const roles = liveRoles(value?.roles, value?.startedAt)
  if (!roles.length) {
    removeItem(PENDING_KEY)
    return null
  }
  return { roles, startedAt: typeof value?.startedAt === 'number' ? value.startedAt : Date.now() }
}

export type OnboardingEnableSelection = {
  role: AgentAccessWorkspaceRole
  workspaceId: string
  target: AgentAccessEnableTarget
}

export type OnboardingEnablePlan = {
  enable: OnboardingEnableSelection[]
  waiting: AgentAccessWorkspaceRole[]
  unavailable: AgentAccessWorkspaceRole[]
}

// Records what the first-run sign-in set up, so the app can enable those
// notebooks once their daily folder exists.
export const requestOnboardingAgentAccess = (roles: AgentAccessWorkspaceRole[]) => {
  const unique = [...new Set(roles)]
  if (!unique.length) return
  writeJson(PENDING_KEY, { roles: unique, startedAt: Date.now() })
  removeItem(NOTICE_KEY)
}

export const pendingOnboardingRoles = (): AgentAccessWorkspaceRole[] =>
  readPending()?.roles ?? []

// One pass over the roles the sign-in set up: ready notebooks are enabled now,
// connected ones wait for their first sync, and unconnected ones are dropped.
export const planOnboardingAgentEnable = (
  roles: AgentAccessWorkspaceRole[],
  candidates: Record<AgentAccessWorkspaceRole, WorkspaceAgentCandidate>,
): OnboardingEnablePlan => {
  const plan: OnboardingEnablePlan = { enable: [], waiting: [], unavailable: [] }
  for (const role of roles) {
    const candidate = candidates[role]
    if (candidate.ready && candidate.enableTarget) {
      plan.enable.push({ role, workspaceId: candidate.workspaceId, target: candidate.enableTarget })
    } else if (candidate.connected) {
      plan.waiting.push(role)
    } else {
      plan.unavailable.push(role)
    }
  }
  return plan
}

// An enabled, unavailable or reconnect-blocked role is settled; only a role
// still waiting for its notebook stays in the request.
export const settleOnboardingAgentAccess = (roles: AgentAccessWorkspaceRole[]) => {
  const pending = readPending()
  if (!pending) return
  const settled = new Set(roles)
  const remaining = pending.roles.filter((role) => !settled.has(role))
  if (!remaining.length) {
    removeItem(PENDING_KEY)
    return
  }
  writeJson(PENDING_KEY, { roles: remaining, startedAt: pending.startedAt })
}

// A manual opt-out cancels the request too, so a role still waiting for its
// first sync is not enabled later.
export const cancelOnboardingAgentAccess = (roles?: AgentAccessWorkspaceRole[]) => {
  if (roles) {
    settleOnboardingAgentAccess(roles)
    return
  }
  removeItem(PENDING_KEY)
}

// The notice keeps the enablement visible until the user answers it, instead
// of a toast that can pass unnoticed.
export const showOnboardingAgentNotice = (roles: AgentAccessWorkspaceRole[]) => {
  const unique = [...new Set(roles)]
  if (!unique.length) return
  writeJson(NOTICE_KEY, { roles: unique, shownAt: Date.now() })
}

export const onboardingAgentNoticeRoles = (): AgentAccessWorkspaceRole[] => {
  const value = readJson<{ roles?: unknown; shownAt?: unknown }>(NOTICE_KEY)
  const roles = liveRoles(value?.roles, value?.shownAt)
  if (!roles.length) removeItem(NOTICE_KEY)
  return roles
}

export const dismissOnboardingAgentNotice = () => removeItem(NOTICE_KEY)
