import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { buttonPrimary } from '../../lib/ui'
import { SYNC_PROVIDER_LABELS } from '../../lib/syncState'
import {
  getWorkspaceProviders,
  useWorkspaceStore,
  type PersonalColor,
  type WorkspaceRole,
} from '../../lib/workspaceRuntime'
import { PERSONAL_COLORS, workspaceIdForRole } from '../../lib/workspaceRegistry'
import { WORKSPACE_LABELS } from '../../lib/workspacePresentation'
import WorkspaceBadge from '../workspaces/WorkspaceBadge'

const COLOR_NAMES: Record<PersonalColor, string> = {
  green: 'Green',
  yellow: 'Yellow',
  orange: 'Orange',
  purple: 'Purple',
  teal: 'Teal',
  slate: 'Slate',
}

type RowStatus = { text: string; connected: boolean }

const formatSyncTime = (timestamp: number | null) => {
  if (!timestamp) return null
  const minutes = Math.round((Date.now() - timestamp) / 60_000)
  if (minutes < 1) return 'synced just now'
  if (minutes < 60) return `synced ${minutes} min ago`
  return `synced ${new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(timestamp)}`
}

// Reads each notebook's own sync binding, so both rows stay accurate while
// only one of them is open.
const useRowStatuses = (refreshKey: unknown) => {
  const registry = useWorkspaceStore((state) => state.registry)
  const [statuses, setStatuses] = useState<Partial<Record<WorkspaceRole, RowStatus>>>({})
  useEffect(() => {
    if (!registry) return
    let cancelled = false
    void Promise.all((['personal', 'team'] as const).map(async (role) => {
      const { sync } = getWorkspaceProviders(workspaceIdForRole(registry, role))
      const provider = await sync.getActiveProviderId()
      // Team connects before it takes notes; Personal may stay on the device.
      if (!provider) return [role, { text: role === 'team' ? 'Not connected' : 'On this device only', connected: false }] as const
      const status = await sync.getActiveProviderStatus()
      const label = SYNC_PROVIDER_LABELS[provider]
      if (!status.connected) return [role, { text: `${label} · Not connected`, connected: false }] as const
      const when = formatSyncTime(status.lastSyncAt)
      return [role, { text: [label, when].filter(Boolean).join(' · '), connected: true }] as const
    })).then((entries) => {
      if (!cancelled) setStatuses(Object.fromEntries(entries))
    }).catch((error) => console.error('[Workspaces] status failed', { error }))
    return () => { cancelled = true }
  }, [registry, refreshKey])
  return statuses
}

type PersonalPaletteProps = { value: PersonalColor; onChange: (color: PersonalColor) => void }

const PersonalPalette = ({ value, onChange }: PersonalPaletteProps) => {
  const name = useId()
  return (
    <fieldset>
      <legend className="sr-only">Personal badge color</legend>
      <div className="grid grid-cols-2 gap-1 sm:grid-cols-3">
        {PERSONAL_COLORS.map((color) => (
          <label
            key={color}
            className="workspace-swatch group relative inline-flex min-h-11 cursor-pointer items-center gap-2.5 rounded-xl px-2.5 text-sm text-slate-600 transition hover:bg-[var(--theme-hover)] has-[:checked]:bg-[var(--theme-surface)] has-[:checked]:font-semibold has-[:checked]:text-slate-800 has-[:checked]:shadow-sm has-[:checked]:ring-1 has-[:checked]:ring-[var(--theme-border-strong)] has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--theme-accent-text)]"
          >
            <input
              type="radio"
              name={name}
              value={color}
              checked={value === color}
              onChange={() => onChange(color)}
              className="sr-only"
            />
            <span
              aria-hidden="true"
              data-tone={color}
              // A true swatch of the colour in light, its bright ink in dark;
              // the chosen one carries a check on top of it.
              className={`workspace-tone grid h-6 w-6 shrink-0 place-items-center rounded-full bg-[var(--ws-swatch)] text-[var(--ws-swatch-mark)] ${
                value === color ? 'outline outline-2 outline-offset-2 outline-[var(--ws-swatch)]' : ''
              }`}
            >
              {value === color && (
                <svg viewBox="0 0 12 12" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m2.5 6.2 2.3 2.3 4.7-5" />
                </svg>
              )}
            </span>
            {COLOR_NAMES[color]}
          </label>
        ))}
      </div>
    </fieldset>
  )
}

