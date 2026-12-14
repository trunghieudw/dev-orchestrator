export type DevNotesIconProps = {
  size?: string | number
  strokeWidth?: string | number
  className?: string
  variant?: 'default' | 'stacked'
  active?: boolean
  dragging?: boolean
  hasAlert?: boolean
}

/**
 * Option 2 · Slash Note Card — 45° dog-ear note card with slash prompt and 2 content lines.
 */
export function DevNotesIcon({
  size = 16,
  strokeWidth = 1.5,
  className = '',
  variant = 'default',
  active = false,
  dragging = false,
  hasAlert = false,
}: DevNotesIconProps) {
  const isStacked = variant === 'stacked'
  const stateClasses = [
    'shrink-0 transition-transform duration-150',
    active ? 'text-blue-600 dark:text-blue-400' : '',
    dragging ? '-rotate-3 scale-105' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={stateClasses}
    >
      {isStacked ? (
        <>
          {/* Back card edge for stacked deck depth */}
          <path
            d="M4 7.5V19a2 2 0 0 0 2 2h10.5"
            stroke="currentColor"
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={0.55}
          />
          {/* Front 45-degree folded note card */}
          <path
            d="M8 2.5h7.5L20 7v9.5a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2v-12a2 2 0 0 1 2-2Z"
            fill={active ? 'currentColor' : 'none'}
            fillOpacity={active ? 0.12 : undefined}
            stroke="currentColor"
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M15.5 2.5V6a1 1 0 0 0 1 1H20"
            stroke="currentColor"
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {/* Slash + 2 content lines */}
          <path
            d="M9.2 11.4 10.7 8.4M12.2 10h4.4M9.2 14.5h7.4"
            stroke="currentColor"
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      ) : (
        <>
          {/* 45-degree dog-ear note card */}
          <path
            d="M6 3h9l5 5v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z"
            fill={active ? 'currentColor' : 'none'}
            fillOpacity={active ? 0.12 : undefined}
            stroke="currentColor"
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {/* 45-degree corner fold */}
          <path
            d="M15 3v4a1 1 0 0 0 1 1h4"
            stroke="currentColor"
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {/* Slash (/) + 2 content lines */}
          <path
            d="M7.5 12.2 9.2 8.8M11 10.5h5.5M7.5 15.5h9"
            stroke="currentColor"
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}

      {hasAlert ? (
        <circle cx="19.5" cy="4.5" r="2.75" fill="#F97316" />
      ) : null}
    </svg>
  )
}
