import { localDateString } from '../utils/jira-time'

export function localDateOfIso(value: string | null | undefined): string | null {
  if (!value) return null
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return localDateString(date)
}

function utcMidnight(ymd: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const utc = Date.UTC(year, month - 1, day)
  const check = new Date(utc)
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null
  return utc
}

export function overdueDays(status: string, targetDate: string, today: string): number {
  if (status !== 'todo' && status !== 'in_progress') return 0
  const from = utcMidnight(targetDate)
  const to = utcMidnight(today)
  if (from == null || to == null || from >= to) return 0
  return Math.round((to - from) / 86_400_000)
}

export function noteDisplaySeconds(note: { trackedSeconds: number; runningSince: number | null }, nowMs: number): number {
  const base = Number.isFinite(note.trackedSeconds) ? Math.max(0, note.trackedSeconds) : 0
  if (note.runningSince == null || !Number.isFinite(note.runningSince)) return Math.round(base)
  return Math.max(0, Math.round(base + (nowMs - note.runningSince) / 1000))
}
