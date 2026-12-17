import express, { Router } from 'express'
import { z } from 'zod'
import { ApiError } from '../utils/http'
import { localDateString } from '../utils/jira-time'
import { invalidateActivityCache } from '../services/activity.service'
import {
  ackReminder,
  applyNoteTimer,
  assertNoteDate,
  buildStandupSummary,
  clearDoneNotes,
  createCheckpointNote,
  createDebugRecipeNote,
  createNote,
  deferPendingRemindersToNextMorning,
  deleteNote,
  getNoteById,
  listNotes,
  peekDueReminders,
  promoteNote,
  queueNoteForWorklog,
  readNoteAttachment,
  reorderNotes,
  saveNoteAttachment,
  snoozeReminder,
  updateNote,
  type NoteCategory,
  type NoteKind,
  type NoteQuery,
  type NoteScope,
  type NoteStatus,
} from '../services/notes.service'

export const notesRouter = Router()

const categorySchema = z.enum(['urgent', 'todo', 'waiting', 'tech'])
const statusSchema = z.enum(['todo', 'in_progress', 'done', 'skipped'])
const scopeSchema = z.enum(['daybook', 'task', 'playbook'])
const kindSchema = z.enum(['note', 'breadcrumb', 'debug_recipe', 'leader_private'])

const checklistItemSchema = z.object({
  id: z.string().trim().min(1).max(40).optional(),
  text: z.string().trim().min(1).max(500),
  done: z.boolean().optional(),
})

const gitContextSchema = z.object({
  branch: z.string().trim().min(1).max(200),
  repoName: z.string().trim().max(120).nullable().optional(),
  dirtyFiles: z.array(z.string().trim().max(300)).max(30).optional(),
  commitSha: z.string().trim().max(64).nullable().optional(),
})

const debugRecipeSchema = z.object({
  method: z.string().trim().min(1).max(16),
  url: z.string().trim().min(1).max(2000),
  environmentName: z.string().trim().max(80).nullable().optional(),
  status: z.number().int().nullable().optional(),
  durationMs: z.number().int().nonnegative().nullable().optional(),
  requestSummary: z.string().max(8000).optional(),
  responseSnippet: z.string().max(12_000).optional(),
  curl: z.string().max(4000).optional(),
})

const createSchema = z.object({
  rawInput: z.string().max(100_000).optional(),
  raw: z.string().max(100_000).optional(),
  title: z.string().max(500).optional(),
  body: z.string().max(100_000).optional(),
  category: categorySchema.optional(),
  status: statusSchema.optional(),
  scope: scopeSchema.optional(),
  kind: kindSchema.optional(),
  linkedIssueKey: z.string().nullable().optional(),
  targetMemberUsername: z.string().trim().max(80).nullable().optional(),
  tags: z.array(z.string().trim().max(40)).max(15).optional(),
  pinned: z.boolean().optional(),
  remindAt: z.string().nullable().optional(),
  targetDate: z.string().nullable().optional(),
  checklist: z.array(checklistItemSchema).max(30).optional(),
  gitContext: gitContextSchema.nullable().optional(),
  debugRecipe: debugRecipeSchema.nullable().optional(),
  maskSecrets: z.boolean().optional(),
})

const patchSchema = z.object({
  title: z.string().trim().min(1).max(300).optional(),
  body: z.string().max(100_000).optional(),
  category: categorySchema.optional(),
  status: statusSchema.optional(),
  scope: scopeSchema.optional(),
  kind: kindSchema.optional(),
  pinned: z.boolean().optional(),
  tags: z.array(z.string().trim().max(40)).max(15).optional(),
  checklist: z.array(checklistItemSchema).max(30).optional(),
  linkedIssueKey: z.string().nullable().optional(),
  targetMemberUsername: z.string().trim().max(80).nullable().optional(),
  remindAt: z.string().nullable().optional(),
  targetDate: z.string().nullable().optional(),
  loggedToWorklog: z.boolean().optional(),
  queuedForWorklog: z.boolean().optional(),
  archived: z.boolean().optional(),
  gitContext: gitContextSchema.nullable().optional(),
  debugRecipe: debugRecipeSchema.nullable().optional(),
  maskSecrets: z.boolean().optional(),
})

const promoteSchema = z.object({
  id: z.string().trim().min(1).max(80),
  scope: scopeSchema,
  linkedIssueKey: z.string().nullable().optional(),
  category: categorySchema.optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
})

