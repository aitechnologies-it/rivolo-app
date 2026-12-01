import { useEffect, useId, useState, type ReactNode } from 'react'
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
import { WORKSPACE_LABELS, workspaceTone } from '../../lib/workspacePresentation'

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

const Dot = ({ tone }: { tone: string }) => (
  <span
    aria-hidden="true"
    data-tone={tone}
    className="workspace-tone h-3 w-3 shrink-0 rounded-full border border-[var(--ws-ring)] bg-[var(--ws-ink)]"
  />
)

type PersonalPaletteProps = { value: PersonalColor; onChange: (color: PersonalColor) => void }

const PersonalPalette = ({ value, onChange }: PersonalPaletteProps) => {
  const name = useId()
  return (
    <fieldset>
      <legend className="text-sm font-semibold text-slate-700">Workspace color</legend>
      <p className="mt-1 text-xs text-slate-500">Shown on the Personal badge and its tags in All. Team is always blue.</p>
      <div className="mt-2 flex flex-wrap gap-1">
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
    <span className={`inline-flex w-fit max-w-full items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
      status.connected ? 'bg-green-100 text-green-800' : 'bg-slate-100 text-slate-600'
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

  if (!role) {
    return (
      <section aria-label="Workspaces" className="divide-y divide-slate-200 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
        {(['personal', 'team'] as const).map((item) => (
          <Link
            key={item}
            to={workspaceUrl(item)}
            className="group grid min-h-[84px] grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-3 hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-sky-500 sm:grid-cols-[auto_minmax(0,1fr)_auto_auto] sm:px-5"
          >
            <span className="row-span-2 grid h-10 w-10 place-items-center rounded-xl bg-slate-100 sm:row-span-1">
              <Dot tone={workspaceTone(item, personalColor)} />
            </span>
            <span>
              <span className="block text-base font-semibold text-slate-700">{titleFor(item)}</span>
              <span className="block text-sm text-slate-500">{descriptionFor(item)}</span>
            </span>
            <span className="col-start-2 row-start-2 sm:col-start-3 sm:row-start-1"><WorkspaceStatus status={statuses[item]} /></span>
            <span className="col-start-3 row-span-2 row-start-1 text-2xl leading-none text-slate-400 sm:col-start-4 sm:row-span-1" aria-hidden="true">›</span>
          </Link>
        ))}
      </section>
    )
  }

  return (
    <section className="space-y-4" aria-labelledby={`settings-workspace-${role}`}>
      <div>
        <Link to="/settings" className="inline-flex min-h-11 items-center gap-2 rounded-lg text-sm font-medium text-[var(--theme-accent-text)] hover:underline">
          <span aria-hidden="true">‹</span> Workspaces
        </Link>
        <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3">
            <span className="grid h-11 w-11 place-items-center rounded-xl border border-slate-200 bg-white">
              <Dot tone={workspaceTone(role, personalColor)} />
            </span>
            <div>
              <h2 id={`settings-workspace-${role}`} tabIndex={-1} className="text-xl font-bold text-slate-700">{titleFor(role)}</h2>
              <p className="text-sm text-slate-500">{descriptionFor(role)}</p>
            </div>
          </div>
          <WorkspaceStatus status={statuses[role]} />
        </div>
      </div>
      {readyToEdit ? children : (
        <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <h3 className="font-semibold text-slate-700">Manage {titleFor(role)}</h3>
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
      {role === 'personal' && (
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <PersonalPalette value={personalColor} onChange={(color) => {
            setColorError(false)
            void updatePersonalColor(color).catch(() => setColorError(true))
          }} />
          {colorError && <p role="alert" className="text-sm text-rose-600">Could not save the color. Try again.</p>}
        </div>
      )}
    </section>
  )
}
