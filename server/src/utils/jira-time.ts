const HOUR = 3600
const DAY = 8 * HOUR

const UNIT_SECONDS: Record<string, number> = {
  w: 5 * DAY,
  d: DAY,
  h: HOUR,
  m: 60,
  s: 1,
}

export class DurationParseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DurationParseError'
  }
}

function fail(message: string): never {
  throw new DurationParseError(message)
}

function asPositiveSeconds(total: number, emptyMessage: string): number {
  if (!Number.isFinite(total)) fail('Thời gian không hợp lệ')
  const seconds = Math.round(total)
  if (seconds <= 0) fail(emptyMessage)
  return seconds
}

export function parseDurationToSeconds(input: string): number {
  const raw = input.trim().toLowerCase().replace(/(\d),(\d)/g, '$1.$2')
  if (!raw) fail('Thời gian không hợp lệ')

  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    return asPositiveSeconds(Number(raw) * 60, 'Thời gian phải lớn hơn 0')
  }

  const re = /(\d+(?:\.\d+)?)\s*([wdhms])/g
  const seen = new Set<string>()
  let total = 0
  let cursor = 0
  let matched = false

  for (const match of raw.matchAll(re)) {
    const index = match.index ?? 0
    if (!/^[\s,]*$/.test(raw.slice(cursor, index))) fail('Thời gian không hợp lệ')
    const unit = match[2]
    if (!unit || seen.has(unit) || UNIT_SECONDS[unit] == null) fail('Thời gian không hợp lệ')
    seen.add(unit)
    const value = Number(match[1])
    if (!Number.isFinite(value) || value < 0) fail('Thời gian không hợp lệ')
    total += value * UNIT_SECONDS[unit]
    cursor = index + match[0].length
    matched = true
  }

  if (!matched || !/^[\s,]*$/.test(raw.slice(cursor))) fail('Thời gian không hợp lệ')
  return asPositiveSeconds(total, 'Thời gian phải lớn hơn 0')
}

export function tryParseDuration(input: string): { ok: true; seconds: number } | { ok: false; error: string } {
  try {
    return { ok: true, seconds: parseDurationToSeconds(input) }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Thời gian không hợp lệ' }
  }
}

export function formatSecondsToDuration(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return '0m'
  let remaining = Math.round(totalSeconds)
  const days = Math.floor(remaining / DAY)
  remaining -= days * DAY
  const hours = Math.floor(remaining / HOUR)
  remaining -= hours * HOUR
  const minutes = Math.floor(remaining / 60)
  const seconds = remaining - minutes * 60
  const parts: string[] = []
  if (days) parts.push(`${days}d`)
  if (hours) parts.push(`${hours}h`)
  if (minutes) parts.push(`${minutes}m`)
  if (seconds) parts.push(`${seconds}s`)
  return parts.join(' ') || '0m'
}

export function roundUpToQuarterSeconds(elapsedSeconds: number): number {
  const whole = Math.max(0, Math.floor(Number.isFinite(elapsedSeconds) ? elapsedSeconds : 0))
  const roundedMinutes = Math.max(15, Math.ceil(whole / 60 / 15) * 15)
  return roundedMinutes * 60
}

function pad(value: number, width = 2): string {
  return String(Math.trunc(Math.abs(value))).padStart(width, '0')
}

export function formatJiraDcTimestamp(date: Date): string {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    fail('Ngày giờ không hợp lệ')
  }
  const offsetMinutes = -date.getTimezoneOffset()
  const sign = offsetMinutes >= 0 ? '+' : '-'
  const abs = Math.abs(offsetMinutes)
  const offset = `${sign}${pad(Math.floor(abs / 60))}${pad(abs % 60)}`
  const year = String(date.getFullYear()).padStart(4, '0')
  return `${year}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}${offset}`
}

