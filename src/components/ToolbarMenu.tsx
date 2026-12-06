import {
  useEffect,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react'

/**
 * One entry in a toolbar menu. Radio and check entries keep the menu open so
 * several view settings can be changed in one visit; actions close it.
 */
export type ToolbarMenuEntry =
  | { kind: 'label'; id: string; label: string }
  | { kind: 'divider'; id: string }
  | {
      kind: 'action'
      id: string
      label: ReactNode
      onSelect: () => void
      disabled?: boolean
      tone?: 'danger'
      title?: string
      className?: string
      /** A quiet key hint at the row's end (W, ⌘Z). */
      shortcut?: string
    }
  | {
      kind: 'radio' | 'check'
      id: string
      label: ReactNode
      checked: boolean
      onSelect: () => void
      disabled?: boolean
      title?: string
      className?: string
      shortcut?: string
    }

interface ToolbarMenuProps {
  /** Visible trigger text (omitted for an icon-only trigger). */
  label?: ReactNode
  /** Accessible name of the trigger and the menu. */
  ariaLabel: string
  /** Tooltip on the trigger. */
  title: string
  icon?: ReactNode
  entries: ToolbarMenuEntry[]
  align?: 'start' | 'end'
  className?: string
  disabled?: boolean
}

interface PanelPosition {
  top: number
  left?: number
  right?: number
}

const ITEM_SELECTOR =
  '[role="menuitem"]:not([aria-disabled="true"]), [role="menuitemradio"]:not([aria-disabled="true"]), [role="menuitemcheckbox"]:not([aria-disabled="true"])'

export function ChevronGlyph(): React.ReactElement {
  return (
    <svg
      className="gantt-glyph gantt-glyph-chevron"
      viewBox="0 0 12 12"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M3 4.5 6 7.5 9 4.5" />
    </svg>
  )
}

function CheckGlyph(): React.ReactElement {
  return (
    <svg
      className="gantt-glyph gantt-glyph-check"
      viewBox="0 0 12 12"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M2.5 6.2 5 8.6 9.5 3.6" />
    </svg>
  )
}

/**
 * A quiet toolbar trigger with a custom menu (never a native select). The
 * panel is fixed-positioned under its trigger so it escapes the clipped app
 * header and chart panel it sits in.
 */
export function ToolbarMenu({
  label,
  ariaLabel,
  title,
  icon,
  entries,
  align = 'start',
  className = '',
  disabled = false,
}: ToolbarMenuProps): React.ReactElement {
  const [open, setOpen] = useState(false)
  const [position, setPosition] = useState<PanelPosition>({ top: 0 })
  const rootRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const focusFirstRef = useRef(false)
  const menuId = useId()

  const close = (restoreFocus = false): void => {
    setOpen(false)
    if (restoreFocus) triggerRef.current?.focus()
  }

  const openMenu = (focusFirst = false): void => {
    const rect = triggerRef.current?.getBoundingClientRect()
    if (rect) {
      setPosition(
        align === 'end'
          ? { top: rect.bottom + 4, right: Math.max(4, window.innerWidth - rect.right) }
          : { top: rect.bottom + 4, left: Math.max(4, rect.left) },
      )
    }
    focusFirstRef.current = focusFirst
    setOpen(true)
  }

  useEffect(() => {
    if (!open) return undefined
    if (focusFirstRef.current) {
      focusFirstRef.current = false
      panelRef.current?.querySelector<HTMLElement>(ITEM_SELECTOR)?.focus()
    }
    const onPointerDown = (event: PointerEvent | MouseEvent): void => {
      if (
        event.target instanceof Node &&
        rootRef.current?.contains(event.target)
      ) {
        return
      }
      setOpen(false)
    }
    const onDismiss = (): void => setOpen(false)
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('mousedown', onPointerDown, true)
    window.addEventListener('resize', onDismiss)
    window.addEventListener('blur', onDismiss)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('mousedown', onPointerDown, true)
      window.removeEventListener('resize', onDismiss)
      window.removeEventListener('blur', onDismiss)
    }
  }, [open])

  const moveFocus = (step: 1 | -1 | 'first' | 'last'): void => {
    const items = [
      ...(panelRef.current?.querySelectorAll<HTMLElement>(ITEM_SELECTOR) ?? []),
    ]
    if (!items.length) return
    const current = items.indexOf(globalThis.document.activeElement as HTMLElement)
    const next =
      step === 'first'
        ? 0
        : step === 'last'
        ? items.length - 1
        : (current + step + items.length) % items.length
    items[next]?.focus()
  }

  const handlePanelKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    // Menu keys stay in the menu: the timeline's own shortcuts (n, Delete,
    // arrows) must not fire while choosing here.
    event.stopPropagation()
    if (event.key === 'Escape') {
      event.preventDefault()
      close(true)
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      moveFocus(1)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      moveFocus(-1)
    } else if (event.key === 'Home') {
      event.preventDefault()
      moveFocus('first')
    } else if (event.key === 'End') {
      event.preventDefault()
      moveFocus('last')
    } else if (event.key === 'Tab') {
      close()
    }
  }

  const panelStyle: CSSProperties = {
    top: position.top,
    ...(position.left !== undefined ? { left: position.left } : {}),
    ...(position.right !== undefined ? { right: position.right } : {}),
  }

  return (
    <div className={`gantt-menu ${className}`} ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`gantt-menu-trigger ${label ? '' : 'is-icon-only'} ${
          open ? 'is-open' : ''
        }`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={ariaLabel}
        title={title}
        disabled={disabled}
        onClick={() => (open ? close() : openMenu())}
        onKeyDown={event => {
          if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
            if (!open) {
              event.preventDefault()
              event.stopPropagation()
              openMenu(true)
            }
          } else if (event.key === 'Escape' && open) {
            event.preventDefault()
            event.stopPropagation()
            close()
          }
        }}
      >
        {icon}
        {label ? <span className="gantt-menu-trigger-label">{label}</span> : null}
        {label ? <ChevronGlyph /> : null}
      </button>
      {open ? (
        <div
          ref={panelRef}
          id={menuId}
          role="menu"
          aria-label={ariaLabel}
          className={`gantt-menu-panel is-${align}`}
          style={panelStyle}
          onKeyDown={handlePanelKeyDown}
        >
          {entries.map(entry => {
            if (entry.kind === 'divider') {
              return (
                <div
                  key={entry.id}
                  role="separator"
                  className="gantt-menu-divider"
                />
              )
            }
            if (entry.kind === 'label') {
              return (
                <div
                  key={entry.id}
                  role="presentation"
                  className="gantt-menu-label"
                >
                  {entry.label}
                </div>
              )
            }
            const selectable = entry.kind === 'radio' || entry.kind === 'check'
            const role =
              entry.kind === 'radio'
                ? 'menuitemradio'
                : entry.kind === 'check'
                ? 'menuitemcheckbox'
                : 'menuitem'
            const checked = selectable ? entry.checked : undefined
            return (
              <button
                key={entry.id}
                type="button"
                role={role}
                tabIndex={-1}
                aria-checked={checked}
                aria-disabled={entry.disabled ? true : undefined}
                title={entry.title}
                data-menu-item={entry.id}
                className={`gantt-menu-item ${
                  entry.kind === 'action' && entry.tone === 'danger'
                    ? 'is-danger'
                    : ''
                } ${checked ? 'is-checked' : ''} ${entry.className ?? ''}`}
                onClick={() => {
                  if (entry.disabled) return
                  entry.onSelect()
                  if (!selectable) close(true)
                }}
              >
                <span className="gantt-menu-check" aria-hidden="true">
                  {checked ? <CheckGlyph /> : null}
                </span>
                <span className="gantt-menu-item-label">{entry.label}</span>
                {entry.shortcut ? (
                  <kbd className="gantt-menu-shortcut">{entry.shortcut}</kbd>
                ) : null}
              </button>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}
