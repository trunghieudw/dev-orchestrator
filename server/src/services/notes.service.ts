import fs from 'node:fs/promises'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { getConfig, ISSUE_KEY_RE } from '../config'
import { collectRuntimeSecretsList, recordDiagnosticLog } from '../utils/diagnostics'
import { ApiError } from '../utils/http'
import { readJsonFile, withFileLock, writeJsonAtomic, writeTextAtomic } from '../utils/json-file'
import { formatJiraDcTimestamp, localDateString, parseJiraStarted, roundUpToQuarterSeconds } from '../utils/jira-time'
import { nextWorkDayIso } from '../utils/jira-sprint'
import { normalizeTag, parseSmartNoteCapture } from '../utils/note-parser'
import {
  assertSafeAttachmentFilename,
  buildAttachmentFilename,
  parseNoteAttachmentPayload,
  resolveSafeAttachmentAbsPath,
  type AllowedAttachmentMime,
} from '../utils/note-attachments'
import { detectSecrets, redactText, type SecretWarning } from '../utils/secret-guard'
import { extractSchemaVersion, NOTES_SCHEMA_VERSION, SchemaVersionTooNewError } from '../utils/storage-guard'
import { readDailyConfig } from './daily-config.service'
import { getDailyCommitsByTask } from './git.service'
import {
  buildNoteSearchDocument,
  localDateOfIso,
  matchSearchDocument,
  noteDisplaySeconds,
  overdueDays,
  renderNoteMarkdownFile,
  resolveMdRelativePath,
  type NoteDebugRecipe,
  type NoteGitContext,
  type NoteIndexDocument,
  type NoteKind,
  type NoteScope,
} from './notes-logic'

export type { NoteDebugRecipe, NoteGitContext, NoteKind, NoteScope }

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
  scope: NoteScope
  kind: NoteKind
  pinned: boolean
  linkedIssueKey: string | null
  targetMemberUsername: string | null
  tags: string[]
  checklist: NoteChecklistItem[]
  trackedSeconds: number
  runningSince: number | null
  remindAt: string | null
  reminderFired: boolean
  targetDate: string
  createdAt: string
  updatedAt: string
  completedAt: string | null
  loggedToWorklog: boolean
  queuedForWorklog: boolean
  sortOrder: number | null
  archived: boolean
  gitContext: NoteGitContext | null
  debugRecipe: NoteDebugRecipe | null
  secretWarnings: SecretWarning[]
  sensitiveRedacted: boolean
  mdRelativePath: string | null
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
  scope?: NoteScope
  kind?: NoteKind
  linkedIssueKey?: string | null
  targetMemberUsername?: string | null
  tags?: string[]
  pinned?: boolean
  remindAt?: string | null
  targetDate?: string | null
  checklist?: Array<{ id?: string; text: string; done?: boolean }>
  gitContext?: NoteGitContext | null
  debugRecipe?: NoteDebugRecipe | null
  maskSecrets?: boolean
}

export type NotePatch = {
  title?: string
  body?: string
  category?: NoteCategory
  status?: NoteStatus
  scope?: NoteScope
  kind?: NoteKind
  pinned?: boolean
  linkedIssueKey?: string | null
  targetMemberUsername?: string | null
  tags?: string[]
  checklist?: Array<{ id?: string; text: string; done?: boolean }>
  remindAt?: string | null
  targetDate?: string | null
  loggedToWorklog?: boolean
  queuedForWorklog?: boolean
  archived?: boolean
  gitContext?: NoteGitContext | null
  debugRecipe?: NoteDebugRecipe | null
  maskSecrets?: boolean
}

export type NoteQuery = {
  category?: NoteCategory
  status?: NoteStatus
  scope?: NoteScope
  kind?: NoteKind
  tag?: string
  member?: string
  pinned?: boolean
  linkedIssueKey?: string
  q?: string
  includeClosed?: boolean
  includeArchived?: boolean
  archived?: boolean
}

export type DebugRecipeInput = {
  taskKey?: string | null
  scope?: NoteScope
  title?: string
  method: string
  url: string
  environmentName?: string | null
  status?: number | null
  durationMs?: number | null
  headers?: Array<{ key: string; value: string; enabled?: boolean }>
  queryParams?: Array<{ key: string; value: string; enabled?: boolean }>
  body?: string
  responseBody?: string
  curl?: string
  tags?: string[]
}

