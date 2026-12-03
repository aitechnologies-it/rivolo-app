import { useId, useState } from 'react'
import type { TeamNotebookDefault } from '../../lib/deploymentPolicy'
import { validateOneDriveTarget } from '../../lib/oneDrive'
import { claimPrimaryTabForSync } from '../../lib/tabSyncCoordinator'
import { buttonPrimary, buttonSecondary } from '../../lib/ui'
import { findNotebookTargetConflict, getWorkspaceProviders } from '../../lib/workspaceRuntime'

type TeamNotebookSetupProps = {
  // The Team workspace, whether or not the Timeline shows it.
  workspaceId: string
  // The deployment's Team folder, or null when it names none: then the
  // person enters the folder link first.
  notebook: TeamNotebookDefault | null
  online: boolean
}

// First connection of the Team workspace to the deployment's shared OneDrive
// folder. Other providers and folders stay available in the list below.
export default function TeamNotebookSetup({ workspaceId: teamId, notebook, online }: TeamNotebookSetupProps) {
  const defaultFolder = notebook?.folder ?? ''
  const [folder, setFolder] = useState(defaultFolder)
  const [draft, setDraft] = useState(defaultFolder)
  const [editing, setEditing] = useState(!defaultFolder)
  const [status, setStatus] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const formId = useId()
  const customFolder = Boolean(folder) && folder !== defaultFolder

  const validateFolder = async (value: string) => {
    const target = validateOneDriveTarget(value)
    const conflict = await findNotebookTargetConflict('onedrive', target, teamId)
    if (conflict) throw new Error(conflict)
    return target
  }

  const applyFolder = async () => {
    setStatus(null)
    try {
      setFolder(await validateFolder(draft))
      setEditing(false)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Enter a OneDrive folder link or path.')
    }
  }

  const connect = async () => {
    setStatus(null)
    if (!online) {
      setStatus('Connect to the internet to link the Team notebook.')
      return
    }
    const blocked = claimPrimaryTabForSync()
    if (blocked) {
      setStatus(blocked)
      return
    }
    setBusy(true)
    // The folder and sign-in go to Team by its ID, so a change of selection
    // or Timeline during the checks below cannot move them.
    const { oneDriveState, oneDriveAuth } = getWorkspaceProviders(teamId)
    try {
      // A folder typed but not yet applied is the one meant.
      const target = await validateFolder(editing ? draft : folder)
      if (editing) {
        setFolder(target)
        setEditing(false)
      }
      await oneDriveState.updateOneDriveFilePath(target)
      // Microsoft sign-in redirects back and completes into Team's own credential.
      await oneDriveAuth.startOneDriveAuth()
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not connect the Team notebook.')
      setBusy(false)
    }
  }

  const step = (number: number, label: string) => (
    <p className="flex items-center gap-2 text-sm font-semibold text-slate-700">
      <span aria-hidden="true" className="grid h-6 w-6 shrink-0 place-items-center rounded-full border border-[var(--theme-border-strong)] text-xs text-slate-600">
        {number}
      </span>
      {label}
    </p>
  )
  const hasFolder = Boolean(editing ? draft.trim() : folder)

  // Read top to bottom: the folder, then the sign-in that uses it. A typed
  // folder is checked when Connect runs (or on Enter), so one button acts.
  return (
    <div className="space-y-4 border-b border-slate-200 pb-4">
      <div>
        <p className="text-sm font-semibold text-slate-700">{notebook?.label ?? 'Team notebook'}</p>
        <p className="mt-1 text-sm text-slate-600">
          Team notes live in a shared OneDrive folder.
        </p>
      </div>
      <ol className="space-y-4">
        <li className="space-y-2">
          {step(1, 'Shared folder')}
          <div className="sm:pl-8">
            {editing ? (
              <form
                id={formId}
                className="space-y-2"
                onSubmit={(event) => {
                  event.preventDefault()
                  void applyFolder()
                }}
              >
                <label className="block text-sm text-slate-600">
                  OneDrive folder link or path
                  <input
                    type="text"
                    inputMode="url"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="/Team notes"
                    aria-describedby={`${formId}-hint`}
                    className="mt-1 block min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-800 outline-none placeholder:text-slate-400 focus-visible:ring-2 focus-visible:ring-[var(--theme-accent-text)]"
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                  />
                </label>
                <p id={`${formId}-hint`} className="text-xs text-slate-500">
                  For example /Team notes, or a share link such as https://1drv.ms/f/…
                </p>
                {defaultFolder && (
                  <button
                    type="button"
                    className={`${buttonSecondary} !h-auto min-h-11`}
                    onClick={() => {
                      setStatus(null)
                      setDraft(defaultFolder)
                      setFolder(defaultFolder)
                      setEditing(false)
                    }}
                  >
                    Use the team default
                  </button>
                )}
              </form>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <p className="min-w-0 break-all text-sm text-slate-600">
                  {customFolder ? folder : 'The team\u2019s shared folder'}
                </p>
                <button
                  type="button"
                  className={`${buttonSecondary} !h-auto min-h-11`}
                  aria-expanded={editing}
                  aria-controls={formId}
                  onClick={() => {
                    setDraft(folder)
                    setEditing(true)
                  }}
                >
                  Change folder
                </button>
              </div>
            )}
          </div>
        </li>
        <li className="space-y-2">
          {step(2, 'Sign in to Microsoft')}
          <div className="space-y-2 sm:pl-8">
            <p className="text-sm text-slate-600">
              {hasFolder
                ? 'Use your work account; it needs edit access to the folder.'
                : 'Enter the folder first.'}
            </p>
            <button type="button" className={`${buttonPrimary} !h-auto min-h-11`} disabled={busy || !hasFolder} onClick={() => void connect()}>
              {busy ? 'Opening Microsoft sign-in…' : 'Connect Team OneDrive'}
            </button>
          </div>
        </li>
      </ol>
      {status && <p role="alert" className="text-sm text-rose-600">{status}</p>}
    </div>
  )
}
