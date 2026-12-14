import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown } from 'lucide-react'

export type SelectDropdownOption = {
  value: string
  label: string
  meta?: string
  disabled?: boolean
}

type Props = {
  value: string
  options: readonly SelectDropdownOption[]
  onChange: (value: string) => void
  variant?: 'field' | 'pill' | 'compact'
  placeholder?: string
  disabled?: boolean
  ariaLabel?: string
  title?: string
  className?: string
  menuMinWidth?: number
  align?: 'left' | 'right'
}

type MenuPosition = {
  top: number
  left: number
  width: number
  maxHeight: number
}

function computeMenuPosition(
  trigger: HTMLElement,
  optionCount: number,
  align: 'left' | 'right',
  menuMinWidth?: number,
): MenuPosition {
  const rect = trigger.getBoundingClientRect()
  const width = Math.max(rect.width, menuMinWidth ?? 0)
  const estimatedHeight = Math.min(268, Math.max(44, optionCount * 34 + 10))
  const spaceBelow = window.innerHeight - rect.bottom - 12
  const spaceAbove = rect.top - 12
  const placeAbove = spaceBelow < Math.min(estimatedHeight, 180) && spaceAbove > spaceBelow
  const maxHeight = Math.max(120, Math.min(268, placeAbove ? spaceAbove - 6 : spaceBelow - 6))
  const menuHeight = Math.min(estimatedHeight, maxHeight)

  const top = placeAbove
    ? Math.max(8, rect.top - menuHeight - 6)
    : Math.min(window.innerHeight - menuHeight - 8, rect.bottom + 6)

  const rawLeft = align === 'right' ? rect.right - width : rect.left
  const maxLeft = Math.max(8, window.innerWidth - width - 8)
  const left = Math.min(maxLeft, Math.max(8, rawLeft))

  return { top, left, width, maxHeight }
}

function findNextEnabled(
  options: readonly SelectDropdownOption[],
  startIndex: number,
  delta: 1 | -1,
): number {
  if (options.length === 0) return -1
  for (let step = 1; step <= options.length; step += 1) {
    const idx = (startIndex + delta * step + options.length) % options.length
    if (!options[idx]?.disabled) return idx
  }
  return -1
}