const LOCK = 'dev-notes'
const MAX_BODY_CHARS = 100_000
const CATEGORIES = new Set<NoteCategory>(['urgent', 'todo', 'waiting', 'tech'])
const STATUSES = new Set<NoteStatus>(['todo', 'in_progress', 'done', 'skipped'])
const SCOPES = new Set<NoteScope>(['daybook', 'task', 'playbook'])
const KINDS = new Set<NoteKind>(['note', 'breadcrumb', 'debug_recipe', 'leader_private'])

let notesFileOverride: string | null = null

// Incremental RAM Full-Text Search Index keyed by resolved notes file path.
let searchIndexPath: string | null = null
let searchIndexDocs = new Map<string, NoteIndexDocument>()

export function setNotesFileForTests(file: string | null): void {
  notesFileOverride = file
  searchIndexPath = null
  searchIndexDocs.clear()
}

function notesPath(): string {
  if (notesFileOverride) return path.resolve(notesFileOverride)
  return path.resolve(path.join(getConfig().dataDir, 'dev-notes.json'))
}

function notesMarkdownRoot(): string {
  return path.join(path.dirname(notesPath()), 'notes')
}

export function notesAttachmentsRoot(): string {
  return path.join(notesMarkdownRoot(), 'attachments')
}

export type NoteAttachmentSaved = {
  ok: true
  filename: string
  url: string
  markdown: string
  mimeType: AllowedAttachmentMime
  sizeBytes: number
}

export async function saveNoteAttachment(
  input: { noteId?: string | null; mimeType?: string; dataBase64: string; alt?: string },
  now = new Date(),
): Promise<NoteAttachmentSaved> {
  const parsed = parseNoteAttachmentPayload(input)
  const root = path.resolve(notesAttachmentsRoot())
  await fs.mkdir(root, { recursive: true })
  let filename = buildAttachmentFilename(parsed.safeNoteId, parsed.ext, now.getTime())
  let absPath = resolveSafeAttachmentAbsPath(root, filename)

  // Avoid colliding if two screenshots are pasted in the exact same millisecond.
  try {
    await fs.access(absPath)
    const suffix = randomBytes(2).toString('hex')
    filename = `${parsed.safeNoteId}-${now.getTime()}-${suffix}.${parsed.ext}`
    absPath = resolveSafeAttachmentAbsPath(root, filename)
  } catch {
    // Target does not exist yet.
  }

  const tmpPath = `${absPath}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(tmpPath, parsed.buffer)
  try {
    await fs.rename(tmpPath, absPath)
  } catch {
    await fs.copyFile(tmpPath, absPath)
    await fs.unlink(tmpPath).catch(() => undefined)
  }

  const url = `/api/notes/attachments/${filename}`
  return {
    ok: true,
    filename,
    url,
    markdown: `![${parsed.alt}](${url})`,
    mimeType: parsed.mimeType,
    sizeBytes: parsed.buffer.length,
  }
}

export async function readNoteAttachment(
  filename: string,
): Promise<{ filename: string; mimeType: AllowedAttachmentMime; buffer: Buffer }> {
  const { filename: safeName, mimeType } = assertSafeAttachmentFilename(filename)
  const absPath = resolveSafeAttachmentAbsPath(notesAttachmentsRoot(), safeName)
  try {
    const buffer = await fs.readFile(absPath)
    return { filename: safeName, mimeType, buffer }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    if (code === 'ENOENT') {
      throw new ApiError(404, 'Không tìm thấy ảnh đính kèm')
    }
    throw error
  }
}

function resolveSafeMdAbsPath(relPath: string): string {
  const root = path.resolve(notesMarkdownRoot())
  const abs = path.resolve(root, relPath)
  const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`
  if (!abs.toLowerCase().startsWith(prefix.toLowerCase())) {
    throw new ApiError(400, 'Đường dẫn Markdown ghi chú không hợp lệ')
  }
  return abs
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

function inferScope(input: {
  scope?: unknown
  kind?: NoteKind
  category: NoteCategory
  linkedIssueKey: string | null
}): NoteScope {
  if (typeof input.scope === 'string' && SCOPES.has(input.scope as NoteScope)) {
    return input.scope as NoteScope
  }
  if (input.linkedIssueKey) return 'task'
  if (input.kind === 'debug_recipe' || input.category === 'tech') return 'playbook'
  return 'daybook'
}

function asKind(value: unknown, debugRecipe: NoteDebugRecipe | null): NoteKind {
  if (typeof value === 'string' && KINDS.has(value as NoteKind)) {
    return value as NoteKind
  }
  if (debugRecipe) return 'debug_recipe'
  return 'note'
}

function sanitizeTags(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const tag = normalizeTag(item)
    if (tag) seen.add(tag)
    if (seen.size >= 15) break
  }
  return [...seen]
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

function sanitizeGitContext(value: unknown): NoteGitContext | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const branch = typeof row.branch === 'string' ? row.branch.trim().slice(0, 200) : ''
  if (!branch) return null
  const dirtyFiles = Array.isArray(row.dirtyFiles)
    ? row.dirtyFiles
        .filter((f): f is string => typeof f === 'string' && f.trim().length > 0)
        .map((f) => f.trim().slice(0, 300))
        .slice(0, 30)
    : undefined
  return {
    branch,
    repoName: typeof row.repoName === 'string' && row.repoName.trim() ? row.repoName.trim().slice(0, 120) : null,
    ...(dirtyFiles && dirtyFiles.length > 0 ? { dirtyFiles } : {}),
    commitSha: typeof row.commitSha === 'string' && row.commitSha.trim() ? row.commitSha.trim().slice(0, 64) : null,
  }
}

