import { useId, useMemo, useState } from 'react'
import {
  agentAccessTargetLabel,
  RIVOLO_MCP_ENDPOINT,
  type AgentAccessMember,
  type AgentAccessProfile,
  type AgentAccessViewState,
  type AgentAccessWorkspaceRole,
} from '../../lib/agentAccess'
import { buildAgentSetupPrompt } from '../../lib/agentSetupPrompt'
import { SYNC_PROVIDER_LABELS } from '../../lib/syncState'
import { buttonDangerQuiet, buttonPrimary, buttonSecondary } from '../../lib/ui'
import {
  profileMatchesCandidate,
  type LegacyProfileRoleResolution,
  type WorkspaceAgentCandidate,
} from '../../lib/workspaceAgentAccess'
import { WORKSPACE_LABELS } from '../../lib/workspacePresentation'
import type { PersonalColor } from '../../lib/workspaceRegistry'
import type { AgentAccessSetupFailure } from '../../routes/settings/useAgentAccess'
import AgentAccessTokensPanel from './AgentAccessTokensPanel'
import DisclosureSummary from './DisclosureSummary'
import WorkspaceBadge from '../workspaces/WorkspaceBadge'

type WorkspaceAgentAccessSectionProps = {
  view: AgentAccessViewState
  actionStatus?: string | null
  busy: boolean
  online: boolean
  advanced: boolean
  personalColor: PersonalColor
  candidates: Record<AgentAccessWorkspaceRole, WorkspaceAgentCandidate> | null
  legacyRole: LegacyProfileRoleResolution | null
  setupFailure: AgentAccessSetupFailure | null
  onChooseLegacyRole: (role: AgentAccessWorkspaceRole) => void
  onEnableSelected: (roles: AgentAccessWorkspaceRole[]) => void | Promise<void>
  onRemoveRole: (role: AgentAccessWorkspaceRole) => void | Promise<void>
  onDisableAll: () => void | Promise<void>
  onRetryStatus: () => void | Promise<void>
  onOpenWorkspaceSync: (role: AgentAccessWorkspaceRole) => void
  onMigrateRoleDaily: (role: AgentAccessWorkspaceRole) => void | Promise<void>
}

const ROLES: readonly AgentAccessWorkspaceRole[] = ['personal', 'team']

const profileSummaryLine = (profile: AgentAccessProfile) =>
  [
    SYNC_PROVIDER_LABELS[profile.provider],
    profile.providerEmail ?? profile.providerName ?? null,
    agentAccessTargetLabel(profile),
  ]
    .filter(Boolean)
    .join(' · ')

const candidateSummaryLine = (candidate: WorkspaceAgentCandidate) => {
  if (!candidate.provider) {
    return candidate.role === 'team' ? 'Not connected' : 'On this device only'
  }
  return [
    SYNC_PROVIDER_LABELS[candidate.provider],
    candidate.accountLabel,
    candidate.targetLabel,
  ]
    .filter(Boolean)
    .join(' · ')
}

