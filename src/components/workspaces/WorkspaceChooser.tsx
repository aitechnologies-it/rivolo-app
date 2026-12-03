import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { isApplePlatform } from '../../lib/device'
import { lockPageScroll } from '../../lib/pageScrollLock'
import { isWorkspaceShortcut, WORKSPACE_LABELS, workspaceShortcutLabel } from '../../lib/workspacePresentation'
import { useWorkspaceStore, type PersonalColor, type WorkspaceView } from '../../lib/workspaceRuntime'
import WorkspaceBadge from './WorkspaceBadge'

const VIEWS: WorkspaceView[] = ['personal', 'team', 'all']

const titleBadgeLayout = 'relative z-10 inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 px-1.5'

function TitleBadgeContent({ view, personalColor, open }: {
  view: WorkspaceView
  personalColor: PersonalColor
  open?: boolean
}) {
  return (
    <>
      <WorkspaceBadge view={view} personalColor={personalColor} animateKey={open !== undefined ? view : undefined} />
      {/* Keep the chevron's space in Settings so the whole title stays put. */}
      <span
        aria-hidden="true"
        className={`ml-px h-1.5 w-1.5 border-b-[1.5px] border-r-[1.5px] border-current opacity-80 transition-transform motion-reduce:transition-none ${
          open ? 'translate-y-px rotate-[225deg]' : '-translate-y-0.5 rotate-45'
        } ${open === undefined ? 'invisible' : ''}`}
      />
    </>
  )
}

export function WorkspaceTitleBadge({ view, personalColor }: { view: WorkspaceView; personalColor: PersonalColor }) {
  return (
    <span role="img" aria-label={WORKSPACE_LABELS[view].name} className={titleBadgeLayout}>
      <TitleBadgeContent view={view} personalColor={personalColor} />
    </span>
  )
}

type WorkspaceChooserProps = {
  narrow: boolean
  // The shortcut only opens the chooser on the timeline.
  shortcutEnabled: boolean
  // The phone sheet is modal: the shell makes the page behind it inert.
  onSheetOpenChange?: (open: boolean) => void
}

