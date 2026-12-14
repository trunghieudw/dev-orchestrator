import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { reloadConfig, resetConfigCacheForTests } from '../config'
import { localDateString } from '../utils/jira-time'
import {
  ackReminder,
  applyNoteTimer,
  buildStandupSummary,
  clearDoneNotes,
  createCheckpointNote,
  createDebugRecipeNote,
  createNote,
  deleteNote,
  listAdhocPlanNotes,
  listNotes,
  peekDueReminders,
  promoteNote,
  queueNoteForWorklog,
  reorderNotes,
  setNotesFileForTests,
  snoozeReminder,
  updateNote,
} from './notes.service'

describe('notes service', { concurrency: false }, () => {
  let dir = ''
  let prevHome: string | undefined

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-notes-'))
    prevHome = process.env.DEV_ORCHESTRATOR_HOME
    process.env.DEV_ORCHESTRATOR_HOME = dir
    reloadConfig({ homeDir: dir, migrateLegacy: false })
    setNotesFileForTests(path.join(dir, 'data', 'dev-notes.json'))
  })

  afterEach(async () => {
    setNotesFileForTests(null)
    if (prevHome === undefined) delete process.env.DEV_ORCHESTRATOR_HOME
    else process.env.DEV_ORCHESTRATOR_HOME = prevHome
    resetConfigCacheForTests()
    if (dir) await fs.rm(dir, { recursive: true, force: true })
  })

  it('creates, updates, lists, and deletes a note', async () => {
    const now = new Date(2026, 11, 2, 10, 0, 0, 0)
    const created = await createNote({ title: 'Việc A', body: 'nội dung', category: 'waiting' }, now)
    assert.equal(created.title, 'Việc A')
    assert.equal(created.category, 'waiting')
    assert.equal(created.status, 'todo')
    assert.equal(created.targetDate, '2026-12-02')
    assert.equal(created.reminderFired, false)

    const listed = await listNotes({}, now)
    assert.equal(listed.notes.length, 1)

    const updated = await updateNote(created.id, { title: 'Việc B', status: 'in_progress' }, now)
    assert.equal(updated.title, 'Việc B')
    assert.equal(updated.status, 'in_progress')

    await deleteNote(created.id)
    const after = await listNotes({ includeClosed: true }, now)
    assert.equal(after.notes.length, 0)
  })

  it('migrates snippet notes and does not crash on old or broken files', async () => {
    const file = path.join(dir, 'data', 'dev-notes.json')
    await fs.writeFile(
      file,
      JSON.stringify([
        {
          id: 'old1',
          title: 'Snippet cũ',
          category: 'snippet',
          status: 'todo',
          pinned: false,
          createdAt: '2026-11-20T02:00:00.000Z',
        },
      ]),
      'utf8',
    )
    const migrated = await listNotes({}, new Date(2026, 11, 2, 9, 0, 0, 0))
    assert.equal(migrated.notes.length, 1)
    assert.equal(migrated.notes[0]?.category, 'tech')
    assert.equal(migrated.notes[0]?.status, 'todo')
    assert.equal(migrated.notes[0]?.reminderFired, false)
    assert.equal(migrated.notes[0]?.targetDate, localDateString(new Date('2026-11-20T02:00:00.000Z')))

    await fs.writeFile(file, '{not json', 'utf8')
    const empty = await listNotes()
    assert.deepEqual(empty.notes, [])
    const entries = await fs.readdir(path.dirname(file))
    assert.equal(
      entries.some((name) => name.startsWith('dev-notes.json.corrupt.') && name.endsWith('.bak')),
      true,
    )
  })

  it('recomputes overdueDays when the calendar day changes', async () => {
    const createdAt = new Date(2026, 11, 1, 10, 0, 0, 0)
    const note = await createNote({ title: 'Trễ', targetDate: '2026-12-01' }, createdAt)
    const sameDay = await listNotes({}, createdAt)
    assert.equal(sameDay.notes.find((item) => item.id === note.id)?.overdueDays, 0)
    const later = await listNotes({}, new Date(2026, 11, 3, 10, 0, 0, 0))
    assert.equal(later.notes.find((item) => item.id === note.id)?.overdueDays, 2)
    const done = await updateNote(note.id, { status: 'done' }, new Date(2026, 11, 3, 11, 0, 0, 0))
    assert.equal(done.overdueDays, 0)
  })

  it('pauses other note timers and adds elapsed seconds on pause', async () => {
    const origin = new Date(2026, 11, 2, 8, 0, 0, 0)
    const first = await createNote({ title: 'Một' }, origin)
    const second = await createNote({ title: 'Hai' }, origin)
    await applyNoteTimer(first.id, 'start', origin)
    const handoff = new Date(origin.getTime() + 4000)
    const startedSecond = await applyNoteTimer(second.id, 'start', handoff)
    assert.equal(startedSecond.running, true)
    const pausedFirst = (await listNotes({}, handoff)).notes.find((item) => item.id === first.id)
    assert.equal(pausedFirst?.running, false)
    assert.equal(pausedFirst?.trackedSeconds, 4)

    const paused = await applyNoteTimer(second.id, 'pause', new Date(handoff.getTime() + 5000))
    assert.equal(paused.running, false)
    assert.equal(paused.runningSince, null)
    assert.equal(paused.trackedSeconds, 5)
  })

  it('builds a standup summary from notes completed that day', async () => {
    const now = new Date(2026, 11, 2, 17, 0, 0, 0)
    const note = await createNote({ title: 'Đã xong việc', linkedIssueKey: 'ERP-8194' }, now)
    await updateNote(note.id, { status: 'done' }, now)
    const summary = await buildStandupSummary(localDateString(now))
    assert.match(summary.summary, /^- Đã xong việc \(ERP-8194\)$/m)
    assert.equal(summary.notes[0]?.title, 'Đã xong việc')
  })

  it('snoozes a fired reminder and clears done notes without losing standup history', async () => {
    const now = new Date(2026, 11, 2, 14, 30, 0, 0)
    const due = await createNote({ rawInput: 'Gọi QA @14:00' }, now)
    await ackReminder(due.id, now)
    assert.equal((await peekDueReminders(now)).length, 0)

    const snoozed = await snoozeReminder(due.id, 15, now)
    assert.equal(snoozed.reminderFired, false)
    assert.equal((await peekDueReminders(new Date(now.getTime() + 10 * 60_000))).length, 0)
    assert.equal((await peekDueReminders(new Date(now.getTime() + 16 * 60_000))).length, 1)

    await updateNote(due.id, { status: 'done' }, now)
    const cleared = await clearDoneNotes(now)
    assert.equal(cleared.clearedCount, 1)
    assert.equal((await listNotes({ includeClosed: true }, now)).notes.length, 0)
    const standup = await buildStandupSummary(localDateString(now))
    assert.equal(standup.notes.length, 1)
  })

  it('reorders notes cleanly, queues note for 9h logwork, and creates next-workday checkpoint', async () => {
    const friday = new Date(2026, 11, 4, 17, 30, 0, 0) // Friday Dec 4, 2026
    const a = await createNote({ title: 'A' }, friday)
    const b = await createNote({ title: 'B' }, friday)
    const c = await createNote({ title: 'C' }, friday)
    await reorderNotes([a.id, b.id, c.id], friday)
    const reordered = await listNotes({}, friday)
    assert.deepEqual(
      reordered.notes.map((n) => n.id),
      [a.id, b.id, c.id],
    )

    const queued = await queueNoteForWorklog(b.id, null, 'ACME-9000', friday)
    assert.equal(queued.issueKey, 'ACME-9000')
    assert.equal(queued.note.queuedForWorklog, true)
    assert.equal(queued.note.linkedIssueKey, 'ACME-9000')

    // Explicit issueKeyOverride must overwrite previous linkedIssueKey and persist to disk
    const overridden = await queueNoteForWorklog(b.id, 'ACME-1042', 'ACME-9000', friday)
    assert.equal(overridden.issueKey, 'ACME-1042')
    assert.equal(overridden.note.linkedIssueKey, 'ACME-1042')
    const reloadedAfterOverride = await listNotes({}, friday)
    assert.equal(reloadedAfterOverride.notes.find((n) => n.id === b.id)?.linkedIssueKey, 'ACME-1042')

    const adhoc = await listAdhocPlanNotes('2026-12-04', 'ACME-9000', friday)
    assert.equal(adhoc.find((item) => item.id === b.id)?.queuedForWorklog, true)

    // Friday checkpoint skips weekend Sat Dec 5 & Sun Dec 6, and skips holiday Mon Dec 7 -> Tue Dec 8
    const checkpoint = await createCheckpointNote(
      { title: 'Tiếp tục debug API inventory #ACME-1048' },
      { workDays: [1, 2, 3, 4, 5], skipDates: ['2026-12-07'] },
      friday,
    )
    assert.equal(checkpoint.pinned, true)
    assert.equal(checkpoint.linkedIssueKey, 'ACME-1048')
    assert.equal(checkpoint.targetDate, '2026-12-08')
  })

  it('exports parallel Markdown with YAML frontmatter, moves on promote, deletes .md, and searches diacritic-insensitive', async () => {
    const now = new Date(2026, 11, 14, 10, 0, 0, 0)
    const created = await createNote(
      {
        rawInput: 'Tối ưu truy vấn bảng tồn kho #ACME-1048 #sql #cache',
        body: 'SELECT * FROM stock_ledger WHERE warehouse_id = 1;',
      },
      now,
    )
    assert.equal(created.scope, 'task')
    assert.ok(created.mdRelativePath?.startsWith('tasks/ACME-1048/'))
    const mdFirst = path.join(dir, 'data', 'notes', created.mdRelativePath!)
    const mdRaw = await fs.readFile(mdFirst, 'utf8')
    assert.match(mdRaw, /^---/)
    assert.match(mdRaw, /scope: task/)
    assert.match(mdRaw, /linkedIssueKey: "ACME-1048"/)
    assert.match(mdRaw, /tags: \["sql", "cache"\]/)
    assert.match(mdRaw, /SELECT \* FROM stock_ledger/)

    // Accent-insensitive full-text search + tag filter
    const ftsHit = await listNotes({ q: 'toi uu ton kho', tag: 'sql' }, now)
    assert.equal(ftsHit.notes.length, 1)
    assert.equal(ftsHit.notes[0]?.id, created.id)

    // Promote from task -> playbook moves Markdown from tasks/ to playbook/ and keeps open across clearDone
    const promoted = await promoteNote(created.id, { scope: 'playbook', pinned: true }, now)
    assert.equal(promoted.scope, 'playbook')
    assert.ok(promoted.mdRelativePath?.startsWith('playbook/'))
    const mdSecond = path.join(dir, 'data', 'notes', promoted.mdRelativePath!)
    assert.equal(await fs.stat(mdSecond).then(() => true), true)
    assert.equal(await fs.stat(mdFirst).then(() => true).catch(() => false), false)

    await deleteNote(created.id)
    assert.equal(await fs.stat(mdSecond).then(() => true).catch(() => false), false)
  })

  it('supports 2-level Secret Guard (warns on raw save, masks on patch/maskSecrets & Debug Recipe)', async () => {
    const now = new Date(2026, 11, 14, 11, 0, 0, 0)
    const rawNote = await createNote(
      {
        title: 'Debug Bearer failure',
        body: 'Authorization: Bearer raw-local-debug-token-9988',
        scope: 'daybook',
      },
      now,
    )
    assert.ok(rawNote.secretWarnings.length > 0)
    assert.equal(rawNote.sensitiveRedacted, false)
    assert.equal(rawNote.body.includes('raw-local-debug-token-9988'), true)

    const masked = await updateNote(rawNote.id, { maskSecrets: true }, now)
    assert.equal(masked.sensitiveRedacted, true)
    assert.equal(masked.secretWarnings.length, 0)
    assert.equal(masked.body.includes('raw-local-debug-token-9988'), false)

    const recipe = await createDebugRecipeNote(
      {
        taskKey: 'ACME-1042',
        method: 'POST',
        url: 'https://localhost:44300/api/receipts',
        status: 200,
        durationMs: 42,
        headers: [
          { key: 'Authorization', value: 'Bearer secret-jwt-in-header-1234', enabled: true },
          { key: 'Accept', value: 'application/json', enabled: true },
        ],
        responseBody: '{"access_token":"resp-secret-abc123"}',
      },
      now,
    )
    assert.equal(recipe.kind, 'debug_recipe')
    assert.equal(recipe.sensitiveRedacted, true)
    assert.equal(recipe.body.includes('secret-jwt-in-header-1234'), false)
    assert.equal(recipe.body.includes('resp-secret-abc123'), false)
  })
})
