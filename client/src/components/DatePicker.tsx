import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Calendar, ChevronLeft, ChevronRight, Clock, X } from 'lucide-react'
import { SelectDropdown } from './SelectDropdown'

const WEEKDAYS_MON_FIRST = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN']
const MONTH_LABELS = Array.from({ length: 12 }, (_, idx) => `Thg ${idx + 1}`)

function pad2(num: number): string {
  return String(num).padStart(2, '0')
}

function toIsoDate(year: number, monthIndex0: number, day: number): string {
  return `${year}-${pad2(monthIndex0 + 1)}-${pad2(day)}`
}

function todayIsoLocal(): string {
  const now = new Date()
  return toIsoDate(now.getFullYear(), now.getMonth(), now.getDate())
}

function addDaysIso(isoDate: string, deltaDays: number): string {
  const parsed = parseIsoDateParts(isoDate)
  const base = parsed ? new Date(parsed.year, parsed.monthIndex0, parsed.day) : new Date()
  base.setDate(base.getDate() + deltaDays)
  return toIsoDate(base.getFullYear(), base.getMonth(), base.getDate())
}

function parseIsoDateParts(value: string): { year: number; monthIndex0: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null
  const date = new Date(year, month - 1, day)
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null
  return { year, monthIndex0: month - 1, day }
}

function parseDateTimeParts(value: string): { date: string; hour: number; minute: number } {
  const trimmed = value.trim()
  const match = /^(\d{4}-\d{2}-\d{2})(?:[T\s](\d{2}):(\d{2}))?/.exec(trimmed)
  if (!match) {
    const now = new Date()
    return { date: '', hour: now.getHours(), minute: Math.floor(now.getMinutes() / 5) * 5 }
  }
  const date = parseIsoDateParts(match[1] ?? '') ? match[1]! : ''
  const hour = match[2] != null ? Math.min(23, Math.max(0, Number(match[2]))) : 8
  const minute = match[3] != null ? Math.min(59, Math.max(0, Number(match[3]))) : 0
  return { date, hour, minute }
}

function formatDisplayDate(isoDate: string): string {
  const parts = parseIsoDateParts(isoDate)
  if (!parts) return ''
  return `${pad2(parts.day)}/${pad2(parts.monthIndex0 + 1)}/${parts.year}`
}

type DayCell = {
  iso: string
  day: number
  inMonth: boolean
  isWeekend: boolean
}

function buildMonthGrid(year: number, monthIndex0: number): DayCell[] {
  const firstOfMonth = new Date(year, monthIndex0, 1)
  const monBasedOffset = (firstOfMonth.getDay() + 6) % 7
  const gridStart = new Date(year, monthIndex0, 1 - monBasedOffset)
  const cells: DayCell[] = []
  for (let idx = 0; idx < 42; idx += 1) {
    const d = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + idx)
    const dow = d.getDay()
    cells.push({
      iso: toIsoDate(d.getFullYear(), d.getMonth(), d.getDate()),
      day: d.getDate(),
      inMonth: d.getFullYear() === year && d.getMonth() === monthIndex0,
      isWeekend: dow === 0 || dow === 6,
    })
  }
  return cells
}

type AnchorRect = {
  top: number
  left: number
  placeAbove: boolean
}

function computePopoverRect(trigger: HTMLElement, popoverWidth: number, estimatedHeight: number): AnchorRect {
  const rect = trigger.getBoundingClientRect()
  const spaceBelow = window.innerHeight - rect.bottom
  const placeAbove = spaceBelow < estimatedHeight && rect.top > estimatedHeight
  const top = placeAbove ? Math.max(12, rect.top - estimatedHeight - 6) : Math.min(window.innerHeight - estimatedHeight - 12, rect.bottom + 6)
  const maxLeft = Math.max(12, window.innerWidth - popoverWidth - 12)
  const left = Math.min(maxLeft, Math.max(12, rect.left))
  return { top, left, placeAbove }
}

type PopoverProps = {
  open: boolean
  triggerRef: React.RefObject<HTMLButtonElement | null>
  selectedDate: string
  mode: 'date' | 'datetime'
  hour?: number
  minute?: number
  allowClear?: boolean
  onSelectDate: (isoDate: string) => void
  onChangeTime?: (hour: number, minute: number) => void
  onClear?: () => void
  onClose: () => void
}

const QUICK_TIMES: Array<[number, number, string]> = [
  [8, 0, '08:00'],
  [9, 0, '09:00'],
  [13, 0, '13:00'],
  [17, 0, '17:00'],
]

