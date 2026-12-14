import type { DevNote, NoteCategory, NoteKind, NoteScope } from './types'

export const NOTE_CATEGORY_LABEL: Record<NoteCategory, string> = {
  urgent: 'Gấp',
  todo: 'Việc cần làm',
  waiting: 'Chờ phản hồi',
  tech: 'Ghi chú kỹ thuật',
}

export const NOTE_SCOPE_LABEL: Record<NoteScope, string> = {
  daybook: 'Hôm nay',
  task: 'Theo Task',
  playbook: 'Sổ tay',
}

export const NOTE_KIND_LABEL: Record<NoteKind, string> = {
  note: 'Ghi chú',
  breadcrumb: 'Breadcrumb',
  debug_recipe: 'Debug Recipe',
  leader_private: 'Điều phối',
}

export type NoteTemplatePreset = {
  id: 'debug' | 'meeting' | 'handoff'
  command: string
  label: string
  description: string
  category: NoteCategory
  scope: NoteScope
  kind: NoteKind
  defaultTitle: string
  body: string
  tags: string[]
}

export const NOTE_TEMPLATES: readonly NoteTemplatePreset[] = [
  {
    id: 'debug',
    command: '/template-debug',
    label: 'Debug / Root Cause',
    description: 'Triệu chứng, bước tái hiện, nguyên nhân gốc & cách fix',
    category: 'tech',
    scope: 'task',
    kind: 'note',
    defaultTitle: 'Root Cause: ',
    tags: ['debug', 'root-cause'],
    body: [
      '### Triệu chứng / Log lỗi',
      '- ',
      '',
      '### Bước tái hiện (Repro)',
      '1. ',
      '',
      '### Nguyên nhân gốc (Root Cause)',
      '- ',
      '',
      '### Hướng xử lý & File liên quan',
      '- ',
    ].join('\n'),
  },
  {
    id: 'meeting',
    command: '/template-ba',
    label: 'Ghi nhanh họp BA',
    description: 'Quyết định chốt, câu hỏi còn mở & checklist theo dõi',
    category: 'waiting',
    scope: 'daybook',
    kind: 'note',
    defaultTitle: 'Họp BA / Chốt nghiệp vụ: ',
    tags: ['meeting', 'ba'],
    body: [
      '### Nội dung đã chốt với BA',
      '- ',
      '',
      '### Câu hỏi cần xác nhận thêm',
      '- ',
      '',
      '### Hành động tiếp theo',
      '- [ ] ',
    ].join('\n'),
  },
  {
    id: 'handoff',
    command: '/template-handoff',
    label: 'Bàn giao / Tạm cất việc',
    description: 'Nhánh Git hiện tại, chỗ làm dở & case QA cần chú ý',
    category: 'todo',
    scope: 'task',
    kind: 'breadcrumb',
    defaultTitle: 'Tạm cất / Bàn giao: ',
    tags: ['handoff', 'checkpoint'],
    body: [
      '### Đang làm dở tại',
      '- ',
      '',
      '### Thay đổi chính (BE / FE)',
      '- ',
      '',
      '### Lưu ý cho ngày mai / QA',
      '- ',
    ].join('\n'),
  },
] as const

export { parseQuickNoteInput, parseSmartNoteCapture } from '../../server/src/utils/note-parser'
export { detectSecrets, redactText } from '../../server/src/utils/secret-guard'

export function normalizeNoteSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

export function extractIssueReferences(text: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const re = /\[\[([A-Z][A-Z0-9]+-\d+)\]\]|(?<![A-Z0-9-])#([A-Z][A-Z0-9]+-\d+)\b/g
  for (const match of text.matchAll(re)) {
    const key = (match[1] ?? match[2] ?? '').toUpperCase()
    if (key && !seen.has(key)) {
      seen.add(key)
      out.push(key)
    }
  }
  return out
}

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

export function showInTodayDrawer(note: Pick<DevNote, 'status' | 'targetDate' | 'overdueDays' | 'archived'>, today: string): boolean {
  if (note.archived) return false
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