export default function WorkspaceAgentAccessSection({
  view,
  actionStatus,
  busy,
  online,
  advanced,
  personalColor,
  candidates,
  legacyRole,
  setupFailure,
  onChooseLegacyRole,
  onEnableSelected,
  onRemoveRole,
  onDisableAll,
  onRetryStatus,
  onOpenWorkspaceSync,
  onMigrateRoleDaily,
}: WorkspaceAgentAccessSectionProps) {
  const headingId = useId()
  const [copyStatus, setCopyStatus] = useState<string | null>(null)
  // Explicit opt-in: workspaces start unchecked until the user chooses them.
  const [chosenRoles, setChosenRoles] = useState<AgentAccessWorkspaceRole[]>([])
  const [previousViewState, setPreviousViewState] = useState(view.state)
  if (view.state !== previousViewState) {
    setPreviousViewState(view.state)
    if (view.state === 'enabled' && chosenRoles.length) setChosenRoles([])
  }
  const prunedRoles = candidates
    ? chosenRoles.filter((role) => candidates[role].ready)
    : chosenRoles
  if (prunedRoles.length !== chosenRoles.length) {
    setChosenRoles(prunedRoles)
  }

  const activeMembersByRole = useMemo(() => {
    const map: Partial<Record<AgentAccessWorkspaceRole, AgentAccessMember>> = {}
    if (view.state !== 'enabled') return map
    if (view.mode === 'connection' && view.members?.length) {
      for (const member of view.members) map[member.role] = member
      return map
    }
    if (legacyRole === 'personal' || legacyRole === 'team') {
      map[legacyRole] = { role: legacyRole, profile: view.profile }
    }
    return map
  }, [legacyRole, view])

  const enabledRoles = ROLES.filter((role) => Boolean(activeMembersByRole[role]))
  const legacyAmbiguous =
    view.state === 'enabled' && view.mode !== 'connection' && legacyRole === 'ambiguous'

  const selectingInitialRoles = view.state === 'disabled'
  const needsWorkspaceSync = selectingInitialRoles && candidates && !ROLES.some(role => candidates[role].ready)
  const selectedRoles = ROLES.filter((role) => candidates?.[role].ready && chosenRoles.includes(role))
  const enabledRolesReady = enabledRoles.every((role) => candidates?.[role].ready)
  const hasChangedTarget = enabledRoles.some((role) => {
    const member = activeMembersByRole[role]
    const candidate = candidates?.[role]
    return member && candidate?.ready && !profileMatchesCandidate(member.profile, candidate)
  })
  const hasAddableWorkspace = enabledRoles.length > 0 &&
    ROLES.some((role) => !activeMembersByRole[role] && candidates?.[role].ready)
  const sameRoles = (left: readonly AgentAccessWorkspaceRole[], right: readonly AgentAccessWorkspaceRole[]) =>
    left.length === right.length && left.every((role) => right.includes(role))
  const canRetry = Boolean(
    setupFailure &&
      setupFailure.requestedRoles.every((role) => candidates?.[role].ready) &&
      enabledRoles.every((role) => setupFailure.requestedRoles.includes(role)) &&
      (!selectingInitialRoles || sameRoles(selectedRoles, setupFailure.requestedRoles)),
  )

  const badgeLabel =
    view.state === 'loading'
      ? 'Checking'
      : view.state === 'error'
        ? 'Unavailable'
        : view.state === 'disabled'
          ? 'Disabled'
          : enabledRoles.length === 2
            ? 'Personal & Team'
            : enabledRoles.length === 1
              ? `${WORKSPACE_LABELS[enabledRoles[0]].name} only`
              : 'Enabled'

  const tokenOwnerKey =
    view.state === 'enabled'
      ? `${view.connectionId ?? view.profile.profileId}:${enabledRoles.join(',')}`
      : null

  const copyEndpoint = async () => {
    try {
      await navigator.clipboard.writeText(RIVOLO_MCP_ENDPOINT)
      setCopyStatus('Copied.')
    } catch {
      setCopyStatus('Copy failed. Select the endpoint and copy it manually.')
    }
  }

  const copySetupPrompt = async () => {
    try {
      await navigator.clipboard.writeText(buildAgentSetupPrompt())
      setCopyStatus('Setup prompt copied. Replace the token placeholder before connecting.')
    } catch {
      setCopyStatus('Could not copy the setup prompt. Try again.')
    }
  }

  const showSelectionControls =
    (view.state === 'disabled' || view.state === 'enabled') && !legacyAmbiguous

  return (
    <section
      id="settings-agent-access"
      aria-labelledby={headingId}
      className="settings-card scroll-mt-2 sm:scroll-mt-20"
    >
      <div>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h2 id={headingId} className="settings-title">
            Agent access
          </h2>
          <span
            className={`inline-flex items-center gap-1.5 text-xs font-semibold before:h-1.5 before:w-1.5 before:rounded-full before:bg-current ${
            view.state === 'enabled'
              ? 'text-green-800'
              : view.state === 'error'
                ? 'text-amber-800'
                : 'text-slate-600'
          }`}
          >
            {badgeLabel}
          </span>
        </div>
        <p className="mt-0.5 text-sm text-slate-500">
          Choose which notebooks external tools can access.
        </p>
        {needsWorkspaceSync && (
          <p className="mt-2 text-sm text-slate-600">Connect cloud sync for the notebook you want to share.</p>
        )}
      </div>

      {view.state === 'loading' && (
        <p className="mt-3 text-xs text-slate-500" role="status">
          Checking Agent access…
        </p>
      )}

      {view.state === 'error' && (
        <div className="mt-3 space-y-2" role="alert">
          <p className="text-xs text-rose-700">{view.message}</p>
          <button
            className={`${buttonSecondary} min-h-11`}
            type="button"
            disabled={busy || !online}
            onClick={() => void onRetryStatus()}
          >
            Retry
          </button>
        </div>
      )}

      {legacyAmbiguous && view.state === 'enabled' && (
        <div className="mt-4 space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-3">
          <p className="text-sm font-semibold text-amber-900">
            Identify your existing Agent access notebook
          </p>
          <p className="text-xs text-amber-800">
            This browser already has Agent access enabled for{' '}
            <span className="font-semibold">{profileSummaryLine(view.profile)}</span>. Choose which
            notebook it belongs to before adding another.
          </p>
          <div className="flex flex-wrap gap-2">
            {ROLES.map((role) => (
              <button
                key={role}
                type="button"
                className={`${buttonSecondary} min-h-11`}
                disabled={busy}
                onClick={() => onChooseLegacyRole(role)}
              >
                This is {WORKSPACE_LABELS[role].name}
              </button>
            ))}
          </div>
        </div>
      )}

      {showSelectionControls && candidates && (
        <div className="mt-3 divide-y divide-slate-200 border-y border-slate-200">
          {ROLES.map((role) => {
            const candidate = candidates[role]
            const member = activeMembersByRole[role]
            const matched = member ? profileMatchesCandidate(member.profile, candidate) : false
            const needsDailyMove = Boolean(
              member &&
                matched &&
                member.profile.provider !== 'onedrive' &&
                !member.profile.dailyFolderId &&
                candidate.daily &&
                candidate.dailyFolderId,
            )

            const rowBadge = member
              ? matched
                ? { text: 'Enabled', className: 'bg-green-200 text-green-800' }
                : { text: 'Target changed', className: 'bg-amber-100 text-amber-800' }
              : candidate.ready
                ? { text: 'Ready', className: 'bg-[var(--theme-accent-soft)] text-[var(--theme-accent-muted-text)]' }
                : {
                    text: candidate.provider ? 'Needs sync' : role === 'team' ? 'Not connected' : 'On device',
                    className: 'bg-slate-200 text-slate-600',
                  }

            const showNotReadyReason = !candidate.ready && candidate.notReadyReason &&
              !(needsWorkspaceSync && role === 'personal' && !candidate.provider)
            const details = (
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <WorkspaceBadge view={role} personalColor={personalColor} size="option" />
                  <span className="text-sm font-semibold text-slate-700">{candidate.label}</span>
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${rowBadge.className}`}>
                    {rowBadge.text}
                  </span>
                </div>
                {(candidate.ready || candidate.provider) && (
                  <p className="mt-1 break-words text-xs text-slate-600">{candidateSummaryLine(candidate)}</p>
                )}
                {member && !matched && (
                  <p className="mt-1 break-words text-xs text-amber-800">
                    Agent access currently uses {profileSummaryLine(member.profile)}.
                  </p>
                )}
                {showNotReadyReason && (
                  <p className="mt-1 text-xs text-slate-500">{candidate.notReadyReason}</p>
                )}
              </div>
            )
            const syncButton = !candidate.ready && (
              <button
                type="button"
                className={`${buttonSecondary} min-h-11 shrink-0`}
                aria-label={candidate.provider ? `Open ${candidate.label} sync` : `Connect ${candidate.label}`}
                disabled={busy}
                onClick={() => onOpenWorkspaceSync(role)}
              >
                {candidate.provider ? 'Open sync' : 'Connect'}
              </button>
            )

            return (
              // Unboxed rows; on phones the action takes its own line so the
              // description keeps the full width.
              <div key={role} className="py-3">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
                  {selectingInitialRoles ? (
                    <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5">
                      <input
                        type="checkbox"
                        aria-label={`Include ${candidate.label} in Agent access`}
                        className="settings-checkbox mt-0.5 h-5 w-5 shrink-0 cursor-pointer disabled:cursor-not-allowed"
                        checked={selectedRoles.includes(role)}
                        disabled={!candidate.ready || busy}
                        onChange={(event) => {
                          const checked = event.target.checked
                          setChosenRoles((current) =>
                            checked
                              ? (current.includes(role) ? current : [...current, role])
                              : current.filter((item) => item !== role),
                          )
                        }}
                      />
                      {details}
                    </label>
                  ) : details}
                  <div className="flex justify-end empty:hidden sm:shrink-0">
                  {member ? (
                    <button
                      type="button"
                      aria-label={`Remove ${candidate.label}`}
                      className={`${buttonDangerQuiet} min-h-11 shrink-0`}
                      disabled={busy || !online}
                      onClick={() => void onRemoveRole(role)}
                    >
                      Remove
                    </button>
                  ) : !candidate.ready ? syncButton : view.state === 'enabled' && enabledRoles.length > 0 && (
                    <button
                      type="button"
                      aria-label={`Add ${candidate.label}`}
                      className={`${buttonSecondary} min-h-11 shrink-0`}
                      disabled={busy || !online || !enabledRolesReady || hasChangedTarget}
                      onClick={() => void onEnableSelected(ROLES.filter((other) => other === role || activeMembersByRole[other]))}
                    >
                      Add
                    </button>
                  )}
                  </div>
                </div>
                {member && syncButton && <div className="mt-2">{syncButton}</div>}
                {needsDailyMove && (
                  <button
                    type="button"
                    className={`${buttonSecondary} mt-2 min-h-11`}
                    disabled={busy || !online}
                    onClick={() => void onMigrateRoleDaily(role)}
                  >
                    Move {candidate.label} to daily sync
                  </button>
                )}
              </div>
            )
          })}
        </div>
      )}

      {setupFailure && (
        <div
          className="mt-3 space-y-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800"
          role="alert"
        >
          <p className="font-semibold">
            {setupFailure.role
              ? `${WORKSPACE_LABELS[setupFailure.role].name}${
                  setupFailure.provider ? ` (${SYNC_PROVIDER_LABELS[setupFailure.provider]})` : ''
                } could not be verified`
              : 'Agent access could not be updated'}
          </p>
          <p>{setupFailure.message}</p>
          {view.state === 'enabled' && (
            <p className="text-rose-700">
              Your existing Agent access was not changed and remains usable.
            </p>
          )}
          <div className="flex flex-wrap gap-2 pt-1">
            {showSelectionControls && canRetry && (
              <button
                type="button"
                className={`${buttonSecondary} min-h-11`}
                disabled={busy || !online}
                onClick={() => void onEnableSelected(setupFailure.requestedRoles)}
              >
                Retry
              </button>
            )}
            {setupFailure.role && (
              <button
                type="button"
                className={`${buttonSecondary} min-h-11`}
                disabled={busy}
                onClick={() => onOpenWorkspaceSync(setupFailure.role!)}
              >
                {setupFailure.needsReconnect
                  ? `Reconnect ${WORKSPACE_LABELS[setupFailure.role].name}`
                  : `Open ${WORKSPACE_LABELS[setupFailure.role].name} sync`}
              </button>
            )}
          </div>
        </div>
      )}

      {selectingInitialRoles && (
        <div className="mt-3 space-y-2">
          <button
            type="button"
            className={`${buttonPrimary} min-h-11 w-full sm:w-auto`}
            disabled={busy || !online || selectedRoles.length === 0}
            onClick={() => void onEnableSelected(selectedRoles)}
          >
            {busy ? 'Enabling…' : 'Enable Agent access'}
          </button>
          {!needsWorkspaceSync && candidates && selectedRoles.length === 0 && (
            <p className="text-xs text-slate-600">Select at least one notebook.</p>
          )}
        </div>
      )}

      {view.state === 'enabled' && hasChangedTarget && (
        <button
          type="button"
          className={`${buttonPrimary} mt-3 min-h-11 w-full sm:w-auto`}
          disabled={busy || !online || !enabledRolesReady}
          onClick={() => void onEnableSelected(enabledRoles)}
        >
          {busy ? 'Updating…' : 'Update Agent access'}
        </button>
      )}

      {view.state === 'enabled' && hasAddableWorkspace && (
        <p className="mt-3 text-xs text-slate-500">
          {hasChangedTarget
            ? 'Update the changed notebook target before adding another.'
            : !enabledRolesReady
              ? 'Restore sync for the enabled notebook before adding another.'
              : 'Reconnect existing clients or create a new token to give them access to an added notebook.'}
        </p>
      )}

      {view.state === 'enabled' && tokenOwnerKey && (
        <div className="mt-4 space-y-4">
          {advanced && (
            <details className="settings-disclosure">
              <DisclosureSummary>Connection details</DisclosureSummary>
              <dl className="grid gap-2 text-xs text-slate-600 sm:grid-cols-2">
                {view.connectionId && (
                  <div className="min-w-0">
                    <dt className="font-semibold text-slate-500">Connection ID</dt>
                    <dd className="break-all">{view.connectionId}</dd>
                  </div>
                )}
                {(view.members?.length ? view.members : [{ role: null, profile: view.profile }]).map(
                  (entry) => (
                    <div key={entry.profile.profileId} className="min-w-0">
                      <dt className="font-semibold text-slate-500">
                        {entry.role ? `${WORKSPACE_LABELS[entry.role].name} profile` : 'Profile ID'}
                      </dt>
                      <dd className="break-all">
                        {agentAccessTargetLabel(entry.profile)} ({entry.profile.profileId})
                      </dd>
                    </div>
                  ),
                )}
              </dl>
            </details>
          )}

          <AgentAccessTokensPanel
            key={tokenOwnerKey}
            profileId={tokenOwnerKey}
            online={online}
            advanced={advanced}
          />
        </div>
      )}

      {(view.message || (view.state === 'enabled' && actionStatus)) && view.state !== 'error' && (
        <p className="mt-3 text-xs text-slate-500" role="status">
          {view.message || actionStatus}
        </p>
      )}

      <div className="mt-4 space-y-3 border-t border-slate-200 pt-2">
        {advanced && (
          <details className="settings-disclosure">
            <DisclosureSummary>MCP endpoint</DisclosureSummary>
            <div className="mt-1 flex flex-col gap-2 sm:flex-row">
              <code className="min-h-11 min-w-0 flex-1 break-all rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700">
                {RIVOLO_MCP_ENDPOINT}
              </code>
              <button
                className={`${buttonSecondary} min-h-11 shrink-0`}
                type="button"
                onClick={() => void copyEndpoint()}
              >
                Copy endpoint
              </button>
            </div>
          </details>
        )}
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <button
            className={`${view.state === 'enabled' ? buttonPrimary : buttonSecondary} min-h-11 w-full sm:w-auto`}
            type="button"
            onClick={() => void copySetupPrompt()}
          >
            Copy setup prompt
          </button>
          {view.state === 'enabled' && enabledRoles.length !== 1 && (
            <button
              className={`${buttonDangerQuiet} min-h-11`}
              type="button"
              disabled={busy || !online}
              onClick={() => void onDisableAll()}
            >
              {busy ? 'Disabling…' : 'Disable Agent access'}
            </button>
          )}
        </div>
        {copyStatus && (
          <p className="text-xs text-slate-500" role="status">
            {copyStatus}
          </p>
        )}
      </div>
    </section>
  )
}
