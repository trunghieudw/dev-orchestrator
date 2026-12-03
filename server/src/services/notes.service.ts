import fs from 'node:fs/promises'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { CURRENT_SCHEMA_VERSION, getConfig, ISSUE_KEY_RE } from '../config'
import { recordDiagnosticLog } from '../utils/diagnostics'
import { ApiError } from '../utils/http'
import { readJsonFile, withFileLock, writeJsonAtomic } from '../utils/json-file'
import { SchemaVersionTooNewError } from '../utils/storage-guard'
import { formatJiraDcTimestamp, localDateString, parseJiraStarted, roundUpToQuarterSeconds } from '../utils/jira-time'
import { nextWorkDayIso } from '../utils/jira-sprint'
import { parseSmartNoteCapture } from '../utils/note-parser'
import { readDailyConfig } from './daily-config.service'
import { getDailyCommitsByTask } from './git.service'
import { localDateOfIso, noteDisplaySeconds, overdueDays } from './notes-logic'

export type NoteCategory = 'urgent' | 'todo' | 'waiting' | 'tech'
export type NoteStatus = 'todo' | 'in_progress' | 'done' | 'skipped'

export type NoteChecklistItem = {
  id: string
  text: string
  done: boolean
}

export type DevNote = {
  id: string
  title: string
  body: string
  category: NoteCategory
  status: NoteStatus
  pinned: boolean
  linkedIssueKey: string | null
  checklist: NoteChecklistItem[]
  trackedSeconds: number
  runningSince: number | null
  remindAt: string | null
  reminderFired: boolean
  targetDate: string
  createdAt: string
  completedAt: string | null
  loggedToWorklog: boolean
  queuedForWorklog: boolean
  sortOrder: number | null
  archived: boolean
}

export type NoteView = DevNote & {
  overdueDays: number
  displaySeconds: number
  running: boolean
}

export type AdhocPlanNote = {
  id: string
  title: string
  suggestedIssueKey: string
  suggestedSeconds: number
  suggestedComment: string
  queuedForWorklog: boolean
}

export type DueNote = {
  id: string
  title: string
  remindAt: string
}

export type StandupSummary = {
  date: string
  summary: string
  notes: Array<{ id: string; title: string; linkedIssueKey: string | null }>
  commits: string[]
}

export type NoteWriteInput = {
  rawInput?: string
  raw?: string
  title?: string
  body?: string
  category?: NoteCategory
  status?: NoteStatus
  linkedIssueKey?: string | null
  pinned?: boolean
  remindAt?: string | null
  targetDate?: string | null
  checklist?: Array<{ id?: string; text: string; done?: boolean }>
}

export type NotePatch = {
  title?: string
  body?: string
  category?: NoteCategory
  status?: NoteStatus
  pinned?: boolean
  linkedIssueKey?: string | null
  checklist?: Array<{ id?: string; text: string; done?: boolean }>
  remindAt?: string | null
  targetDate?: string | null
  loggedToWorklog?: boolean
  queuedForWorklog?: boolean
  archived?: boolean
}

export type NoteQuery = {
  category?: NoteCategory
  status?: NoteStatus
  pinned?: boolean
  linkedIssueKey?: string
  q?: string
  includeClosed?: boolean
  includeArchived?: boolean
}

const LOCK = 'dev-notes'
const CATEGORIES = new Set<NoteCategory>(['urgent', 'todo', 'waiting', 'tech'])
const STATUSES = new Set<NoteStatus>(['todo', 'in_progress', 'done', 'skipped'])

let notesFileOverride: string | null = null

export function setNotesFileForTests(file: string | null): void {
  notesFileOverride = file
}

function notesPath(): string {
  if (notesFileOverride) return notesFileOverride
  return path.join(getConfig().dataDir, 'dev-notes.json')
}