function sanitizeDebugRecipe(value: unknown): NoteDebugRecipe | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const method = typeof row.method === 'string' ? row.method.trim().toUpperCase().slice(0, 16) : ''
  const url = typeof row.url === 'string' ? row.url.trim().slice(0, 2000) : ''
  if (!method || !url) return null
  return {
    method,
    url,
    environmentName: typeof row.environmentName === 'string' && row.environmentName.trim() ? row.environmentName.trim().slice(0, 80) : null,
    status: typeof row.status === 'number' && Number.isFinite(row.status) ? Math.round(row.status) : null,
    durationMs: typeof row.durationMs === 'number' && Number.isFinite(row.durationMs) ? Math.max(0, Math.round(row.durationMs)) : null,
    requestSummary: typeof row.requestSummary === 'string' ? row.requestSummary.slice(0, 8000) : undefined,
    responseSnippet: typeof row.responseSnippet === 'string' ? row.responseSnippet.slice(0, 12_000) : undefined,
    curl: typeof row.curl === 'string' ? row.curl.slice(0, 4000) : undefined,
  }
}

function dateFromCreated(createdAt: string): string {
  const parsed = new Date(createdAt)
  if (Number.isNaN(parsed.getTime())) return localDateString(new Date())
  return localDateString(parsed)
}

function noteTextForSecretScan(note: {
  title: string
  body: string
  checklist: ReadonlyArray<{ text: string }>
  debugRecipe?: NoteDebugRecipe | null
}): string {
  return [
    note.title,
    note.body,
    ...note.checklist.map((c) => c.text),
    note.debugRecipe?.url ?? '',
    note.debugRecipe?.curl ?? '',
    note.debugRecipe?.requestSummary ?? '',
    note.debugRecipe?.responseSnippet ?? '',
  ]
    .filter(Boolean)
    .join('\n')
}

function scanNoteSecrets(note: {
  title: string
  body: string
  checklist: ReadonlyArray<{ text: string }>
  debugRecipe?: NoteDebugRecipe | null
}): SecretWarning[] {
  return detectSecrets(noteTextForSecretScan(note), {
    runtimeSecrets: collectRuntimeSecretsList(),
    includeEmailsAndPaths: false,
  })
}

function applySecretMask(note: DevNote): DevNote {
  const runtimeSecrets = collectRuntimeSecretsList()
  const opts = { runtimeSecrets, includeEmailsAndPaths: false }
  const maskedBody = redactText(note.body, opts)
  const maskedTitle = redactText(note.title, opts) || note.title
  const maskedChecklist = note.checklist.map((item) => ({
    ...item,
    text: redactText(item.text, opts),
  }))
  const maskedRecipe = note.debugRecipe
    ? {
        ...note.debugRecipe,
        url: redactText(note.debugRecipe.url, opts),
        requestSummary: note.debugRecipe.requestSummary ? redactText(note.debugRecipe.requestSummary, opts) : undefined,
        responseSnippet: note.debugRecipe.responseSnippet ? redactText(note.debugRecipe.responseSnippet, opts) : undefined,
        curl: note.debugRecipe.curl ? redactText(note.debugRecipe.curl, opts) : undefined,
      }
    : null
  const updated: DevNote = {
    ...note,
    title: maskedTitle,
    body: maskedBody,
    checklist: maskedChecklist,
    debugRecipe: maskedRecipe,
    sensitiveRedacted: true,
    secretWarnings: [],
  }
  updated.secretWarnings = scanNoteSecrets(updated)
  return updated
}