export function SelectDropdown({
  value,
  options,
  onChange,
  variant = 'field',
  placeholder = 'Chọn...',
  disabled = false,
  ariaLabel,
  title,
  className = '',
  menuMinWidth,
  align = 'left',
}: Props) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<MenuPosition | null>(null)
  const [activeIndex, setActiveIndex] = useState(-1)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])

  const selectedIndex = useMemo(
    () => options.findIndex((item) => item.value === value),
    [options, value],
  )
  const selectedOption = selectedIndex >= 0 ? options[selectedIndex] : null

  useEffect(() => {
    if (!open) return
    const updatePosition = () => {
      const trigger = triggerRef.current
      if (!trigger) return
      setPos(computeMenuPosition(trigger, options.length, align, menuMinWidth))
    }
    updatePosition()
    setActiveIndex(selectedIndex >= 0 && !options[selectedIndex]?.disabled ? selectedIndex : findNextEnabled(options, -1, 1))

    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus()
      } else if (event.key === 'ArrowDown') {
        event.preventDefault()
        setActiveIndex((current) => findNextEnabled(options, current, 1))
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        setActiveIndex((current) => findNextEnabled(options, current < 0 ? 0 : current, -1))
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        setActiveIndex((current) => {
          const picked = options[current]
          if (picked && !picked.disabled) {
            onChange(picked.value)
            setOpen(false)
            triggerRef.current?.focus()
          }
          return current
        })
      }
    }
    const onScrollOrResize = (event: Event) => {
      if (event.type === 'scroll' && menuRef.current?.contains(event.target as Node)) return
      updatePosition()
    }

    window.addEventListener('mousedown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', onScrollOrResize)
    window.addEventListener('scroll', onScrollOrResize, true)
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', onScrollOrResize)
      window.removeEventListener('scroll', onScrollOrResize, true)
    }
  }, [align, menuMinWidth, onChange, open, options, selectedIndex])

  useEffect(() => {
    if (!open || activeIndex < 0) return
    optionRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, open])

  const triggerBaseClass =
    variant === 'pill'
      ? 'inline-flex h-7 items-center justify-between gap-2 rounded-full border border-[#E2E2E2] bg-white px-3 text-[12px] font-medium text-[#111111] transition-colors hover:border-[#D4D4D8] hover:bg-[#FAFAFA] focus:border-[#18181B] focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:hover:bg-zinc-900 dark:focus:border-zinc-400'
      : variant === 'compact'
        ? 'inline-flex h-7 items-center justify-between gap-1.5 rounded-md border border-[#E2E2E2] bg-[#FAFAFA] px-2 text-[12px] font-medium text-[#111111] transition-colors hover:border-[#D4D4D8] hover:bg-white focus:border-[#18181B] focus:outline-none disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800'
        : 'inline-flex h-9 w-full items-center justify-between gap-2 rounded-[8px] border border-[#E2E2E2] bg-white px-3 text-[12.5px] font-normal text-[#111111] transition-colors hover:border-[#D4D4D8] focus:border-[#18181B] focus:outline-none disabled:cursor-not-allowed disabled:bg-[#F5F5F5] disabled:text-[#71717A] disabled:opacity-70 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:hover:border-zinc-600 dark:focus:border-zinc-400'

  const openRingClass = open
    ? 'border-[#18181B] dark:border-zinc-300'
    : ''

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        title={title ?? selectedOption?.label}
        disabled={disabled}
        onClick={() => {
          if (!disabled) setOpen((current) => !current)
        }}
        onKeyDown={(event) => {
          if (disabled) return
          if (!open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault()
            setOpen(true)
          }
        }}
        className={`${triggerBaseClass} ${openRingClass} ${className}`.trim()}
      >
        <span className={`min-w-0 truncate ${selectedOption ? '' : 'text-[#71717A] dark:text-zinc-400'}`}>
          {selectedOption ? selectedOption.label : placeholder}
        </span>
        <ChevronDown
          size={14}
          strokeWidth={1.6}
          className={`shrink-0 text-[#71717A] transition-transform duration-150 ${open ? 'rotate-180 text-[#111111] dark:text-zinc-100' : ''}`}
        />
      </button>

      {open && pos
        ? createPortal(
            <div
              ref={menuRef}
              role="listbox"
              aria-label={ariaLabel}
              data-select-dropdown-menu="true"
              style={{
                position: 'fixed',
                top: pos.top,
                left: pos.left,
                minWidth: pos.width,
                maxWidth: Math.min(380, window.innerWidth - 16),
                maxHeight: pos.maxHeight,
              }}
              className="z-[140] overflow-y-auto rounded-[12px] border border-[#E4E4E7] bg-white p-1 shadow-[0_10px_28px_rgba(0,0,0,0.08)] dark:border-zinc-800 dark:bg-zinc-950 dark:shadow-[0_10px_28px_rgba(0,0,0,0.45)]"
            >
              {options.length === 0 ? (
                <div className="px-2.5 py-2 text-[12px] text-[#71717A] dark:text-zinc-400">
                  Không có lựa chọn
                </div>
              ) : (
                options.map((opt, idx) => {
                  const selected = opt.value === value
                  const highlighted = idx === activeIndex
                  return (
                    <button
                      key={`${opt.value}:${idx}`}
                      ref={(node) => {
                        optionRefs.current[idx] = node
                      }}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      disabled={opt.disabled}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => {
                        if (opt.disabled) return
                        onChange(opt.value)
                        setOpen(false)
                        triggerRef.current?.focus()
                      }}
                      className={`flex w-full items-center justify-between gap-2.5 rounded-[8px] px-2.5 py-1.5 text-left text-[12.5px] transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                        selected
                          ? 'bg-[#F4F4F5] font-medium text-[#111111] dark:bg-zinc-800 dark:text-zinc-100'
                          : highlighted
                            ? 'bg-[#F5F5F5] text-[#111111] dark:bg-zinc-900 dark:text-zinc-100'
                            : 'text-[#3F3F46] hover:bg-[#F5F5F5] hover:text-[#111111] dark:text-zinc-300 dark:hover:bg-zinc-900 dark:hover:text-zinc-100'
                      }`}
                    >
                      <span className="min-w-0 flex-1 truncate">{opt.label}</span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        {opt.meta ? (
                          <span className="text-[11px] tabular-nums text-[#71717A] dark:text-zinc-400">
                            {opt.meta}
                          </span>
                        ) : null}
                        {selected ? (
                          <Check size={13.5} strokeWidth={1.9} className="text-[#18181B] dark:text-zinc-100" />
                        ) : (
                          <span className="w-[13.5px]" aria-hidden="true" />
                        )}
                      </span>
                    </button>
                  )
                })
              )}
            </div>,
            document.body,
          )
        : null}
    </>
  )
}
