import { useId } from 'react'
import type { AttentionItem } from '../../lib/attention'

type AttentionBannerProps = {
  item: AttentionItem
  onOpen: () => void
  onDismiss?: () => void
}

export default function AttentionBanner({ item, onOpen, onDismiss }: AttentionBannerProps) {
  const descriptionId = useId()
  const isLocalNotebook = item.dismissibleSetupNoticeId === 'sync'
  const title = isLocalNotebook ? 'Saved on this device' : item.title
  const description = isLocalNotebook ? 'Set up cloud sync to access your notes on other devices.' : item.description
  const openLabel = isLocalNotebook ? 'Set up cloud sync' : `Open ${item.title}`
  const surface = isLocalNotebook
    ? 'border-[var(--theme-border)] bg-[var(--theme-surface)] text-slate-600'
    : 'border-amber-200 bg-amber-50 text-amber-800'
  const actionStyle = isLocalNotebook
    ? 'hover:bg-[var(--theme-hover)] focus-visible:ring-[var(--theme-accent-text)]'
    : 'hover:bg-amber-100 focus-visible:ring-amber-300'
  return (
    <div className={`mx-3 flex overflow-hidden rounded-xl border sm:mx-0 ${surface}`}>
      <button
        type="button"
        className={`flex min-h-11 min-w-0 flex-1 items-center gap-3 px-4 py-2 text-left text-xs outline-none transition focus-visible:ring-2 focus-visible:ring-inset ${actionStyle}`}
        aria-label={openLabel}
        aria-describedby={descriptionId}
        onClick={onOpen}
      >
        <svg
          className="h-4 w-4 shrink-0 opacity-80"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          aria-hidden="true"
        >
          <circle cx="10" cy="10" r="7.5" />
          <path strokeLinecap="round" d={isLocalNotebook ? 'M10 9v4.5' : 'M10 6.5v4.25'} />
          <circle cx="10" cy={isLocalNotebook ? '6.5' : '13.5'} r="0.75" fill="currentColor" stroke="none" />
        </svg>
        <span id={descriptionId} className="min-w-0 flex-1">
          <span className="block font-semibold">{title}</span>
          <span className="mt-0.5 block">{description}</span>
        </span>
        <svg
          className="h-4 w-4 shrink-0"
          viewBox="0 0 20 20"
          fill="currentColor"
          aria-hidden="true"
        >
          <path
            fillRule="evenodd"
            d="M7.3 5.3a1 1 0 0 1 1.4 0l4 4a1 1 0 0 1 0 1.4l-4 4a1 1 0 0 1-1.42-1.4L10.58 10 7.3 6.7a1 1 0 0 1 0-1.4Z"
            clipRule="evenodd"
          />
        </svg>
      </button>
      {onDismiss && (
        <button
          type="button"
          className={`flex w-11 shrink-0 self-stretch items-center justify-center outline-none transition focus-visible:ring-2 focus-visible:ring-inset ${actionStyle}`}
          aria-label={`Dismiss ${title}`}
          title="Dismiss reminder"
          onClick={onDismiss}
        >
          <svg
            className="h-4 w-4"
            viewBox="0 0 20 20"
            fill="currentColor"
            aria-hidden="true"
          >
            <path d="M4.3 4.3a1 1 0 0 1 1.4 0l4.3 4.29 4.3-4.3a1 1 0 1 1 1.4 1.42L11.42 10l4.3 4.3a1 1 0 0 1-1.42 1.4L10 11.42l-4.3 4.3a1 1 0 0 1-1.4-1.42L8.58 10l-4.3-4.3a1 1 0 0 1 .02-1.4Z" />
          </svg>
        </button>
      )}
    </div>
  )
}