function sanitizeNote(value: unknown): DevNote | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  if (typeof row.id !== 'string' || !row.id.trim()) return null
  if (typeof row.title !== 'string' || !row.title.trim()) return null
  const trackedSeconds = typeof row.trackedSeconds === 'number' && Number.isFinite(row.trackedSeconds) ? Math.max(0, Math.round(row.trackedSeconds)) : 0
  const runningSince = typeof row.runningSince === 'number' && Number.isFinite(row.runningSince) ? row.runningSince : null
  const createdAt = typeof row.createdAt === 'string' && row.createdAt ? row.createdAt : new Date().toISOString()
  const completedAt = typeof row.completedAt === 'string' && row.completedAt ? row.completedAt : null
  const updatedAt = typeof row.updatedAt === 'string' && row.updatedAt ? row.updatedAt : (completedAt ?? createdAt)
  const linkedRaw = typeof row.linkedIssueKey === 'string' ? row.linkedIssueKey.trim().toUpperCase() : ''
  const linked = linkedRaw && ISSUE_KEY_RE.test(linkedRaw) ? linkedRaw : null
  const targetDate = typeof row.targetDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.targetDate) ? row.targetDate : dateFromCreated(createdAt)
  const category = asCategory(row.category)
  const debugRecipe = sanitizeDebugRecipe(row.debugRecipe)
  const kind = asKind(row.kind, debugRecipe)
  const scope = inferScope({ scope: row.scope, kind, category, linkedIssueKey: linked })
  const title = row.title.trim().slice(0, 300)
  const body = typeof row.body === 'string' ? row.body.slice(0, MAX_BODY_CHARS) : ''
  const checklist = sanitizeChecklist(row.checklist)
  const mdRelativePath =
    typeof row.mdRelativePath === 'string' && row.mdRelativePath.trim()
      ? row.mdRelativePath.trim().replace(/\\/g, '/')
      : resolveMdRelativePath({ id: row.id, title, scope, linkedIssueKey: linked })

  const note: DevNote = {
    id: row.id,
    title,
    body,
    category,
    status: asStatus(row.status),
    scope,
    kind,
    pinned: row.pinned === true,
    linkedIssueKey: linked,
    targetMemberUsername:
      typeof row.targetMemberUsername === 'string' && row.targetMemberUsername.trim()
        ? row.targetMemberUsername.trim().slice(0, 80)
        : null,
    tags: sanitizeTags(row.tags),
    checklist,
    trackedSeconds,
    runningSince,
    remindAt: typeof row.remindAt === 'string' && row.remindAt ? row.remindAt : null,
    reminderFired: row.reminderFired === true,
    targetDate,
    createdAt,
    updatedAt,
    completedAt,
    loggedToWorklog: row.loggedToWorklog === true,
    queuedForWorklog: row.queuedForWorklog === true,
    sortOrder: typeof row.sortOrder === 'number' && Number.isFinite(row.sortOrder) ? row.sortOrder : null,
    archived: row.archived === true,
    gitContext: sanitizeGitContext(row.gitContext),
    debugRecipe,
    secretWarnings: Array.isArray(row.secretWarnings) ? (row.secretWarnings as SecretWarning[]) : scanNoteSecrets({ title, body, checklist, debugRecipe }),
    sensitiveRedacted: row.sensitiveRedacted === true,
    mdRelativePath,
  }
  return note
}

function rebuildSearchIndex(notes: readonly DevNote[]): void {
  searchIndexPath = notesPath()
  searchIndexDocs = new Map()
  for (const note of notes) {
    searchIndexDocs.set(note.id, buildNoteSearchDocument(note))
  }
}

function updateSearchIndexOne(note: DevNote): void {
  if (searchIndexPath !== notesPath()) return
  searchIndexDocs.set(note.id, buildNoteSearchDocument(note))
}

function removeSearchIndexOne(id: string): void {
  if (searchIndexPath !== notesPath()) return
  searchIndexDocs.delete(id)
}

async function writeNoteMarkdown(note: DevNote, previousRelPath?: string | null): Promise<DevNote> {
  const relPath = resolveMdRelativePath({
    id: note.id,
    title: note.title,
    scope: note.scope,
    linkedIssueKey: note.linkedIssueKey,
  })
  const updatedNote = note.mdRelativePath === relPath ? note : { ...note, mdRelativePath: relPath }
  const abs = resolveSafeMdAbsPath(relPath)
  await writeTextAtomic(abs, renderNoteMarkdownFile(updatedNote))
  if (previousRelPath && previousRelPath !== relPath) {
    try {
      await fs.unlink(resolveSafeMdAbsPath(previousRelPath))
    } catch {
      // Ignore missing legacy file
    }
  }
  return updatedNote
}