function CalendarPopover({
  open,
  triggerRef,
  selectedDate,
  mode,
  hour = 8,
  minute = 0,
  allowClear = false,
  onSelectDate,
  onChangeTime,
  onClear,
  onClose,
}: PopoverProps) {
  const popoverRef = useRef<HTMLDivElement>(null)
  const today = todayIsoLocal()
  const initialParts = parseIsoDateParts(selectedDate) ?? parseIsoDateParts(today)!
  const [viewYear, setViewYear] = useState(initialParts.year)
  const [viewMonth, setViewMonth] = useState(initialParts.monthIndex0)
  const [pickingMonth, setPickingMonth] = useState(false)
  const [anchor, setAnchor] = useState<AnchorRect | null>(null)

  const popoverWidth = 286
  const estimatedHeight = mode === 'datetime' ? 426 : 332

  useEffect(() => {
    if (!open) return
    const next = parseIsoDateParts(selectedDate) ?? parseIsoDateParts(todayIsoLocal())!
    setViewYear(next.year)
    setViewMonth(next.monthIndex0)
    setPickingMonth(false)

    const updatePosition = () => {
      if (!triggerRef.current) return
      setAnchor(computePopoverRect(triggerRef.current, popoverWidth, estimatedHeight))
    }
    updatePosition()

    function onMouseDown(event: MouseEvent) {
      const target = event.target as Node
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return
      if (target instanceof Element && target.closest('[data-select-dropdown-menu="true"]')) return
      onClose()
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }
    function onScroll(event: Event) {
      if (event.target instanceof Element && event.target.closest('[data-select-dropdown-menu="true"]')) return
      updatePosition()
    }
    window.addEventListener('mousedown', onMouseDown)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [estimatedHeight, onClose, open, selectedDate, triggerRef])

  const cells = useMemo(() => buildMonthGrid(viewYear, viewMonth), [viewMonth, viewYear])

  if (!open || !anchor) return null

  function shiftMonth(delta: number) {
    const next = new Date(viewYear, viewMonth + delta, 1)
    setViewYear(next.getFullYear())
    setViewMonth(next.getMonth())
  }

  return createPortal(
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="Chọn ngày"
      style={{ top: anchor.top, left: anchor.left, width: popoverWidth }}
      className="fixed z-[120] rounded-[14px] border border-[#EBEBEB] bg-white p-3.5 text-[#111111] shadow-[0_12px_32px_rgba(17,17,17,0.08)]"
    >
      {/* Header */}
      <div className="flex items-center justify-between gap-1">
        <button
          type="button"
          onClick={() => (pickingMonth ? setViewYear((y) => y - 1) : shiftMonth(-1))}
          aria-label={pickingMonth ? 'Năm trước' : 'Tháng trước'}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#52525B] transition-colors hover:bg-[#F5F5F5] hover:text-[#111111]"
        >
          <ChevronLeft size={15} strokeWidth={1.5} />
        </button>

        <button
          type="button"
          onClick={() => setPickingMonth((current) => !current)}
          className="rounded-md px-2.5 py-1 text-[13px] font-semibold tracking-tight text-[#111111] transition-colors hover:bg-[#F5F5F5]"
        >
          {pickingMonth ? `Năm ${viewYear}` : `Tháng ${viewMonth + 1}, ${viewYear}`}
        </button>

        <button
          type="button"
          onClick={() => (pickingMonth ? setViewYear((y) => y + 1) : shiftMonth(1))}
          aria-label={pickingMonth ? 'Năm sau' : 'Tháng sau'}
          className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#52525B] transition-colors hover:bg-[#F5F5F5] hover:text-[#111111]"
        >
          <ChevronRight size={15} strokeWidth={1.5} />
        </button>
      </div>

      {pickingMonth ? (
        <div className="mt-3 grid grid-cols-3 gap-1.5">
          {MONTH_LABELS.map((label, monthIdx) => {
            const active = monthIdx === viewMonth
            return (
              <button
                key={label}
                type="button"
                onClick={() => {
                  setViewMonth(monthIdx)
                  setPickingMonth(false)
                }}
                className={`h-9 rounded-lg text-[12.5px] font-medium tabular-nums transition-colors ${
                  active ? 'bg-[#18181B] text-white' : 'text-[#3F3F46] hover:bg-[#EAEAEA] hover:text-[#111111]'
                }`}
              >
                {label}
              </button>
            )
          })}
        </div>
      ) : (
        <>
          {/* Weekdays */}
          <div className="mt-2.5 grid grid-cols-7 text-center">
            {WEEKDAYS_MON_FIRST.map((day) => (
              <span key={day} className="py-1 text-[11px] font-medium text-[#9CA3AF]">
                {day}
              </span>
            ))}
          </div>

          {/* Days Grid */}
          <div className="mt-0.5 grid grid-cols-7 gap-0.5">
            {cells.map((cell) => {
              const isSelected = cell.iso === selectedDate
              const isToday = cell.iso === today
              return (
                <button
                  key={cell.iso}
                  type="button"
                  onClick={() => {
                    onSelectDate(cell.iso)
                    if (mode === 'date') onClose()
                  }}
                  className={`relative flex h-8 w-full items-center justify-center rounded-lg text-[12.5px] tabular-nums transition-colors ${
                    isSelected
                      ? 'bg-[#18181B] font-medium text-white'
                      : isToday
                        ? 'border border-[#D4D4D8] bg-[#F7F7F7] font-semibold text-[#111111] hover:bg-[#EAEAEA]'
                        : !cell.inMonth
                          ? 'text-[#D4D4D8] hover:bg-[#F5F5F5] hover:text-[#71717A]'
                          : cell.isWeekend
                            ? 'text-[#71717A] hover:bg-[#EAEAEA] hover:text-[#111111]'
                            : 'text-[#111111] hover:bg-[#EAEAEA]'
                  }`}
                >
                  <span>{cell.day}</span>
                  {isToday ? (
                    <span
                      className={`absolute bottom-1 h-1 w-1 rounded-full ${
                        isSelected ? 'bg-[#60A5FA]' : 'bg-[#1D8BF1]'
                      }`}
                      aria-hidden="true"
                    />
                  ) : null}
                </button>
              )
            })}
          </div>
        </>
      )}

      {/* Optional Time Controls for DateTimePicker */}
      {mode === 'datetime' && onChangeTime ? (
        <div className="mt-2.5 space-y-2 border-t border-[#F4F4F5] pt-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[#52525B]">
              <Clock size={13} strokeWidth={1.5} />
              <span>Giờ</span>
            </span>
            <div className="flex items-center gap-1">
              <SelectDropdown
                ariaLabel="Giờ"
                variant="compact"
                value={String(hour)}
                onChange={(val) => onChangeTime(Number(val), minute)}
                className="w-[56px] tabular-nums"
                menuMinWidth={76}
                options={Array.from({ length: 24 }, (_, h) => ({
                  value: String(h),
                  label: pad2(h),
                }))}
              />
              <span className="text-[12px] font-semibold text-[#71717A]">:</span>
              <SelectDropdown
                ariaLabel="Phút"
                variant="compact"
                value={String(minute)}
                onChange={(val) => onChangeTime(hour, Number(val))}
                className="w-[56px] tabular-nums"
                menuMinWidth={76}
                align="right"
                options={Array.from({ length: 60 }, (_, m) => ({
                  value: String(m),
                  label: pad2(m),
                }))}
              />
            </div>
          </div>
          <div className="flex flex-wrap gap-1">
            {QUICK_TIMES.map(([h, m, label]) => (
              <button
                key={label}
                type="button"
                onClick={() => onChangeTime(h, m)}
                className={`h-6 rounded-full px-2 text-[11px] font-medium tabular-nums transition-colors ${
                  hour === h && minute === m
                    ? 'bg-[#18181B] text-white'
                    : 'bg-[#F5F5F5] text-[#52525B] hover:bg-[#EAEAEA] hover:text-[#111111]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {/* Footer Quick Actions */}
      <div className="mt-2.5 flex items-center justify-between gap-1.5 border-t border-[#F4F4F5] pt-2.5">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              onSelectDate(today)
              if (mode === 'date') onClose()
            }}
            className="btn btn-xs btn-soft"
          >
            Hôm nay
          </button>
          <button
            type="button"
            onClick={() => {
              onSelectDate(addDaysIso(today, -1))
              if (mode === 'date') onClose()
            }}
            className="btn btn-xs"
          >
            Hôm qua
          </button>
        </div>
        <div className="flex items-center gap-1">
          {allowClear && onClear ? (
            <button
              type="button"
              onClick={() => {
                onClear()
                onClose()
              }}
              className="btn btn-xs btn-ghost"
            >
              Xóa
            </button>
          ) : null}
          {mode === 'datetime' ? (
            <button type="button" onClick={onClose} className="btn btn-xs btn-primary">
              Xong
            </button>
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  )
}

type DatePickerProps = {
  value: string
  onChange: (isoDate: string) => void
  variant?: 'pill' | 'field'
  placeholder?: string
  allowClear?: boolean
  disabled?: boolean
  ariaLabel?: string
  className?: string
}

export function DatePicker({
  value,
  onChange,
  variant = 'pill',
  placeholder = 'Chọn ngày',
  allowClear = false,
  disabled = false,
  ariaLabel,
  className = '',
}: DatePickerProps) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const formatted = formatDisplayDate(value)

  const shapeClass =
    variant === 'pill'
      ? 'h-8 rounded-full border-[#E2E2E2] px-3 text-[12px] font-medium'
      : 'h-8 rounded-[8px] border-[#EBEBEB] px-2.5 text-[12.5px] font-normal'

  return (
    <>
      <div
        className={`inline-flex items-center justify-between gap-1.5 border bg-white text-[#111111] transition-colors hover:bg-[#F5F5F5] ${shapeClass} ${
          open ? 'border-[#18181B] bg-[#F5F5F5]' : ''
        } ${disabled ? 'pointer-events-none opacity-45' : ''} ${className}`.trim()}
      >
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled}
          aria-label={ariaLabel || placeholder}
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
          className="inline-flex h-full min-w-0 flex-1 items-center gap-1.5 tabular-nums text-left outline-none"
        >
          <Calendar size={14} strokeWidth={1.5} className="shrink-0 text-[#52525B]" />
          <span className={formatted ? 'text-[#111111]' : 'text-[#71717A]'}>{formatted || placeholder}</span>
        </button>
        {allowClear && formatted ? (
          <button
            type="button"
            disabled={disabled}
            aria-label="Xóa ngày"
            onClick={() => onChange('')}
            className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[#71717A] hover:bg-[#E4E4E7] hover:text-[#111111]"
          >
            <X size={11} strokeWidth={1.75} />
          </button>
        ) : null}
      </div>

      <CalendarPopover
        open={open}
        triggerRef={triggerRef}
        selectedDate={value}
        mode="date"
        allowClear={allowClear}
        onSelectDate={(next) => onChange(next)}
        onClear={() => onChange('')}
        onClose={() => setOpen(false)}
      />
    </>
  )
}

type DateTimePickerProps = {
  value: string
  onChange: (dateTime: string) => void
  placeholder?: string
  allowClear?: boolean
  disabled?: boolean
  ariaLabel?: string
  className?: string
}

export function DateTimePicker({
  value,
  onChange,
  placeholder = 'Chọn ngày & giờ',
  allowClear = false,
  disabled = false,
  ariaLabel,
  className = '',
}: DateTimePickerProps) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const parts = parseDateTimeParts(value)
  const displayDate = formatDisplayDate(parts.date)
  const displayText = displayDate ? `${displayDate} · ${pad2(parts.hour)}:${pad2(parts.minute)}` : ''

  return (
    <>
      <div
        className={`inline-flex h-8 w-full items-center justify-between gap-1.5 rounded-[8px] border border-[#EBEBEB] bg-white px-2.5 text-left text-[12.5px] text-[#111111] transition-colors hover:bg-[#F5F5F5] ${
          open ? 'border-[#18181B] bg-[#F5F5F5]' : ''
        } ${disabled ? 'pointer-events-none opacity-45' : ''} ${className}`.trim()}
      >
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled}
          aria-label={ariaLabel || placeholder}
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
          className="inline-flex h-full min-w-0 flex-1 items-center gap-1.5 tabular-nums outline-none"
        >
          <Calendar size={14} strokeWidth={1.5} className="shrink-0 text-[#52525B]" />
          <span className={`truncate ${displayText ? 'text-[#111111]' : 'text-[#71717A]'}`}>
            {displayText || placeholder}
          </span>
        </button>
        {allowClear && displayText ? (
          <button
            type="button"
            disabled={disabled}
            aria-label="Xóa thời gian"
            onClick={() => onChange('')}
            className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[#71717A] hover:bg-[#E4E4E7] hover:text-[#111111]"
          >
            <X size={11} strokeWidth={1.75} />
          </button>
        ) : null}
      </div>

      <CalendarPopover
        open={open}
        triggerRef={triggerRef}
        selectedDate={parts.date}
        mode="datetime"
        hour={parts.hour}
        minute={parts.minute}
        allowClear={allowClear}
        onSelectDate={(nextIso) => onChange(`${nextIso}T${pad2(parts.hour)}:${pad2(parts.minute)}`)}
        onChangeTime={(nextHour, nextMinute) => {
          const baseDate = parts.date || todayIsoLocal()
          onChange(`${baseDate}T${pad2(nextHour)}:${pad2(nextMinute)}`)
        }}
        onClear={() => onChange('')}
        onClose={() => setOpen(false)}
      />
    </>
  )
}
