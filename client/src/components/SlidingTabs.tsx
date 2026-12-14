import { useLayoutEffect, useRef, useState } from 'react'

export type SlidingTabOption<T extends string = string> = {
  id: T
  label: string
  badge?: number | string | null
  title?: string
  disabled?: boolean
  controls?: string
}

type Props<T extends string> = {
  value: T | null
  options: readonly SlidingTabOption<T>[]
  onChange: (value: T) => void
  variant?: 'underline' | 'pill' | 'dark'
  inline?: boolean
  fullWidth?: boolean
  ariaLabel?: string
  className?: string
}

export function SlidingTabs<T extends string>({
  value,
  options,
  onChange,
  variant = 'pill',
  inline = false,
  fullWidth = false,
  ariaLabel,
  className = '',
}: Props<T>) {
  const containerRef = useRef<HTMLDivElement>(null)
  const buttonRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const hasMeasuredRef = useRef(false)
  const prevValueRef = useRef<T | null>(value)
  const [indicator, setIndicator] = useState<{ left: number; width: number; animated: boolean }>({
    left: 0,
    width: 0,
    animated: false,
  })

  useLayoutEffect(() => {
    const valueChanged = prevValueRef.current !== value
    prevValueRef.current = value

    const measure = (allowAnimation: boolean) => {
      const btn = value != null ? buttonRefs.current[value] : null
      if (!btn) {
        setIndicator((prev) => (prev.width === 0 ? prev : { left: 0, width: 0, animated: false }))
        return
      }
      const nextLeft = btn.offsetLeft
      const nextWidth = btn.offsetWidth
      setIndicator((prev) => {
        if (prev.left === nextLeft && prev.width === nextWidth) {
          return prev
        }
        return {
          left: nextLeft,
          width: nextWidth,
          animated: allowAnimation && prev.width > 0,
        }
      })
    }

    measure(hasMeasuredRef.current && valueChanged)
    hasMeasuredRef.current = true

    const el = containerRef.current
    if (!el || typeof ResizeObserver === 'undefined') {
      const onResize = () => measure(false)
      window.addEventListener('resize', onResize)
      return () => window.removeEventListener('resize', onResize)
    }

    const observer = new ResizeObserver(() => measure(false))
    observer.observe(el)
    return () => observer.disconnect()
  }, [value, options])

  const isUnderline = variant === 'underline'
  const isPill = variant === 'pill'

  const trackClass = isUnderline
    ? inline
      ? 'relative inline-flex items-center gap-5'
      : 'relative flex w-full items-center gap-6 border-b border-[var(--tab-underline-border)]'
    : isPill
      ? `${fullWidth ? 'grid flex-1' : 'inline-flex'} relative items-center gap-0.5 rounded-full border border-[var(--tab-pill-border)] bg-[var(--tab-pill-bg)] p-[2px]`
      : `${fullWidth ? 'grid flex-1' : 'inline-flex'} relative items-center gap-0.5 rounded-[9px] border border-[#EBEBEB] bg-[#F7F7F7] p-[3px] dark:border-zinc-800 dark:bg-zinc-900`

  const thumbClass = isUnderline
    ? 'pointer-events-none absolute -bottom-px left-0 h-[2px] rounded-full bg-[var(--tab-underline-indicator)] motion-reduce:transition-none'
    : isPill
      ? 'pointer-events-none absolute top-[2px] bottom-[2px] left-0 rounded-full bg-[var(--tab-pill-thumb)] shadow-[0_1px_2px_rgba(9,9,11,0.06)] ring-1 ring-[var(--tab-pill-thumb-ring)] motion-reduce:transition-none'
      : 'pointer-events-none absolute top-[3px] bottom-[3px] left-0 rounded-[6px] bg-[#18181B] motion-reduce:transition-none dark:bg-zinc-100'

  return (
    <div
      ref={containerRef}
      role="tablist"
      aria-label={ariaLabel}
      style={
        !isUnderline && fullWidth
          ? { gridTemplateColumns: `repeat(${Math.max(1, options.length)}, minmax(0, 1fr))` }
          : undefined
      }
      className={`${trackClass} ${className}`.trim()}
    >
      {indicator.width > 0 ? (
        <span
          aria-hidden="true"
          style={{
            width: indicator.width,
            transform: `translate3d(${indicator.left}px, 0, 0)`,
            transition: indicator.animated
              ? 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1), width 220ms cubic-bezier(0.22, 1, 0.36, 1)'
              : 'none',
          }}
          className={thumbClass}
        />
      ) : null}

      {options.map((opt) => {
        const active = opt.id === value
        const btnClass = isUnderline
          ? `relative z-10 inline-flex items-center justify-center gap-1.5 whitespace-nowrap bg-transparent px-0.5 font-medium transition-colors duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#09090B]/35 dark:focus-visible:outline-white/40 disabled:cursor-not-allowed disabled:opacity-45 ${
              inline ? 'py-2 text-[12.5px] leading-4' : 'pt-0.5 pb-2.5 text-[13px] leading-5'
            } ${
              active
                ? 'text-[#09090B] dark:text-white'
                : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'
            }`
          : isPill
            ? `relative z-10 inline-flex h-[24px] items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[11.5px] font-medium transition-colors duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#09090B]/35 dark:focus-visible:outline-white/40 disabled:cursor-not-allowed disabled:opacity-50 ${
                active
                  ? 'text-[#09090B] dark:text-zinc-50'
                  : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'
              }`
            : `relative z-10 inline-flex h-7 items-center justify-center gap-1.5 whitespace-nowrap rounded-[6px] px-2.5 text-[12px] font-medium transition-colors duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[#18181B]/45 disabled:cursor-not-allowed disabled:opacity-50 ${
                active
                  ? 'text-white dark:text-zinc-950'
                  : 'text-[#71717A] hover:text-[#111111] dark:text-zinc-400 dark:hover:text-zinc-100'
              }`

        return (
          <button
            key={opt.id}
            ref={(node) => {
              buttonRefs.current[opt.id] = node
            }}
            type="button"
            role="tab"
            aria-selected={active}
            aria-controls={opt.controls}
            title={opt.title}
            disabled={opt.disabled}
            onClick={() => {
              if (!opt.disabled && opt.id !== value) onChange(opt.id)
            }}
            className={btnClass}
          >
            <span>{opt.label}</span>
            {opt.badge != null && opt.badge !== '' ? (
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold leading-none tabular-nums ${
                  isUnderline
                    ? active
                      ? 'bg-zinc-900/[0.09] text-[#09090B] dark:bg-white/[0.15] dark:text-white'
                      : 'bg-zinc-900/[0.05] text-zinc-500 dark:bg-white/[0.08] dark:text-zinc-400'
                    : isPill
                      ? 'bg-[#18181B] text-white dark:bg-zinc-200 dark:text-zinc-900'
                      : active
                        ? 'bg-white/20 text-white dark:bg-black/15 dark:text-zinc-950'
                        : 'bg-[#E4E4E7] text-[#3F3F46] dark:bg-zinc-800 dark:text-zinc-300'
                }`}
              >
                {opt.badge}
              </span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}
