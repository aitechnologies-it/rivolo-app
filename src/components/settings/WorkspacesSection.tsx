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
      <div className="grid w-fit max-w-full grid-cols-2 gap-1">
        {PERSONAL_COLORS.map((color) => (
          <label
            key={color}
            className="workspace-swatch group relative inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-xl px-2.5 text-sm text-slate-700 transition hover:bg-slate-50 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[rgb(var(--theme-accent-rgb)/0.42)]"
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
              className="workspace-tone grid h-6 w-6 place-items-center rounded-full border border-[var(--ws-ring)] bg-[var(--ws-bg)] text-[11px] font-bold text-[var(--ws-ink)]"
            >
              {value === color ? '✓' : ''}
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
  const [colorError, setColorError] = useState(false)
  const [switchError, setSwitchError] = useState<WorkspaceRole | null>(null)

  const [paletteOpen, setPaletteOpen] = useState(false)
  const paletteId = useId()
  const colorButton = useRef<HTMLButtonElement>(null)

  return (
    <section aria-label="Workspaces" className="space-y-4">
      <div className="divide-y divide-slate-200 rounded-2xl border border-slate-200 bg-white shadow-sm">
        {(['personal', 'team'] as const).map((item) => {
          const selected = role === item
          return (
            <div
              key={item}
              className={`first:rounded-t-2xl last:rounded-b-2xl ${selected ? 'bg-[var(--theme-accent-soft)]' : ''}`}
              onKeyDown={(event) => {
                if (item === 'personal' && paletteOpen && event.key === 'Escape') {
                  event.stopPropagation()
                  setPaletteOpen(false)
                  colorButton.current?.focus()
                }
              }}
            >
              <div className="flex items-center gap-1 px-2 sm:px-3">
                {item === 'personal' ? (
                  <button
                    ref={colorButton}
                    type="button"
                    className="relative grid h-11 w-12 shrink-0 place-items-center rounded-lg text-slate-500 hover:text-[var(--theme-accent-muted-text)] focus-visible:ring-2 focus-visible:ring-[var(--theme-accent)]"
                    aria-label={`Change Personal color (${COLOR_NAMES[personalColor]})`}
                    aria-expanded={paletteOpen}
                    aria-controls={paletteId}
                    title="Change Personal color"
                    onClick={() => setPaletteOpen((open) => !open)}
                  >
                    <WorkspaceBadge view={item} personalColor={personalColor} />
                    <svg width="8" height="8" viewBox="0 0 8 8" className="pointer-events-none absolute right-0" aria-hidden="true">
                      <path d="m1 3 3 3 3-3" fill="none" stroke="currentColor" />
                    </svg>
                  </button>
                ) : (
                  <span className="grid h-11 w-12 shrink-0 place-items-center">
                    <WorkspaceBadge view={item} personalColor={personalColor} />
                  </span>
                )}
                <Link
                  to={workspaceUrl(item)}
                  replace
                  aria-current={selected ? 'true' : undefined}
                  className="group flex min-h-[68px] min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg px-2 py-2 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-500"
                >
                  <span>
                    <span className="block text-base font-semibold text-slate-700 group-hover:underline">{titleFor(item)}</span>
                    <span className="block text-sm text-slate-500">{descriptionFor(item)}</span>
                  </span>
                  <WorkspaceStatus status={statuses[item]} />
                </Link>
              </div>
              {item === 'personal' && (
                <div
                  id={paletteId}
                  hidden={!paletteOpen}
                  className="border-t border-slate-200 px-3 py-2"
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
          <h2 id={`settings-workspace-${role}`} tabIndex={-1} className="mx-auto w-fit scroll-mt-24 rounded-sm text-lg font-bold text-slate-700">{titleFor(role)}</h2>
          {readyToEdit ? children : (
            <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-sm text-slate-600">Open {titleFor(role)} in the timeline to manage its sync and notes.</p>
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