type WorkspacesSectionProps = {
  role: WorkspaceRole | null
  refreshKey: string
  readyToEdit: boolean
  onActivate: (role: WorkspaceRole) => Promise<boolean>
  children: ReactNode
}

const titleFor = (role: WorkspaceRole) => WORKSPACE_LABELS[role].name
const descriptionFor = (role: WorkspaceRole) => role === 'personal' ? 'Private notebook' : 'Shared notebook'
const workspaceUrl = (role: WorkspaceRole) => `/settings?workspace=${role}`

function WorkspaceStatus({ status }: { status?: RowStatus }) {
  if (!status) return null
  return (
    <span className={`inline-flex w-fit max-w-full items-center gap-1.5 text-xs font-medium ${
      status.connected ? 'text-green-800' : 'text-slate-600'
    }`}>
      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />
      {status.text}
    </span>
  )
}

export default function WorkspacesSection({ role, refreshKey, readyToEdit, onActivate, children }: WorkspacesSectionProps) {
  const personalColor = useWorkspaceStore((state) => state.registry?.personalColor ?? 'green')
  const switching = useWorkspaceStore((state) => state.switching)
  const updatePersonalColor = useWorkspaceStore((state) => state.updatePersonalColor)
  const statuses = useRowStatuses(refreshKey)
  const timelineView = useWorkspaceStore((state) => state.view)
  const [colorError, setColorError] = useState(false)
  const [switchError, setSwitchError] = useState<WorkspaceRole | null>(null)

  const [paletteOpen, setPaletteOpen] = useState(false)
  const paletteId = useId()
  const colorButton = useRef<HTMLButtonElement>(null)

  return (
    <section aria-label="Workspaces" className="space-y-4">
      <div className="settings-card divide-y divide-slate-200 overflow-hidden !p-0">
        {(['personal', 'team'] as const).map((item) => {
          const selected = role === item
          return (
            <div
              key={item}
              className={`relative ${selected ? 'bg-[var(--theme-accent-soft)]' : ''}`}
              onKeyDown={(event) => {
                if (item === 'personal' && paletteOpen && event.key === 'Escape') {
                  event.stopPropagation()
                  setPaletteOpen(false)
                  colorButton.current?.focus()
                }
              }}
            >
              {selected && <span aria-hidden="true" className="absolute inset-y-0 left-0 w-[3px] bg-[var(--theme-accent-text)]" />}
              <div className="flex items-center gap-1 px-2 sm:px-3">
                {item === 'personal' ? (
                  <button
                    ref={colorButton}
                    type="button"
                    className="group/badge relative grid h-11 w-12 shrink-0 place-items-center rounded-xl outline-none hover:bg-[var(--theme-hover)] focus-visible:ring-2 focus-visible:ring-[var(--theme-accent-text)]"
                    aria-label={`Change Personal color (${COLOR_NAMES[personalColor]})`}
                    aria-expanded={paletteOpen}
                    aria-controls={paletteId}
                    title="Change Personal color"
                    onClick={() => setPaletteOpen((open) => !open)}
                  >
                    {/* The badge itself is the colour control: a small
                        drop-down tab on its edge says it opens choices. */}
                    <span className="relative grid place-items-center">
                      <WorkspaceBadge view={item} personalColor={personalColor} />
                      <span
                        aria-hidden="true"
                        className="absolute -bottom-1 -right-1.5 grid h-[15px] w-[15px] place-items-center rounded-full border border-[var(--theme-border-strong)] bg-[var(--theme-surface)] text-[var(--theme-text-soft)] shadow-sm transition group-hover/badge:border-[var(--theme-accent-text)] group-hover/badge:text-[var(--theme-accent-text)]"
                      >
                        <svg viewBox="0 0 8 8" className={`h-2 w-2 transition-transform ${paletteOpen ? 'rotate-180' : ''}`}>
                          <path d="m1.5 3 2.5 2.5L6.5 3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                        </svg>
                      </span>
                    </span>
                  </button>
                ) : null}
                <Link
                  to={workspaceUrl(item)}
                  replace
                  aria-current={selected ? 'true' : undefined}
                  // Team's badge is part of its row link, so focus outlines both;
                  // Personal's badge is its own colour button.
                  className={`group flex min-h-[68px] min-w-0 flex-1 items-center gap-1 rounded-lg py-2 pr-2 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--theme-accent-text)] ${item === 'personal' ? 'pl-2' : ''}`}
                >
                  {item === 'team' && (
                    <span className="grid h-11 w-12 shrink-0 place-items-center">
                      <WorkspaceBadge view={item} personalColor={personalColor} />
                    </span>
                  )}
                  <span className={`flex min-w-0 flex-1 flex-col items-start justify-center gap-y-1 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-x-3 ${item === 'team' ? 'pl-2' : ''}`}>
                  <span>
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="text-base font-semibold text-slate-700 [@media(hover:hover)]:group-hover:underline">{titleFor(item)}</span>
                      {/* Which notebook the timeline shows, so choosing the
                          other one here never reads as having switched. */}
                      {timelineView === item && (
                        <span className="rounded-full border border-[var(--theme-border-strong)] px-2 py-px text-[11px] font-semibold text-slate-600">
                          Open in timeline
                        </span>
                      )}
                    </span>
                    <span className="block text-sm text-slate-500">{descriptionFor(item)}</span>
                  </span>
                  <WorkspaceStatus status={statuses[item]} />
                  </span>
                </Link>
              </div>
              {item === 'personal' && (
                <div
                  id={paletteId}
                  hidden={!paletteOpen}
                  className="border-t border-slate-200 py-2 pl-[58px] pr-3 sm:pl-[62px]"
                >
                  <PersonalPalette value={personalColor} onChange={(color) => {
                    setColorError(false)
                    void updatePersonalColor(color).catch(() => setColorError(true))
                  }} />
                  {colorError && <p role="alert" className="text-sm text-rose-600">Could not save the color. Try again.</p>}
                </div>
              )}
            </div>
          )
        })}
      </div>
      {role && (
        <section className="space-y-3" aria-labelledby={`settings-workspace-${role}`}>
          {/* Names whose cards follow, rather than repeating the row title
              as a second centred heading. */}
          <div className="mx-4 flex items-center gap-2 pt-1 sm:mx-1">
            <WorkspaceBadge view={role} personalColor={personalColor} size="option" />
            {/* Focused programmatically after a switch; keyboard users land
                here without a ring around plain text. */}
            <h2 id={`settings-workspace-${role}`} tabIndex={-1} className="scroll-mt-24 text-sm font-semibold text-slate-700 outline-none">{titleFor(role)}</h2>
            {readyToEdit && <span aria-hidden="true" className="text-sm text-slate-500">· sync and data</span>}
          </div>
          {readyToEdit ? children : (
            <div className="settings-card space-y-3">
              <p className="text-sm text-slate-600">
                {/* The row badge already says which notebook is open; only the
                    read-only All view needs naming here. */}
                {timelineView === 'all' && 'The timeline is in read-only All view. '}
                Switch to {titleFor(role)} to manage its sync and notes.
              </p>
              <button type="button" className={`${buttonPrimary} min-h-11`} disabled={switching} onClick={() => {
                setSwitchError(null)
                void onActivate(role).then((opened) => {
                  if (!opened) setSwitchError(role)
                }, () => setSwitchError(role))
              }}>
                {switching ? 'Opening workspace…' : `Switch to ${titleFor(role)}`}
              </button>
              {switchError === role && <p role="alert" className="text-sm text-rose-600">Could not open {titleFor(role)}. Try again.</p>}
            </div>
          )}
        </section>
      )}
    </section>
  )
}
