import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { localDateString } from '../utils/jira-time'
import {
  ackReminder,
  applyNoteTimer,
  buildStandupSummary,
  clearDoneNotes,
  createCheckpointNote,
  createNote,
  deleteNote,
  listAdhocPlanNotes,
  listNotes,
  peekDueReminders,
  queueNoteForWorklog,
  reorderNotes,
  setNotesFileForTests,
  snoozeReminder,
  updateNote,
} from './notes.service'

describe('notes service', { concurrency: false }, () => {
  let dir = ''

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-notes-'))
    setNotesFileForTests(path.join(dir, 'dev-notes.json'))
  })

  afterEach(async () => {
    setNotesFileForTests(null)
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
    const file = path.join(dir, 'dev-notes.json')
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

    const queued = await queueNoteForWorklog(b.id, null, 'ERP-9000', friday)
    assert.equal(queued.issueKey, 'ERP-9000')
    assert.equal(queued.note.queuedForWorklog, true)
    const adhoc = await listAdhocPlanNotes('2026-12-04', 'ERP-9000', friday)
    assert.equal(adhoc.find((item) => item.id === b.id)?.queuedForWorklog, true)

    // Friday checkpoint skips weekend Sat Dec 5 & Sun Dec 6, and skips holiday Mon Dec 7 -> Tue Dec 8
    const checkpoint = await createCheckpointNote(
      { title: 'Tiếp tục debug API kho #ERP-8065' },
      { workDays: [1, 2, 3, 4, 5], skipDates: ['2026-12-07'] },
      friday,
    )
    assert.equal(checkpoint.pinned, true)
    assert.equal(checkpoint.linkedIssueKey, 'ERP-8065')
    assert.equal(checkpoint.targetDate, '2026-12-08')
  })
})