const fromApiTestSchema = z.object({
  taskKey: z.string().trim().max(40).nullable().optional(),
  scope: scopeSchema.optional(),
  title: z.string().trim().max(300).optional(),
  method: z.string().trim().min(1).max(16),
  url: z.string().trim().min(1).max(2000),
  environmentName: z.string().trim().max(80).nullable().optional(),
  status: z.number().int().nullable().optional(),
  durationMs: z.number().int().nonnegative().nullable().optional(),
  headers: z
    .array(
      z.object({
        key: z.string().max(200),
        value: z.string().max(4000),
        enabled: z.boolean().optional(),
      }),
    )
    .max(50)
    .optional(),
  queryParams: z
    .array(
      z.object({
        key: z.string().max(200),
        value: z.string().max(4000),
        enabled: z.boolean().optional(),
      }),
    )
    .max(50)
    .optional(),
  body: z.string().max(50_000).optional(),
  responseBody: z.string().max(50_000).optional(),
  curl: z.string().max(8000).optional(),
  tags: z.array(z.string().trim().max(40)).max(15).optional(),
})

const snoozeSchema = z.object({
  minutes: z.number().int().min(1).max(1440),
})

const reorderSchema = z.object({
  orderedIds: z.array(z.string().min(1)).max(500),
})

const queueWorklogSchema = z.object({
  issueKey: z.string().nullable().optional(),
})

const checkpointSchema = z.object({
  title: z.string().trim().min(1).max(500),
  body: z.string().max(100_000).optional(),
  linkedIssueKey: z.string().nullable().optional(),
})

const uploadAttachmentSchema = z.object({
  noteId: z.string().trim().max(80).nullable().optional(),
  mimeType: z.string().trim().max(80).optional(),
  dataBase64: z.string().min(1).max(10_000_000),
  alt: z.string().trim().max(200).optional(),
})

const CATEGORIES = new Set<NoteCategory>(['urgent', 'todo', 'waiting', 'tech'])
const STATUSES = new Set<NoteStatus>(['todo', 'in_progress', 'done', 'skipped'])
const SCOPES = new Set<NoteScope>(['daybook', 'task', 'playbook'])
const KINDS = new Set<NoteKind>(['note', 'breadcrumb', 'debug_recipe', 'leader_private'])

