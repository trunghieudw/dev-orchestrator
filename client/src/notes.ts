import type { DevNote, NoteCategory } from './types'

export const NOTE_CATEGORY_LABEL: Record<NoteCategory, string> = {
  urgent: 'Gấp',
  todo: 'Việc cần làm',
  waiting: 'Chờ phản hồi',
  tech: 'Ghi chú kỹ thuật',
}

export { parseQuickNoteInput, parseSmartNoteCapture } from '../../server/src/utils/note-parser'

export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return true
  return target.isContentEditable
}

export function localDay(iso: string | null | undefined): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

export function liveNoteSeconds(note: Pick<DevNote, 'trackedSeconds' | 'runningSince' | 'displaySeconds'>, now = Date.now()): number {
  if (note.runningSince == null) return Math.max(0, Math.round(note.displaySeconds || note.trackedSeconds))
  return Math.max(0, Math.round(note.trackedSeconds + (now - note.runningSince) / 1000))
}

export function formatNoteClock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds))
  const hours = Math.floor(whole / 3600)
  const minutes = Math.floor((whole % 3600) / 60)
  const secs = whole % 60
  const pad = (value: number) => String(value).padStart(2, '0')
  if (hours > 0) return `${hours}:${pad(minutes)}:${pad(secs)}`
  return `${pad(minutes)}:${pad(secs)}`
}

export function showInTodayDrawer(note: Pick<DevNote, 'status' | 'targetDate' | 'overdueDays'>, today: string): boolean {
  if (note.status === 'done' || note.status === 'skipped') return false
  return note.targetDate === today || note.overdueDays > 0
}

export function formatHoursMinutes(totalSeconds: number): string {
  const total = Math.max(0, Math.round(totalSeconds))
  let hours = Math.floor(total / 3600)
  let minutes = Math.round((total % 3600) / 60)
  if (minutes === 60) {
    hours += 1
    minutes = 0
  }
  return `${hours}h ${minutes}m`
}