async function deleteNoteMarkdown(relPath: string | null | undefined): Promise<void> {
  if (!relPath) return
  try {
    await fs.unlink(resolveSafeMdAbsPath(relPath))
  } catch {
    // Ignore missing file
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
    raw = await readJsonFile(target, { supportedVersion: NOTES_SCHEMA_VERSION })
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
    rebuildSearchIndex([])
    return []
  }

  if (raw === null) {
    rebuildSearchIndex([])
    return []
  }

  const foundVersion = extractSchemaVersion(raw)
  const isLegacyV1 = foundVersion === null || foundVersion < NOTES_SCHEMA_VERSION
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { notes?: unknown }).notes)
      ? (raw as { notes: unknown[] }).notes
      : []

  let sanitized = list.map(sanitizeNote).filter((note): note is DevNote => note !== null)
  if (isLegacyV1 && sanitized.length > 0) {
    const migrated: DevNote[] = []
    for (const item of sanitized) {
      migrated.push(await writeNoteMarkdown(item))
    }
    sanitized = migrated
    await writeJsonAtomic(target, { schemaVersion: NOTES_SCHEMA_VERSION, notes: sanitized })
  }
  rebuildSearchIndex(sanitized)
  return sanitized
}

async function writeAll(notes: DevNote[]): Promise<void> {
  await writeJsonAtomic(notesPath(), { schemaVersion: NOTES_SCHEMA_VERSION, notes })
  rebuildSearchIndex(notes)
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
  const qRaw = query.q?.trim() ?? ''
  const tagNeedle = query.tag ? normalizeTag(query.tag) : null
  const memberNeedle = query.member?.trim().toLowerCase() ?? ''

  const filtered = notes.filter((note) => {
    if (query.archived === true) {
      if (!note.archived) return false
    } else if (query.archived === false || !query.includeArchived) {
      if (note.archived) return false
    }
    if (query.scope && note.scope !== query.scope) return false
    if (query.kind && note.kind !== query.kind) return false
    if (query.category && note.category !== query.category) return false
    if (query.status && note.status !== query.status) return false
    if (!query.includeClosed && !query.status && !query.archived && note.scope !== 'playbook' && isClosed(note)) {
      return false
    }
    if (query.pinned != null && note.pinned !== query.pinned) return false
    if (query.linkedIssueKey && note.linkedIssueKey !== query.linkedIssueKey.trim().toUpperCase()) return false
    if (tagNeedle && !note.tags.includes(tagNeedle)) return false
    if (memberNeedle && (note.targetMemberUsername ?? '').toLowerCase() !== memberNeedle) return false
    if (qRaw) {
      const doc = searchIndexDocs.get(note.id) ?? buildNoteSearchDocument(note)
      if (!matchSearchDocument(doc, qRaw)) return false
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

export async function getNoteById(id: string, now = new Date()): Promise<NoteView> {
  const notes = await readAll()
  const found = notes.find((n) => n.id === id)
  if (!found) throw new ApiError(404, 'Không thấy ghi chú')
  return toView(found, now)
}

export async function createNote(input: NoteWriteInput, now = new Date()): Promise<NoteView> {
  const rawText = input.rawInput ?? input.raw ?? ''
  const parsed = rawText.trim() ? parseSmartNoteCapture(rawText, now) : null
  const markedUrgent = parsed?.category === 'urgent'
  const title = (parsed?.title || input.title || '').trim()
  if (!title) throw new ApiError(400, 'Thiếu tiêu đề')
  if (input.category && !CATEGORIES.has(input.category)) throw new ApiError(400, 'category không hợp lệ')
  if (input.status && !STATUSES.has(input.status)) throw new ApiError(400, 'status không hợp lệ')
  if (input.scope && !SCOPES.has(input.scope)) throw new ApiError(400, 'scope không hợp lệ')
  if (input.kind && !KINDS.has(input.kind)) throw new ApiError(400, 'kind không hợp lệ')

  const today = localDateString(now)
  const status = input.status ?? 'todo'
  const linkedIssueKey =
    parsed?.linkedIssueKey && ISSUE_KEY_RE.test(parsed.linkedIssueKey)
      ? parsed.linkedIssueKey
      : parseKey(input.linkedIssueKey)
  const category = markedUrgent ? 'urgent' : (input.category ?? parsed?.category ?? 'todo')
  const debugRecipe = sanitizeDebugRecipe(input.debugRecipe)
  const kind = asKind(input.kind, debugRecipe)
  const scope = inferScope({ scope: input.scope, kind, category, linkedIssueKey })
  const mergedTags = sanitizeTags([...(parsed?.tags ?? []), ...(input.tags ?? [])])
  const checklist = sanitizeChecklist(input.checklist ?? [])
  const id = newId('note')
  const nowIso = now.toISOString()

  let note: DevNote = {
    id,
    title: title.slice(0, 300),
    body: (input.body ?? parsed?.body ?? '').slice(0, MAX_BODY_CHARS),
    category,
    status,
    scope,
    kind,
    pinned: markedUrgent ? true : input.pinned === true,
    linkedIssueKey,
    targetMemberUsername: input.targetMemberUsername?.trim() ? input.targetMemberUsername.trim().slice(0, 80) : null,
    tags: mergedTags,
    checklist,
    trackedSeconds: 0,
    runningSince: null,
    remindAt: parsed?.remindAt ?? parseRemind(input.remindAt),
    reminderFired: false,
    targetDate: parseTargetDate(input.targetDate, today),
    createdAt: nowIso,
    updatedAt: nowIso,
    completedAt: status === 'done' ? nowIso : null,
    loggedToWorklog: false,
    queuedForWorklog: false,
    sortOrder: null,
    archived: false,
    gitContext: sanitizeGitContext(input.gitContext),
    debugRecipe,
    secretWarnings: [],
    sensitiveRedacted: false,
    mdRelativePath: null,
  }

  if (input.maskSecrets) {
    note = applySecretMask(note)
  } else {
    note.secretWarnings = scanNoteSecrets(note)
  }

  return withFileLock(LOCK, async () => {
    const notes = await readAll()
    const orders = notes.map((item) => item.sortOrder).filter((val): val is number => val != null)
    if (orders.length > 0) note.sortOrder = Math.min(...orders) - 1
    note = await writeNoteMarkdown(note)
    notes.push(note)
    await writeAll(notes)
    updateSearchIndexOne(note)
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
    const prevMdPath = current.mdRelativePath
    let next: DevNote = { ...current, updatedAt: now.toISOString() }

    if (patch.title != null) {
      const title = patch.title.trim()
      if (!title) throw new ApiError(400, 'Thiếu tiêu đề')
      next.title = title.slice(0, 300)
    }
    if (patch.body != null) next.body = patch.body.slice(0, MAX_BODY_CHARS)
    if (patch.category != null) {
      if (!CATEGORIES.has(patch.category)) throw new ApiError(400, 'category không hợp lệ')
      next.category = patch.category
    }
    if (patch.scope != null) {
      if (!SCOPES.has(patch.scope)) throw new ApiError(400, 'scope không hợp lệ')
      next.scope = patch.scope
    }
    if (patch.kind != null) {
      if (!KINDS.has(patch.kind)) throw new ApiError(400, 'kind không hợp lệ')
      next.kind = patch.kind
    }
    if (patch.pinned != null) next.pinned = patch.pinned
    if (patch.linkedIssueKey !== undefined) next.linkedIssueKey = parseKey(patch.linkedIssueKey)
    if (patch.targetMemberUsername !== undefined) {
      next.targetMemberUsername = patch.targetMemberUsername?.trim() ? patch.targetMemberUsername.trim().slice(0, 80) : null
    }
    if (patch.tags != null) next.tags = sanitizeTags(patch.tags)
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
    if (patch.gitContext !== undefined) next.gitContext = sanitizeGitContext(patch.gitContext)
    if (patch.debugRecipe !== undefined) next.debugRecipe = sanitizeDebugRecipe(patch.debugRecipe)
    if (patch.status != null && patch.status !== current.status) {
      if (!STATUSES.has(patch.status)) throw new ApiError(400, 'status không hợp lệ')
      if (patch.status === 'done' || patch.status === 'skipped') next = pauseOne(next, now.getTime())
      next.status = patch.status
      next.completedAt = patch.status === 'done' ? (current.completedAt ?? now.toISOString()) : null
      if (patch.status !== 'done' && patch.archived == null) next.archived = false
    }

    if (patch.maskSecrets) {
      next = applySecretMask(next)
    } else {
      next.secretWarnings = scanNoteSecrets(next)
    }

    next = await writeNoteMarkdown(next, prevMdPath)
    notes[index] = next
    await writeAll(notes)
    updateSearchIndexOne(next)
    return toView(next, now)
  })
}

export async function promoteNote(
  id: string,
  options: {
    scope: NoteScope
    linkedIssueKey?: string | null
    category?: NoteCategory
    pinned?: boolean
    archived?: boolean
  },
  now = new Date(),
): Promise<NoteView> {
  if (!SCOPES.has(options.scope)) throw new ApiError(400, 'scope không hợp lệ')
  const patch: NotePatch = {
    scope: options.scope,
    ...(options.linkedIssueKey !== undefined ? { linkedIssueKey: options.linkedIssueKey } : {}),
    ...(options.category ? { category: options.category } : options.scope === 'playbook' ? { category: 'tech' } : {}),
    ...(options.pinned !== undefined ? { pinned: options.pinned } : {}),
    ...(options.archived !== undefined ? { archived: options.archived } : { archived: false }),
  }
  if (options.scope === 'playbook') {
    patch.status = 'todo'
  }
  return updateNote(id, patch, now)
}

export async function createDebugRecipeNote(input: DebugRecipeInput, now = new Date()): Promise<NoteView> {
  const method = input.method.trim().toUpperCase()
  const rawUrl = input.url.trim()
  if (!method || !rawUrl) throw new ApiError(400, 'Thiếu method hoặc URL endpoint')

  const runtimeSecrets = collectRuntimeSecretsList()
  const redact = (txt: string) => redactText(txt, { runtimeSecrets, includeEmailsAndPaths: false })
  const linkedIssueKey = parseKey(input.taskKey)
  const safeUrl = redact(rawUrl)

  const headerLines = (input.headers ?? [])
    .filter((h) => h.enabled !== false && h.key.trim())
    .map((h) => {
      const k = h.key.trim()
      const sensitiveHeader = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token)$/i.test(k)
      const val = sensitiveHeader ? (h.value.includes('{{') ? h.value.trim() : '[REDACTED]') : redact(h.value)
      return `- \`${k}: ${val}\``
    })

  const queryLines = (input.queryParams ?? [])
    .filter((q) => q.enabled !== false && q.key.trim())
    .map((q) => `- \`${q.key.trim()} = ${redact(q.value)}\``)

  const reqSummary = redact((input.body ?? '').trim()).slice(0, 8000)
  const resSnippet = redact((input.responseBody ?? '').trim()).slice(0, 12_000)
  const cleanCurl = input.curl ? redact(input.curl.trim()).slice(0, 4000) : undefined

  const title = (input.title?.trim() || `${method} ${safeUrl}`).slice(0, 300)
  const bodyParts: string[] = [
    `**Endpoint:** \`${method} ${safeUrl}\`${input.status != null ? ` · HTTP ${input.status}` : ''}${input.durationMs != null ? ` (${input.durationMs}ms)` : ''}`,
  ]
  if (input.environmentName?.trim()) bodyParts.push(`**Môi trường:** ${input.environmentName.trim()}`)
  if (headerLines.length > 0) bodyParts.push('', '### Headers', ...headerLines)
  if (queryLines.length > 0) bodyParts.push('', '### Query Params', ...queryLines)
  if (reqSummary) bodyParts.push('', '### Request Body', '```json', reqSummary, '```')
  if (resSnippet) bodyParts.push('', '### Response Body', '```json', resSnippet, '```')

  const scope: NoteScope = input.scope && SCOPES.has(input.scope) ? input.scope : linkedIssueKey ? 'task' : 'playbook'

  return createNote(
    {
      title,
      body: bodyParts.join('\n'),
      category: 'tech',
      scope,
      kind: 'debug_recipe',
      linkedIssueKey,
      tags: ['api', ...(input.tags ?? [])],
      maskSecrets: true,
      debugRecipe: {
        method,
        url: safeUrl,
        environmentName: input.environmentName?.trim() || null,
        status: input.status ?? null,
        durationMs: input.durationMs ?? null,
        requestSummary: reqSummary || undefined,
        responseSnippet: resSnippet || undefined,
        curl: cleanCurl,
      },
    },
    now,
  )
}

export async function deleteNote(id: string): Promise<void> {
  let removedRelPath: string | null = null
  await withFileLock(LOCK, async () => {
    const notes = await readAll()
    const target = notes.find((note) => note.id === id)
    if (!target) throw new ApiError(404, 'Không thấy ghi chú')
    removedRelPath = target.mdRelativePath
    const next = notes.filter((note) => note.id !== id)
    await writeAll(next)
    removeSearchIndexOne(id)
  })
  await deleteNoteMarkdown(removedRelPath)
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
      next[index] = { ...current, trackedSeconds: 0, runningSince: null, updatedAt: now.toISOString() }
    } else if (action === 'pause') {
      next[index] = { ...pauseOne(current, nowMs), updatedAt: now.toISOString() }
    } else {
      for (let cursor = 0; cursor < next.length; cursor += 1) {
        if (cursor === index) continue
        const other = next[cursor]
        if (other) next[cursor] = pauseOne(other, nowMs)
      }
      const paused = next[index] ?? current
      if (paused.runningSince == null) {
        next[index] = { ...paused, runningSince: nowMs, updatedAt: now.toISOString() }
      }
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
    const next = { ...current, reminderFired: true, updatedAt: now.toISOString() }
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
    const next: DevNote = { ...current, remindAt: nextRemindAt, reminderFired: false, updatedAt: now.toISOString() }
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
    const next: DevNote[] = []
    for (const note of notes) {
      if (note.status === 'done' && !note.archived && note.scope !== 'playbook') {
        clearedCount += 1
        const updated = await writeNoteMarkdown({ ...note, archived: true, updatedAt: now.toISOString() })
        next.push(updated)
      } else {
        next.push(note)
      }
    }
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
    const prevMdPath = current.mdRelativePath
    let next: DevNote = {
      ...current,
      linkedIssueKey: overrideKey ?? current.linkedIssueKey ?? targetKey,
      queuedForWorklog: true,
      updatedAt: now.toISOString(),
    }
    next = await writeNoteMarkdown(next, prevMdPath)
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
  const linkedIssueKey = parsed.linkedIssueKey ?? parseKey(input.linkedIssueKey)
  return createNote(
    {
      title: cleanTitle,
      body: (input.body ?? parsed.body ?? '').trim(),
      category: 'todo',
      scope: linkedIssueKey ? 'task' : 'daybook',
      kind: 'breadcrumb',
      pinned: true,
      linkedIssueKey,
      tags: parsed.tags,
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

export type DeferRemindersResult = {
  ok: true
  deferredCount: number
  nextWorkDay: string
  nextRemindAt: string
  noteIds: string[]
}

function buildMorningNineIso(ymd: string): string {
  const [year, month, day] = ymd.split('-').map(Number)
  const morning = new Date(year!, (month ?? 1) - 1, day ?? 1, 9, 0, 0, 0)
  return formatJiraDcTimestamp(morning)
}

export function isNoteReminderPendingToday(note: Pick<DevNote, 'archived' | 'status' | 'remindAt'>, today: string): boolean {
  if (note.archived) return false
  if (note.status === 'done' || note.status === 'skipped') return false
  if (!note.remindAt) return false
  const remindDate = localDateOfIso(note.remindAt)
  return Boolean(remindDate && remindDate <= today)
}

export async function deferPendingRemindersToNextMorning(
  configOverride?: { workDays: number[]; skipDates: string[] },
  now = new Date(),
): Promise<DeferRemindersResult> {
  const cfg = configOverride ?? (await readDailyConfig())
  const today = localDateString(now)
  const nextWorkDay = nextWorkDayIso(today, cfg.workDays, cfg.skipDates)
  const nextRemindAt = buildMorningNineIso(nextWorkDay)

  return withFileLock(LOCK, async () => {
    const notes = await readAll()
    const noteIds: string[] = []
    const nextList: DevNote[] = []
    const nowIso = now.toISOString()

    for (const note of notes) {
      if (isNoteReminderPendingToday(note, today)) {
        noteIds.push(note.id)
        const updated: DevNote = {
          ...note,
          remindAt: nextRemindAt,
          reminderFired: false,
          targetDate: note.targetDate <= today ? nextWorkDay : note.targetDate,
          updatedAt: nowIso,
        }
        nextList.push(await writeNoteMarkdown(updated, note.mdRelativePath))
      } else {
        nextList.push(note)
      }
    }

    if (noteIds.length > 0) {
      await writeAll(nextList)
    }

    return {
      ok: true,
      deferredCount: noteIds.length,
      nextWorkDay,
      nextRemindAt,
      noteIds,
    }
  })
}

export const buildStandup = buildStandupSummary
