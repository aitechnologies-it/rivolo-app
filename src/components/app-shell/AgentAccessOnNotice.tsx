import { useCallback, useEffect, useState } from 'react'
import { disableAgentAccess, type AgentAccessWorkspaceRole } from '../../lib/agentAccess'
import {
  AGENT_ACCESS_ONBOARDING_EVENT,
  cancelOnboardingAgentAccess,
  dismissOnboardingAgentNotice,
  onboardingAgentNoticeRoles,
} from '../../lib/agentAccessOnboarding'

const roleLabel = (role: AgentAccessWorkspaceRole) => (role === 'team' ? 'Team' : 'Personal')

const roleList = (roles: AgentAccessWorkspaceRole[]) => {
  const labels = roles.map(roleLabel)
  if (labels.length <= 1) return labels[0] ?? ''
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`
}

// The first-run sign-in turns Agent access on without a Settings visit, so the
// result stays visible here until the user keeps or turns it off.
export default function AgentAccessOnNotice() {
  const [roles, setRoles] = useState<AgentAccessWorkspaceRole[]>(() => onboardingAgentNoticeRoles())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const sync = useCallback(() => setRoles(onboardingAgentNoticeRoles()), [])

  useEffect(() => {
    window.addEventListener(AGENT_ACCESS_ONBOARDING_EVENT, sync)
    window.addEventListener('focus', sync)
    return () => {
      window.removeEventListener(AGENT_ACCESS_ONBOARDING_EVENT, sync)
      window.removeEventListener('focus', sync)
    }
  }, [sync])

  if (!roles.length) return null

  const keepOn = () => {
    dismissOnboardingAgentNotice()
    setRoles([])
  }

  const turnOff = async () => {
    setBusy(true)
    setError(null)
    try {
      await disableAgentAccess()
      cancelOnboardingAgentAccess()
      dismissOnboardingAgentNotice()
      setRoles([])
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Agent access could not be turned off.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="relative z-10 mx-auto w-full px-3 pt-4 sm:w-[min(96%,var(--timeline-width,720px))] sm:px-0 sm:pt-20"
      role="status"
      aria-live="polite"
    >
      <div className="flex flex-col gap-3 rounded-2xl border border-[var(--theme-accent-border)] bg-[var(--theme-accent-soft)] p-4 text-[var(--theme-text)] shadow-[var(--theme-card-shadow-soft)] sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <p className="text-sm font-semibold leading-5">Agent access is on</p>
          <p className="mt-1 text-sm leading-5 text-[var(--theme-text-muted)]">
            Agents you authorize can read and write {roleList(roles)}. Rivolo keeps a copy of your
            Microsoft sign-in on its server until you turn this off.
          </p>
          {error && <p className="mt-1 text-sm leading-5 text-[var(--theme-danger-text)]">{error}</p>}
        </div>
        <div className="flex shrink-0 flex-row items-center gap-2">
          <button
            type="button"
            className="inline-flex min-h-11 flex-1 items-center justify-center whitespace-nowrap rounded-full border border-[var(--theme-danger-border)] bg-[var(--theme-surface)] px-4 text-sm font-semibold text-[var(--theme-danger-text)] shadow-sm transition hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--theme-accent)] focus-visible:ring-offset-2 order-2 sm:flex-none"
            onClick={() => { void turnOff() }}
            disabled={busy}
          >
            {busy ? 'Turning off…' : 'Turn off'}
          </button>
          <button
            type="button"
            className="inline-flex min-h-11 flex-1 items-center justify-center whitespace-nowrap rounded-full border border-[var(--theme-border)] bg-[var(--theme-surface)] px-4 text-sm font-semibold text-[var(--theme-text-muted)] shadow-sm transition hover:brightness-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--theme-accent)] focus-visible:ring-offset-2 order-1 sm:flex-none"
            onClick={keepOn}
            disabled={busy}
          >
            Keep on
          </button>
        </div>
      </div>
    </div>
  )
}
