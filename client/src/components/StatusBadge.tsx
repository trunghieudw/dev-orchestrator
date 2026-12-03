import type { ReactNode } from 'react'
import type { BadgeTone } from '../semantic'

type Props = {
  tone?: BadgeTone
  tier?: 'tinted' | 'neutral'
  surface?: 'card' | 'white'
  dot?: boolean
  icon?: ReactNode
  title?: string
  className?: string
  children: ReactNode
}

const TINTED_CLASS: Record<BadgeTone, string> = {
  neutral: 'status-badge--neutral',
  info: 'status-badge--info',
  review: 'status-badge--review',
  success: 'status-badge--success',
  warning: 'status-badge--warning',
  danger: 'status-badge--danger',
}

const DOT_CLASS: Record<BadgeTone, string> = {
  neutral: 'dot-neutral',
  info: 'dot-info',
  review: 'dot-review',
  success: 'dot-ok',
  warning: 'dot-warn',
  danger: 'dot-bad',
}

const DOT_CSS_VAR: Record<BadgeTone, string> = {
  neutral: 'var(--badge-neutral-dot)',
  info: 'var(--badge-info-dot)',
  review: 'var(--badge-review-dot)',
  success: 'var(--badge-success-dot)',
  warning: 'var(--badge-warning-dot)',
  danger: 'var(--badge-danger-dot)',
}

/** 2-tier semantic status pill compliant with Monochrome Tonal Minimalism (WCAG AA >= 5:1). */
export function StatusBadge({
  tone = 'neutral',
  tier = 'tinted',
  surface = 'card',
  dot,
  icon,
  title,
  className = '',
  children,
}: Props) {
  const showDot = icon ? false : (dot ?? true)
  const tierClass =
    tier === 'neutral'
      ? 'status-badge--surface'
      : tone === 'neutral' && surface === 'white'
        ? 'status-badge--neutral-on-white'
        : TINTED_CLASS[tone]

  return (
    <span className={`status-badge ${tierClass} ${className}`.trim()} title={title}>
      {icon ? (
        <span
          className="inline-flex h-3 w-3 shrink-0 items-center justify-center"
          style={tier === 'neutral' ? { color: DOT_CSS_VAR[tone] } : undefined}
          aria-hidden="true"
        >
          {icon}
        </span>
      ) : showDot ? (
        <span className={`status-badge-dot ${DOT_CLASS[tone]}`} aria-hidden="true" />
      ) : null}
      <span className="truncate">{children}</span>
    </span>
  )
}
