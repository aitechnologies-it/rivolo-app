import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import type { AgentAccessWorkspaceRole } from '../../lib/agentAccess'
import {
  AGENT_ACCESS_ONBOARDING_EVENT,
  dismissOnboardingAgentFailureForSession,
  onboardingAgentFailure,
  onboardingAgentFailureDismissed,
  clearOnboardingAgentFailure,
  retryOnboardingAgentAccess,
  type OnboardingFailure,
} from '../../lib/agentAccessOnboarding'

const roleLabel = (role: AgentAccessWorkspaceRole) => (role === 'team' ? 'Team' : 'Personal')

const roleList = (roles: AgentAccessWorkspaceRole[]) => {
  const labels = roles.map(roleLabel)
  if (labels.length <= 1) return labels[0] ?? ''
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`
}

// Agent access is turned on without a Settings visit, and the first-run setup
// says so. Only a failure needs attention here; it stays until resolved or
// hidden for this session.
export default function AgentAccessSetupFailedNotice() {
  const [failure, setFailure] = useState<OnboardingFailure | null>(() =>
    onboardingAgentFailureDismissed() ? null : onboardingAgentFailure(),
  )

  const sync = useCallback(() => {
    setFailure(onboardingAgentFailureDismissed() ? null : onboardingAgentFailure())
  }, [])

  useEffect(() => {
    window.addEventListener(AGENT_ACCESS_ONBOARDING_EVENT, sync)
    window.addEventListener('focus', sync)
    return () => {
      window.removeEventListener(AGENT_ACCESS_ONBOARDING_EVENT, sync)
      window.removeEventListener('focus', sync)
    }
  }, [sync])

  if (!failure) return null

  const reconnect = failure.code === 'AUTH_REQUIRED' || failure.code === 'AUTH_RECONNECT'
  // A duplicate target needs a folder change in Settings; retrying would loop.
  const retryable = failure.code !== 'DUPLICATE_TARGET'

  const hide = () => {
    if (retryable) dismissOnboardingAgentFailureForSession()
    else clearOnboardingAgentFailure()
    setFailure(null)
  }

  return (
    <div
      className="relative z-10 mx-auto w-full px-3 pt-4 sm:w-[min(96%,var(--timeline-width,720px))] sm:px-0 sm:pt-20"
      role="alert"
      aria-live="polite"
    >
      <div className="flex flex-col gap-3 rounded-2xl border border-[var(--theme-warning-border)] bg-[var(--theme-warning-soft)] p-4 text-[var(--theme-warning-text)] shadow-[var(--theme-card-shadow-soft)] sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <p className="text-sm font-semibold leading-5">
            Agent access couldn’t be turned on for {roleList(failure.roles)}.
          </p>
          <p className="mt-1 text-sm leading-5">{failure.message}</p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {reconnect && (
            <Link
              to="/settings#settings-sync"
              className="inline-flex min-h-11 items-center justify-center whitespace-nowrap rounded-full px-3 text-sm font-semibold text-[var(--theme-warning-text)] underline-offset-4 transition hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--theme-accent)] focus-visible:ring-offset-2"
            >
              Reconnect
            </Link>
          )}
          {retryable ? (
            <button
              type="button"
              className="inline-flex min-h-11 flex-1 items-center justify-center whitespace-nowrap rounded-full border border-[var(--theme-warning-border)] bg-[var(--theme-surface)] px-4 text-sm font-semibold text-[var(--theme-warning-text)] shadow-sm transition hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--theme-accent)] focus-visible:ring-offset-2 sm:flex-none"
              onClick={retryOnboardingAgentAccess}
            >
              Try again
            </button>
          ) : (
            <Link
              to="/settings#settings-sync"
              className="inline-flex min-h-11 items-center justify-center whitespace-nowrap rounded-full border border-[var(--theme-warning-border)] bg-[var(--theme-surface)] px-4 text-sm font-semibold text-[var(--theme-warning-text)] shadow-sm transition hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--theme-accent)] focus-visible:ring-offset-2 sm:flex-none"
            >
              Settings
            </Link>
          )}
          <button
            type="button"
            className="inline-flex min-h-11 items-center justify-center rounded-full px-3 text-sm font-semibold text-[var(--theme-warning-text)] transition hover:bg-[rgb(var(--theme-accent-rgb)/0.10)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--theme-accent)] focus-visible:ring-offset-2"
            onClick={hide}
            aria-label="Hide this message for now"
          >
            Hide
          </button>
        </div>
      </div>
    </div>
  )
}