function queryValue(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function parseListQuery(query: Record<string, unknown>): NoteQuery {
  const parsed: NoteQuery = {}
  const category = queryValue(query.category)
  if (category) {
    if (!CATEGORIES.has(category as NoteCategory)) throw new ApiError(400, 'category không hợp lệ')
    parsed.category = category as NoteCategory
  }
  const status = queryValue(query.status)
  if (status) {
    if (!STATUSES.has(status as NoteStatus)) throw new ApiError(400, 'status không hợp lệ')
    parsed.status = status as NoteStatus
  }
  const scope = queryValue(query.scope)
  if (scope) {
    if (!SCOPES.has(scope as NoteScope)) throw new ApiError(400, 'scope không hợp lệ')
    parsed.scope = scope as NoteScope
  }
  const kind = queryValue(query.kind)
  if (kind) {
    if (!KINDS.has(kind as NoteKind)) throw new ApiError(400, 'kind không hợp lệ')
    parsed.kind = kind as NoteKind
  }
  const pinned = queryValue(query.pinned)
  if (pinned) {
    if (pinned !== 'true' && pinned !== 'false' && pinned !== '1' && pinned !== '0') throw new ApiError(400, 'pinned không hợp lệ')
    parsed.pinned = pinned === 'true' || pinned === '1'
  }
  const linkedIssueKey = queryValue(query.linkedIssueKey).trim()
  if (linkedIssueKey) parsed.linkedIssueKey = linkedIssueKey
  const tag = queryValue(query.tag).trim()
  if (tag) parsed.tag = tag
  const member = queryValue(query.member).trim()
  if (member) parsed.member = member
  const q = queryValue(query.q).trim()
  if (q) parsed.q = q
  const includeClosed = queryValue(query.includeClosed)
  if (includeClosed === 'true' || includeClosed === '1') parsed.includeClosed = true
  if (includeClosed === 'false' || includeClosed === '0') parsed.includeClosed = false
  const includeArchived = queryValue(query.includeArchived)
  if (includeArchived === 'true' || includeArchived === '1') parsed.includeArchived = true
  if (includeArchived === 'false' || includeArchived === '0') parsed.includeArchived = false
  const archived = queryValue(query.archived)
  if (archived === 'true' || archived === '1') parsed.archived = true
  if (archived === 'false' || archived === '0') parsed.archived = false
  const date = queryValue(query.date).trim()
  if (date) assertNoteDate(date)
  return parsed
}

notesRouter.get('/due-reminders', async (_req, res, next) => {
  try {
    res.json({ notes: await peekDueReminders() })
  } catch (error) {
    next(error)
  }
})

notesRouter.get('/standup-summary', async (req, res, next) => {
  try {
    const date = queryValue(req.query.date).trim() || localDateString(new Date())
    res.json(await buildStandupSummary(date))
  } catch (error) {
    next(error)
  }
})

notesRouter.get('/standup', async (req, res, next) => {
  try {
    const date = queryValue(req.query.date).trim() || localDateString(new Date())
    res.json(await buildStandupSummary(date))
  } catch (error) {
    next(error)
  }
})

notesRouter.get('/', async (req, res, next) => {
  try {
    res.json(await listNotes(parseListQuery(req.query as Record<string, unknown>)))
  } catch (error) {
    next(error)
  }
})

notesRouter.post('/reorder', async (req, res, next) => {
  try {
    const body = reorderSchema.parse(req.body ?? {})
    res.json(await reorderNotes(body.orderedIds))
  } catch (error) {
    next(error)
  }
})

notesRouter.post('/clear-done', async (_req, res, next) => {
  try {
    const result = await clearDoneNotes()
    invalidateActivityCache()
    res.json(result)
  } catch (error) {
    next(error)
  }
})

notesRouter.post('/defer-reminders', async (_req, res, next) => {
  try {
    const result = await deferPendingRemindersToNextMorning()
    invalidateActivityCache()
    res.json(result)
  } catch (error) {
    next(error)
  }
})

notesRouter.post('/attachments', express.json({ limit: '10mb' }), async (req, res, next) => {
  try {
    const body = uploadAttachmentSchema.parse(req.body ?? {})
    const saved = await saveNoteAttachment(body)
    res.json(saved)
  } catch (error) {
    next(error)
  }
})

notesRouter.get('/attachments/:filename', async (req, res, next) => {
  try {
    const file = await readNoteAttachment(req.params.filename)
    res.setHeader('Content-Type', file.mimeType)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cache-Control', 'private, max-age=86400')
    res.send(file.buffer)
  } catch (error) {
    next(error)
  }
})

notesRouter.post('/checkpoint', async (req, res, next) => {
  try {
    const body = checkpointSchema.parse(req.body ?? {})
    const note = await createCheckpointNote(body)
    invalidateActivityCache()
    res.json(note)
  } catch (error) {
    next(error)
  }
})

notesRouter.post('/promote', async (req, res, next) => {
  try {
    const body = promoteSchema.parse(req.body ?? {})
    const note = await promoteNote(body.id, body)
    invalidateActivityCache()
    res.json(note)
  } catch (error) {
    next(error)
  }
})

notesRouter.post('/from-api-test', async (req, res, next) => {
  try {
    const body = fromApiTestSchema.parse(req.body ?? {})
    const note = await createDebugRecipeNote(body)
    invalidateActivityCache()
    res.json(note)
  } catch (error) {
    next(error)
  }
})

notesRouter.post('/', async (req, res, next) => {
  try {
    const note = await createNote(createSchema.parse(req.body ?? {}))
    invalidateActivityCache()
    res.json(note)
  } catch (error) {
    next(error)
  }
})

notesRouter.get('/:id', async (req, res, next) => {
  try {
    res.json(await getNoteById(req.params.id))
  } catch (error) {
    next(error)
  }
})

notesRouter.post('/:id/ack-reminder', async (req, res, next) => {
  try {
    res.json(await ackReminder(req.params.id))
  } catch (error) {
    next(error)
  }
})

notesRouter.post('/:id/snooze', async (req, res, next) => {
  try {
    const body = snoozeSchema.parse(req.body ?? {})
    res.json(await snoozeReminder(req.params.id, body.minutes))
  } catch (error) {
    next(error)
  }
})

notesRouter.post('/:id/queue-worklog', async (req, res, next) => {
  try {
    const body = queueWorklogSchema.parse(req.body ?? {})
    const result = await queueNoteForWorklog(req.params.id, body.issueKey)
    invalidateActivityCache()
    res.json(result)
  } catch (error) {
    next(error)
  }
})

notesRouter.post('/:id/timer/:action', async (req, res, next) => {
  try {
    const action = z.enum(['start', 'pause', 'reset']).parse(req.params.action)
    const note = await applyNoteTimer(req.params.id, action)
    invalidateActivityCache()
    res.json(note)
  } catch (error) {
    next(error)
  }
})

notesRouter.patch('/:id', async (req, res, next) => {
  try {
    const note = await updateNote(req.params.id, patchSchema.parse(req.body ?? {}))
    invalidateActivityCache()
    res.json(note)
  } catch (error) {
    next(error)
  }
})

notesRouter.delete('/:id', async (req, res, next) => {
  try {
    await deleteNote(req.params.id)
    invalidateActivityCache()
    res.json({ ok: true })
  } catch (error) {
    next(error)
  }
})