function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${randomBytes(3).toString('hex')}`
}

function asCategory(value: unknown): NoteCategory {
  if (value === 'snippet') return 'tech'
  return typeof value === 'string' && CATEGORIES.has(value as NoteCategory) ? (value as NoteCategory) : 'todo'
}

function asStatus(value: unknown): NoteStatus {
  return typeof value === 'string' && STATUSES.has(value as NoteStatus) ? (value as NoteStatus) : 'todo'
}

function sanitizeChecklist(value: unknown): NoteChecklistItem[] {
  if (!Array.isArray(value)) return []
  const items: NoteChecklistItem[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue
    const row = entry as { id?: unknown; text?: unknown; done?: unknown }
    const text = typeof row.text === 'string' ? row.text.trim().slice(0, 500) : ''
    if (!text) continue
    const id = typeof row.id === 'string' && row.id.trim() ? row.id.trim().slice(0, 40) : newId('chk')
    items.push({ id, text, done: row.done === true })
    if (items.length >= 30) break
  }
  return items
}

function dateFromCreated(createdAt: string): string {
  const parsed = new Date(createdAt)
  if (Number.isNaN(parsed.getTime())) return localDateString(new Date())
  return localDateString(parsed)
}

function sanitizeNote(value: unknown): DevNote | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  if (typeof row.id !== 'string' || !row.id.trim()) return null
  if (typeof row.title !== 'string' || !row.title.trim()) return null
  const trackedSeconds = typeof row.trackedSeconds === 'number' && Number.isFinite(row.trackedSeconds) ? Math.max(0, Math.round(row.trackedSeconds)) : 0
  const runningSince = typeof row.runningSince === 'number' && Number.isFinite(row.runningSince) ? row.runningSince : null
  const createdAt = typeof row.createdAt === 'string' && row.createdAt ? row.createdAt : new Date().toISOString()
  const linkedRaw = typeof row.linkedIssueKey === 'string' ? row.linkedIssueKey.trim().toUpperCase() : ''
  const linked = linkedRaw && ISSUE_KEY_RE.test(linkedRaw) ? linkedRaw : null
  const targetDate = typeof row.targetDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.targetDate) ? row.targetDate : dateFromCreated(createdAt)
  return {
    id: row.id,
    title: row.title.trim().slice(0, 300),
    body: typeof row.body === 'string' ? row.body.slice(0, 8000) : '',
    category: asCategory(row.category),
    status: asStatus(row.status),
    pinned: row.pinned === true,
    linkedIssueKey: linked,
    checklist: sanitizeChecklist(row.checklist),
    trackedSeconds,
    runningSince,
    remindAt: typeof row.remindAt === 'string' && row.remindAt ? row.remindAt : null,
    reminderFired: row.reminderFired === true,
    targetDate,
    createdAt,
    completedAt: typeof row.completedAt === 'string' && row.completedAt ? row.completedAt : null,
    loggedToWorklog: row.loggedToWorklog === true,
    queuedForWorklog: row.queuedForWorklog === true,
    sortOrder: typeof row.sortOrder === 'number' && Number.isFinite(row.sortOrder) ? row.sortOrder : null,
    archived: row.archived === true,
  }
}

async function backupCorruptNotesFile(targetPath: string): Promise<string | null> {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backupPath = `${targetPath}.corrupt.${stamp}.bak`
  try {
    await fs.copyFile(targetPath, backupPath)
    return backupPath
  } catch {
    return null
  }
}

async function readAll(): Promise<DevNote[]> {
  const target = notesPath()
  let raw: unknown
  try {
    raw = await readJsonFile(target)
  } catch (error) {
    if (error instanceof SchemaVersionTooNewError) throw error
    if (error instanceof SyntaxError) {
      const backupPath = await backupCorruptNotesFile(target)
      recordDiagnosticLog(
        'warn',
        'notes',
        backupPath
          ? `File dev-notes.json bị lỗi JSON; đã sao lưu bản gốc tại ${path.basename(backupPath)} trước khi dùng danh sách rỗng.`
          : 'File dev-notes.json bị lỗi JSON; tạm trả danh sách rỗng.',
      )
    }
    return []
  }
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' && Array.isArray((raw as { notes?: unknown }).notes) ? (raw as { notes: unknown[] }).notes : []
  return list.map(sanitizeNote).filter((note): note is DevNote => note !== null)
}

async function writeAll(notes: DevNote[]): Promise<void> {
  await writeJsonAtomic(notesPath(), { schemaVersion: CURRENT_SCHEMA_VERSION, notes })
}

function parseKey(value: string | null | undefined): string | null {
  if (value == null) return null
  const key = value.trim().toUpperCase()
  if (!key) return null
  if (!ISSUE_KEY_RE.test(key)) throw new ApiError(400, 'Mã issue không hợp lệ')
  return key
}

function parseTargetDate(value: string | null | undefined, fallback: string): string {
  if (value == null || value.trim() === '') return fallback
  const text = value.trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new ApiError(400, 'targetDate không hợp lệ')
  const [year, month, day] = text.split('-').map(Number)
  const date = new Date(year, month - 1, day)
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    throw new ApiError(400, 'targetDate không hợp lệ')
  }
  return text
}

function parseRemind(value: string | null | undefined): string | null {
  if (value == null || value.trim() === '') return null
  const date = parseJiraStarted(value)
  if (!date) throw new ApiError(400, 'remindAt không hợp lệ')
  return formatJiraDcTimestamp(date)
}

export function assertNoteDate(value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new ApiError(400, 'Ngày không hợp lệ')
  return parseTargetDate(value, '')
}

function toView(note: DevNote, now: Date): NoteView {
  const today = localDateString(now)
  return {
    ...note,
    overdueDays: overdueDays(note.status, note.targetDate, today),
    displaySeconds: noteDisplaySeconds(note, now.getTime()),
    running: note.runningSince != null,
  }
}

function pauseOne(note: DevNote, nowMs: number): DevNote {
  if (note.runningSince == null) return note
  return { ...note, trackedSeconds: noteDisplaySeconds(note, nowMs), runningSince: null }
}

function isClosed(note: DevNote): boolean {
  return note.status === 'done' || note.status === 'skipped'
}

function isDue(note: DevNote, now: Date): boolean {
  if (isClosed(note) || !note.remindAt || note.reminderFired) return false
  const at = parseJiraStarted(note.remindAt)
  return Boolean(at && at.getTime() <= now.getTime())
}

function leadRank(note: DevNote): number {
  return note.pinned || note.category === 'urgent' ? 0 : 1
}

export async function listNotes(query: NoteQuery = {}, now = new Date()): Promise<{ notes: NoteView[]; today: string }> {
  const notes = await readAll()
  const today = localDateString(now)
  const needle = query.q?.trim().toLowerCase() ?? ''
  const filtered = notes.filter((note) => {
    if (!query.includeArchived && note.archived) return false
    if (query.category && note.category !== query.category) return false
    if (query.status && note.status !== query.status) return false
    if (!query.includeClosed && !query.status && isClosed(note)) return false
    if (query.pinned != null && note.pinned !== query.pinned) return false
    if (query.linkedIssueKey && note.linkedIssueKey !== query.linkedIssueKey.trim().toUpperCase()) return false
    if (needle) {
      const haystack = [note.title, note.body, note.linkedIssueKey ?? '', ...note.checklist.map((item) => item.text)].join('\n').toLowerCase()
      if (!haystack.includes(needle)) return false
    }
    return true
  })
  filtered.sort((left, right) => {
    if (left.sortOrder != null && right.sortOrder != null && left.sortOrder !== right.sortOrder) {
      return left.sortOrder - right.sortOrder
    }
    const lead = leadRank(left) - leadRank(right)
    if (lead !== 0) return lead
    const late = overdueDays(right.status, right.targetDate, today) - overdueDays(left.status, left.targetDate, today)
    if (late !== 0) return late
    return right.createdAt.localeCompare(left.createdAt)
  })
  return { notes: filtered.map((note) => toView(note, now)), today }
}

export async function createNote(input: NoteWriteInput, now = new Date()): Promise<NoteView> {
  const rawText = input.rawInput ?? input.raw ?? ''
  const parsed = rawText.trim() ? parseSmartNoteCapture(rawText, now) : null
  const markedUrgent = parsed?.category === 'urgent'
  const title = (parsed?.title || input.title || '').trim()
  if (!title) throw new ApiError(400, 'Thiếu tiêu đề')
  if (input.category && !CATEGORIES.has(input.category)) throw new ApiError(400, 'category không hợp lệ')
  if (input.status && !STATUSES.has(input.status)) throw new ApiError(400, 'status không hợp lệ')
  const today = localDateString(now)
  const status = input.status ?? 'todo'
  const note: DevNote = {
    id: newId('note'),
    title: title.slice(0, 300),
    body: (input.body ?? parsed?.body ?? '').slice(0, 8000),
    category: markedUrgent ? 'urgent' : (input.category ?? parsed?.category ?? 'todo'),
    status,
    pinned: markedUrgent ? true : input.pinned === true,
    linkedIssueKey: parsed?.linkedIssueKey && ISSUE_KEY_RE.test(parsed.linkedIssueKey) ? parsed.linkedIssueKey : parseKey(input.linkedIssueKey),
    checklist: sanitizeChecklist(input.checklist ?? []),
    trackedSeconds: 0,
    runningSince: null,
    remindAt: parsed?.remindAt ?? parseRemind(input.remindAt),
    reminderFired: false,
    targetDate: parseTargetDate(input.targetDate, today),
    createdAt: now.toISOString(),
    completedAt: status === 'done' ? now.toISOString() : null,
    loggedToWorklog: false,
    queuedForWorklog: false,
    sortOrder: null,
    archived: false,
  }
  return withFileLock(LOCK, async () => {
    const notes = await readAll()
    const orders = notes.map((item) => item.sortOrder).filter((val): val is number => val != null)
    if (orders.length > 0) note.sortOrder = Math.min(...orders) - 1
    notes.push(note)
    await writeAll(notes)
    return toView(note, now)
  })
}

export async function updateNote(id: string, patch: NotePatch, now = new Date()): Promise<NoteView> {
  return withFileLock(LOCK, async () => {
    const notes = await readAll()
    const index = notes.findIndex((note) => note.id === id)
    if (index < 0) throw new ApiError(404, 'Không thấy ghi chú')
    const current = notes[index]
    if (!current) throw new ApiError(404, 'Không thấy ghi chú')
    let next: DevNote = { ...current }
    if (patch.title != null) {
      const title = patch.title.trim()
      if (!title) throw new ApiError(400, 'Thiếu tiêu đề')
      next.title = title.slice(0, 300)
    }
    if (patch.body != null) next.body = patch.body.slice(0, 8000)
    if (patch.category != null) {
      if (!CATEGORIES.has(patch.category)) throw new ApiError(400, 'category không hợp lệ')
      next.category = patch.category
    }
    if (patch.pinned != null) next.pinned = patch.pinned
    if (patch.linkedIssueKey !== undefined) next.linkedIssueKey = parseKey(patch.linkedIssueKey)
    if (patch.checklist != null) next.checklist = sanitizeChecklist(patch.checklist)
    if (patch.remindAt !== undefined) {
      const remindAt = parseRemind(patch.remindAt)
      if (remindAt !== current.remindAt) next.reminderFired = false
      next.remindAt = remindAt
    }
    if (patch.targetDate !== undefined) next.targetDate = parseTargetDate(patch.targetDate, current.targetDate)
    if (patch.loggedToWorklog != null) next.loggedToWorklog = patch.loggedToWorklog
    if (patch.queuedForWorklog != null) next.queuedForWorklog = patch.queuedForWorklog
    if (patch.archived != null) next.archived = patch.archived
    if (patch.status != null && patch.status !== current.status) {
      if (!STATUSES.has(patch.status)) throw new ApiError(400, 'status không hợp lệ')
      if (patch.status === 'done' || patch.status === 'skipped') next = pauseOne(next, now.getTime())
      next.status = patch.status
      next.completedAt = patch.status === 'done' ? (current.completedAt ?? now.toISOString()) : null
      if (patch.status !== 'done') next.archived = false
    }
    notes[index] = next
    await writeAll(notes)
    return toView(next, now)
  })
}

export async function deleteNote(id: string): Promise<void> {
  await withFileLock(LOCK, async () => {
    const notes = await readAll()
    const next = notes.filter((note) => note.id !== id)
    if (next.length === notes.length) throw new ApiError(404, 'Không thấy ghi chú')
    await writeAll(next)
  })
}

export async function applyNoteTimer(id: string, action: 'start' | 'pause' | 'reset', now = new Date()): Promise<NoteView> {
  return withFileLock(LOCK, async () => {
    const notes = await readAll()
    const index = notes.findIndex((note) => note.id === id)
    if (index < 0) throw new ApiError(404, 'Không thấy ghi chú')
    const nowMs = now.getTime()
    const next = notes.map((note) => ({ ...note }))
    const current = next[index]
    if (!current) throw new ApiError(404, 'Không thấy ghi chú')
    if (action === 'reset') {
      next[index] = { ...current, trackedSeconds: 0, runningSince: null }
    } else if (action === 'pause') {
      next[index] = pauseOne(current, nowMs)
    } else {
      for (let cursor = 0; cursor < next.length; cursor += 1) {
        if (cursor === index) continue
        const other = next[cursor]
        if (other) next[cursor] = pauseOne(other, nowMs)
      }
      const paused = next[index] ?? current
      if (paused.runningSince == null) next[index] = { ...paused, runningSince: nowMs }
    }
    await writeAll(next)
    const saved = next[index]
    if (!saved) throw new ApiError(404, 'Không thấy ghi chú')
    return toView(saved, now)
  })
}

export async function peekDueReminders(now = new Date()): Promise<DueNote[]> {
  const notes = await readAll()
  return notes.filter((note) => isDue(note, now)).map((note) => ({
    id: note.id,
    title: note.title,
    remindAt: note.remindAt ?? '',
  }))
}

export async function ackReminder(id: string, now = new Date()): Promise<NoteView> {
  return withFileLock(LOCK, async () => {
    const notes = await readAll()
    const index = notes.findIndex((note) => note.id === id)
    if (index < 0) throw new ApiError(404, 'Không thấy ghi chú')
    const current = notes[index]
    if (!current) throw new ApiError(404, 'Không thấy ghi chú')
    const next = { ...current, reminderFired: true }
    notes[index] = next
    await writeAll(notes)
    return toView(next, now)
  })
}

export async function snoozeReminder(id: string, minutes: number, now = new Date()): Promise<NoteView> {
  const mins = Math.max(1, Math.min(24 * 60, Math.round(minutes)))
  return withFileLock(LOCK, async () => {
    const notes = await readAll()
    const index = notes.findIndex((note) => note.id === id)
    if (index < 0) throw new ApiError(404, 'Không thấy ghi chú')
    const current = notes[index]
    if (!current) throw new ApiError(404, 'Không thấy ghi chú')
    const nextRemindAt = formatJiraDcTimestamp(new Date(now.getTime() + mins * 60_000))
    const next: DevNote = { ...current, remindAt: nextRemindAt, reminderFired: false }
    notes[index] = next
    await writeAll(notes)
    return toView(next, now)
  })
}

export async function reorderNotes(orderedIds: readonly string[], now = new Date()): Promise<{ notes: NoteView[]; today: string }> {
  return withFileLock(LOCK, async () => {
    const notes = await readAll()
    const orderMap = new Map<string, number>()
    orderedIds.forEach((id, idx) => {
      if (!orderMap.has(id)) orderMap.set(id, idx)
    })
    let tail = orderMap.size
    for (let i = 0; i < notes.length; i += 1) {
      const current = notes[i]!
      const explicit = orderMap.get(current.id)
      notes[i] = { ...current, sortOrder: explicit ?? tail++ }
    }
    await writeAll(notes)
    const today = localDateString(now)
    const visible = notes.filter((n) => !n.archived)
    visible.sort((l, r) => (l.sortOrder ?? 0) - (r.sortOrder ?? 0))
    return { notes: visible.map((note) => toView(note, now)), today }
  })
}

export async function clearDoneNotes(now = new Date()): Promise<{ clearedCount: number }> {
  return withFileLock(LOCK, async () => {
    const notes = await readAll()
    let clearedCount = 0
    const next = notes.map((note) => {
      if (note.status === 'done' && !note.archived) {
        clearedCount += 1
        return { ...note, archived: true }
      }
      return note
    })
    if (clearedCount > 0) await writeAll(next)
    return { clearedCount }
  })
}

export async function queueNoteForWorklog(
  id: string,
  issueKeyOverride?: string | null,
  fallbackOverride?: string,
  now = new Date(),
): Promise<{ note: NoteView; issueKey: string }> {
  const cfg = fallbackOverride !== undefined ? { fallbackTaskKey: fallbackOverride } : await readDailyConfig()
  const overrideKey = parseKey(issueKeyOverride)
  const fallbackKey = cfg.fallbackTaskKey.trim().toUpperCase()
  return withFileLock(LOCK, async () => {
    const notes = await readAll()
    const index = notes.findIndex((note) => note.id === id)
    if (index < 0) throw new ApiError(404, 'Không thấy ghi chú')
    const current = notes[index]!
    const targetKey = overrideKey || current.linkedIssueKey || (ISSUE_KEY_RE.test(fallbackKey) ? fallbackKey : '')
    if (!targetKey || !ISSUE_KEY_RE.test(targetKey)) {
      throw new ApiError(400, 'Cần gắn mã issue (#ACME-1042) hoặc đặt Task dự phòng trước khi nạp vào 9h')
    }
    const next: DevNote = {
      ...current,
      linkedIssueKey: overrideKey ?? current.linkedIssueKey ?? targetKey,
      queuedForWorklog: true,
    }
    notes[index] = next
    await writeAll(notes)
    return { note: toView(next, now), issueKey: targetKey }
  })
}

export async function createCheckpointNote(
  input: { title: string; body?: string; linkedIssueKey?: string | null },
  configOverride?: { workDays: number[]; skipDates: string[] },
  now = new Date(),
): Promise<NoteView> {
  const cfg = configOverride ?? (await readDailyConfig())
  const today = localDateString(now)
  const nextDate = nextWorkDayIso(today, cfg.workDays, cfg.skipDates)
  const parsed = parseSmartNoteCapture(input.title, now)
  const cleanTitle = parsed.title || input.title.trim()
  if (!cleanTitle) throw new ApiError(400, 'Nhập nội dung cần làm cho ngày làm việc kế tiếp')
  return createNote(
    {
      title: cleanTitle,
      body: (input.body ?? parsed.body ?? '').trim(),
      category: 'todo',
      pinned: true,
      linkedIssueKey: parsed.linkedIssueKey ?? parseKey(input.linkedIssueKey),
      targetDate: nextDate,
      remindAt: parsed.remindAt,
    },
    now,
  )
}

export async function markNoteLogged(id: string): Promise<void> {
  await withFileLock(LOCK, async () => {
    const notes = await readAll()
    const index = notes.findIndex((note) => note.id === id)
    if (index < 0) return
    const current = notes[index]
    if (!current || (current.loggedToWorklog && !current.queuedForWorklog)) return
    notes[index] = { ...current, loggedToWorklog: true, queuedForWorklog: false }
    await writeAll(notes)
  })
}

export async function listAdhocPlanNotes(date: string, fallbackTaskKey: string, now = new Date()): Promise<AdhocPlanNote[]> {
  const notes = await readAll()
  const nowMs = now.getTime()
  const fallback = fallbackTaskKey.trim().toUpperCase()
  const rows: AdhocPlanNote[] = []
  for (const note of notes) {
    if (note.loggedToWorklog) continue
    const seconds = Math.max(note.trackedSeconds, noteDisplaySeconds(note, nowMs))
    const completedOn = note.status === 'done' && localDateOfIso(note.completedAt) === date
    if (!note.queuedForWorklog && !completedOn && seconds <= 0) continue
    const suggestedIssueKey = note.linkedIssueKey || fallback
    rows.push({
      id: note.id,
      title: note.title,
      suggestedIssueKey,
      suggestedSeconds: roundUpToQuarterSeconds(seconds),
      suggestedComment: note.title,
      queuedForWorklog: note.queuedForWorklog,
    })
  }
  return rows
}

export async function buildStandupSummary(dateStr: string): Promise<StandupSummary> {
  const day = assertNoteDate(dateStr)
  const notes = await readAll()
  const done = notes.filter((note) => note.status === 'done' && localDateOfIso(note.completedAt) === day)
  let commits: string[] = []
  try {
    const scan = await getDailyCommitsByTask(day)
    commits = scan.tasks.flatMap((task) => task.subjects)
  } catch {
    commits = []
  }
  const lines = done.map((note) => `- ${note.title}${note.linkedIssueKey ? ` (${note.linkedIssueKey})` : ''}`)
  for (const subject of commits) {
    const clean = subject.trim()
    if (!clean) continue
    lines.push(clean.startsWith('-') ? clean : `- ${clean}`)
  }
  return {
    date: day,
    notes: done.map((note) => ({ id: note.id, title: note.title, linkedIssueKey: note.linkedIssueKey })),
    commits,
    summary: lines.join('\n'),
  }
}

export const buildStandup = buildStandupSummary