export default function WorkspaceChooser({ narrow, shortcutEnabled, onSheetOpenChange }: WorkspaceChooserProps) {
  const status = useWorkspaceStore((state) => state.status)
  const view = useWorkspaceStore((state) => state.view)
  const registry = useWorkspaceStore((state) => state.registry)
  const switching = useWorkspaceStore((state) => state.switching)
  const selectView = useWorkspaceStore((state) => state.selectView)
  const personalColor = registry?.personalColor ?? 'green'
  const [open, setOpen] = useState(false)
  const [announcement, setAnnouncement] = useState('')
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const optionRefs = useRef(new Map<WorkspaceView, HTMLButtonElement>())
  const panelId = useId()

  const restoreFocusRef = useRef(false)
  const close = useCallback((restoreFocus: boolean) => {
    restoreFocusRef.current = restoreFocus
    setOpen(false)
  }, [])

  // Focus returns once the panel is gone and the shell is no longer inert.
  useEffect(() => {
    if (open || !restoreFocusRef.current) return
    restoreFocusRef.current = false
    const frame = requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(frame)
  }, [open])

  const choose = useCallback(async (next: WorkspaceView) => {
    close(true)
    if (next === view) return
    const switched = await selectView(next)
    setAnnouncement(switched
      ? `Showing ${WORKSPACE_LABELS[next].name}${next === 'all' ? ', read-only.' : '.'}`
      : 'Could not switch workspace. Your notes are still open.')
  }, [close, selectView, view])

  const sheetOpen = open && narrow
  useEffect(() => {
    onSheetOpenChange?.(sheetOpen)
    if (!sheetOpen) return
    // A keyboard would cover the sheet; close it and hold the page still.
    if (document.activeElement instanceof HTMLElement && document.activeElement.closest('.cm-editor, #bottom-tray, input, textarea')) {
      document.activeElement.blur()
    }
    const unlock = lockPageScroll()
    const preventBackgroundTouch = (event: TouchEvent) => {
      if (event.target instanceof Node && panelRef.current?.contains(event.target)) return
      event.preventDefault()
    }
    document.addEventListener('touchmove', preventBackgroundTouch, { passive: false })
    return () => {
      document.removeEventListener('touchmove', preventBackgroundTouch)
      unlock()
      onSheetOpenChange?.(false)
    }
  }, [onSheetOpenChange, sheetOpen])

  // Handle shortcuts even if the editor still has focus after opening.
  useEffect(() => {
    if (!open) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        close(true)
        return
      }
      if (switching || event.repeat || event.metaKey || event.ctrlKey || event.altKey) return
      const key = event.key.toUpperCase()
      const next = VIEWS.find((candidate) => WORKSPACE_LABELS[candidate].shortcut === key)
      if (!next) return
      event.preventDefault()
      event.stopPropagation()
      void choose(next)
    }
    window.addEventListener('keydown', handleKeyDown, true)
    return () => window.removeEventListener('keydown', handleKeyDown, true)
  }, [choose, close, open, switching])

  // Focus the current workspace when the chooser opens.
  useEffect(() => {
    if (!open) return
    const frame = requestAnimationFrame(() => {
      optionRefs.current.get(view)?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [open, view])

  // The desktop menu closes on an outside press; the phone sheet uses its scrim.
  useEffect(() => {
    if (!open || narrow) return
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target || panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      close(false)
    }
    document.addEventListener('pointerdown', handlePointerDown)
    return () => document.removeEventListener('pointerdown', handlePointerDown)
  }, [close, narrow, open])

  useEffect(() => {
    if (!shortcutEnabled || status !== 'ready') return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || !isWorkspaceShortcut(event)) return
      // Another dialog or popover owns the keyboard.
      if (document.querySelector('[aria-modal="true"], [role="dialog"]')) return
      event.preventDefault()
      setOpen(true)
    }
    window.addEventListener('keydown', handleKeyDown, true)
    return () => window.removeEventListener('keydown', handleKeyDown, true)
  }, [shortcutEnabled, status])

  if (status !== 'ready') return null

  const handlePanelKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Tab') {
      if (!narrow) {
        // The menu is one stop: Tab moves on and closes it.
        close(false)
        return
      }
      // The sheet keeps focus inside it.
      const focusable = [...(panelRef.current?.querySelectorAll<HTMLElement>('button:not([disabled])') ?? [])]
      if (!focusable.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
      return
    }
    if (event.nativeEvent.isComposing) return
    const current = VIEWS.findIndex((candidate) => optionRefs.current.get(candidate) === document.activeElement)
    const destinations: Record<string, number> = {
      ArrowDown: (current + 1) % VIEWS.length,
      ArrowUp: (current + VIEWS.length - 1) % VIEWS.length,
      Home: 0,
      End: VIEWS.length - 1,
    }
    if (event.key in destinations) {
      event.preventDefault()
      optionRefs.current.get(VIEWS[destinations[event.key]])?.focus()
    }
  }

  const triggerLabel = `Change workspace · ${WORKSPACE_LABELS[view].name}`
  const shortcut = workspaceShortcutLabel()

  const options = (
    <div role="menu" aria-label="Switch workspace" className="flex flex-col gap-0.5">
      {VIEWS.map((candidate) => {
        const selected = candidate === view
        const { name, detail, shortcut } = WORKSPACE_LABELS[candidate]
        return (
          <button
            key={candidate}
            ref={(node) => {
              if (node) optionRefs.current.set(candidate, node)
              else optionRefs.current.delete(candidate)
            }}
            type="button"
            role="menuitemradio"
            aria-checked={selected}
            aria-keyshortcuts={shortcut}
            tabIndex={narrow || selected ? 0 : -1}
            disabled={switching}
            onClick={() => void choose(candidate)}
            className={`grid min-h-12 w-full grid-cols-[auto_minmax(0,1fr)_auto_1rem] items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--theme-accent)] ${
              selected ? 'bg-[var(--theme-accent-soft)]' : 'hover:bg-[var(--theme-hover)]'
            }`}
          >
            <WorkspaceBadge view={candidate} personalColor={personalColor} size="option" />
            <span className="grid min-w-0 leading-snug">
              <span className="font-medium text-[var(--theme-text)] [overflow-wrap:anywhere]">{name}</span>
              <span className="text-xs text-[var(--theme-text-muted)]">{detail}</span>
            </span>
            {!narrow && <kbd className="text-[11px] text-[var(--theme-text-muted)]" aria-hidden="true">{shortcut}</kbd>}
            {narrow && <span aria-hidden="true" />}
            <span aria-hidden="true" className={`text-sm font-semibold text-[var(--theme-accent-muted-text)] ${selected ? 'visible' : 'invisible'}`}>✓</span>
          </button>
        )
      })}
      {!narrow && (
        <p className="px-2.5 pb-1 pt-1.5 text-[11px] text-[var(--theme-text-muted)]">
          {shortcut} opens this menu · P, T or A to choose
        </p>
      )}
    </div>
  )

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`workspace-trigger hero-ui-fade-up ${titleBadgeLayout} rounded-xl motion-reduce:transition-none text-[var(--theme-text-subtle)] transition hover:text-[var(--theme-text-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--theme-accent)]`}
        aria-haspopup={narrow ? 'dialog' : 'menu'}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        aria-label={triggerLabel}
        title={`${triggerLabel} (${shortcut})`}
        aria-keyshortcuts={isApplePlatform() ? 'Meta+Shift+S' : 'Control+Shift+S'}
        onClick={() => (open ? close(true) : setOpen(true))}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
          event.preventDefault()
          setOpen(true)
        }}
      >
        <TitleBadgeContent view={view} personalColor={personalColor} open={open} />
      </button>
      {open && !narrow && (
        <div
          ref={panelRef}
          id={panelId}
          onKeyDown={handlePanelKeyDown}
          className="absolute left-1/2 top-full z-50 mt-1 w-72 -translate-x-1/2 rounded-2xl border border-[var(--theme-border)] bg-[var(--theme-surface-elevated)] p-1.5 shadow-[var(--theme-float-shadow)]"
        >
          {options}
        </div>
      )}
      {open && narrow && createPortal(
        <div className="fixed inset-x-0 top-0 z-[70]" style={{ bottom: 'var(--keyboard-offset, 0px)' }} onKeyDown={handlePanelKeyDown}>
          <div className="mobile-menu-scrim workspace-scrim absolute inset-0 motion-reduce:animate-none" aria-hidden="true" onClick={() => close(true)} />
          <div
            ref={panelRef}
            id={panelId}
            role="dialog"
            aria-modal="true"
            aria-label="Switch workspace"
            className="workspace-sheet absolute inset-x-0 bottom-0 rounded-t-3xl border-t border-[var(--theme-border)] bg-[var(--theme-surface-elevated)] px-2 pt-2 shadow-[var(--theme-float-shadow)]"
          >
            <p className="px-2.5 pb-1 pt-2 text-xs font-semibold uppercase tracking-wide text-[var(--theme-text-muted)]">
              Workspace
            </p>
            {options}
          </div>
        </div>,
        document.body,
      )}
      <span className="sr-only" aria-live="polite">{announcement}</span>
    </>
  )
}