export function localDateString(date: Date): string {
  return `${String(date.getFullYear()).padStart(4, '0')}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** Parse a datetime-local value or a Jira DC timestamp (`+0700` or `+07:00`). */
export function parseJiraStarted(input: string): Date | null {
  const trimmed = input.trim()
  if (!trimmed) return null
  const local = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(trimmed)
  if (local) {
    const year = Number(local[1])
    const month = Number(local[2])
    const day = Number(local[3])
    const hour = Number(local[4])
    const minute = Number(local[5])
    const second = Number(local[6] ?? 0)
    const fraction = local[7]
    const ms = fraction ? Number(fraction.padEnd(3, '0').slice(0, 3)) : 0
    const date = new Date(year, month - 1, day, hour, minute, second, ms)
    if (
      Number.isNaN(date.getTime()) ||
      date.getFullYear() !== year ||
      date.getMonth() !== month - 1 ||
      date.getDate() !== day ||
      date.getHours() !== hour ||
      date.getMinutes() !== minute
    ) {
      return null
    }
    return date
  }
  const normalized = trimmed.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')
  const date = new Date(normalized)
  if (Number.isNaN(date.getTime())) return null
  return date
}

export function jiraStartedLocalDate(started: string | null | undefined): string | null {
  if (!started) return null
  const date = parseJiraStarted(started)
  if (!date) return null
  return localDateString(date)
}

export const DEFAULT_LOCAL_OFFSET_MINUTES = 7 * 60

/**
 * Chuẩn hóa mốc thời gian sang ngày YYYY-MM-DD tại múi giờ cố định (mặc định +0700),
 * đảm bảo không lệch ngày giữa môi trường Windows +0700 và CI UTC.
 */
export function dateInTimezoneOffset(
  input: Date | number | string | null | undefined,
  offsetMinutes = DEFAULT_LOCAL_OFFSET_MINUTES,
): string | null {
  if (input == null) return null
  if (typeof input === 'string') {
    const trimmed = input.trim()
    if (!trimmed) return null
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed
    const hasExplicitTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)
    const parsed = parseJiraStarted(trimmed)
    if (!parsed) return null
    if (!hasExplicitTz) {
      return trimmed.slice(0, 10)
    }
    const shifted = new Date(parsed.getTime() + offsetMinutes * 60_000)
    return `${String(shifted.getUTCFullYear()).padStart(4, '0')}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`
  }

  const date = input instanceof Date ? input : new Date(input)
  if (Number.isNaN(date.getTime())) return null
  const shifted = new Date(date.getTime() + offsetMinutes * 60_000)
  return `${String(shifted.getUTCFullYear()).padStart(4, '0')}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}`
}

/**
 * Parse a Jira/ISO timestamp or YYYY-MM-DD date string to UTC epoch milliseconds,
 * interpreting timestamps without explicit timezone in `offsetMinutes` (default +0700).
 */
export function parseTimestampInTimezoneOffset(
  input: string | null | undefined,
  offsetMinutes = DEFAULT_LOCAL_OFFSET_MINUTES,
): number | null {
  if (!input) return null
  const trimmed = input.trim()
  if (!trimmed) return null

  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed)
  if (dateOnly) {
    const year = Number(dateOnly[1])
    const month = Number(dateOnly[2])
    const day = Number(dateOnly[3])
    const utcCheck = new Date(Date.UTC(year, month - 1, day))
    if (
      utcCheck.getUTCFullYear() !== year ||
      utcCheck.getUTCMonth() !== month - 1 ||
      utcCheck.getUTCDate() !== day
    ) {
      return null
    }
    return Date.UTC(year, month - 1, day, 0, 0, 0, 0) - offsetMinutes * 60_000
  }

  const hasExplicitTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed)
  if (!hasExplicitTz) {
    const noTz = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(trimmed)
    if (noTz) {
      const year = Number(noTz[1])
      const month = Number(noTz[2])
      const day = Number(noTz[3])
      const hour = Number(noTz[4])
      const minute = Number(noTz[5])
      const second = Number(noTz[6] ?? 0)
      const ms = noTz[7] ? Number(noTz[7].padEnd(3, '0').slice(0, 3)) : 0
      const utcCheck = new Date(Date.UTC(year, month - 1, day, hour, minute, second, ms))
      if (
        Number.isNaN(utcCheck.getTime()) ||
        utcCheck.getUTCFullYear() !== year ||
        utcCheck.getUTCMonth() !== month - 1 ||
        utcCheck.getUTCDate() !== day ||
        utcCheck.getUTCHours() !== hour ||
        utcCheck.getUTCMinutes() !== minute
      ) {
        return null
      }
      return utcCheck.getTime() - offsetMinutes * 60_000
    }
  }

  const parsed = parseJiraStarted(trimmed)
  return parsed ? parsed.getTime() : null
}

export function ensureJiraDcTimestamp(input: string): string {
  const date = parseJiraStarted(input)
  if (!date) fail('started không hợp lệ')
  return formatJiraDcTimestamp(date)
}
