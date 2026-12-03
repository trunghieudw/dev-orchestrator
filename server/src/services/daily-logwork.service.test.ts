import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { reloadConfig, resetConfigCacheForTests } from '../config'
import { formatJiraDcTimestamp } from '../utils/jira-time'
import { buildDailyPlan, executeBatchLogwork } from './daily-logwork.service'
import { applyNoteTimer, createNote, listNotes, setNotesFileForTests, updateNote } from './notes.service'

const emptyWorklogs = {
  getMyWorklogsByDate: async (date: string) => ({ date, worklogs: [], alreadyLoggedSeconds: 0 }),
  getMyInProgressIssues: async () => [],
  listTimers: async () => [],
  getDailyCommitsByTask: async () => ({ author: '', tasks: [], errors: [] }),
  getIssueBriefs: async () => [],
}

describe('daily plan adhoc notes', { concurrency: false }, () => {
  let dir = ''
  let prevHome: string | undefined

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-adhoc-'))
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

  it('returns adhocNotes for an unlogged completed note and a timed note', async () => {
    const now = new Date(2026, 11, 2, 18, 0, 0, 0)
    const done = await createNote({ title: 'Việc lẻ', linkedIssueKey: 'ERP-8194' }, now)
    await updateNote(done.id, { status: 'done' }, now)
    const timed = await createNote({ title: 'Đang đếm', linkedIssueKey: 'ERP-1' }, now)
    const started = new Date(now.getTime() - 10 * 60 * 1000)
    await applyNoteTimer(timed.id, 'start', started)
    await applyNoteTimer(timed.id, 'pause', now)

    const plan = await buildDailyPlan('2026-12-02', now, emptyWorklogs)
    const completed = plan.adhocNotes.find((item) => item.id === done.id)
    const running = plan.adhocNotes.find((item) => item.id === timed.id)
    assert.ok(completed)
    assert.equal(completed?.suggestedIssueKey, 'ERP-8194')
    assert.equal(completed?.suggestedComment, 'Việc lẻ')
    assert.equal(completed?.suggestedSeconds, 900)
    assert.ok(running)
    assert.equal(running?.suggestedSeconds, 900)
    assert.equal(running?.title, 'Đang đếm')
  })

  it('marks loggedToWorklog only when the mocked worklog write succeeds', async () => {
    const now = new Date(2026, 11, 2, 18, 0, 0, 0)
    const okNote = await createNote({ title: 'Ghi được', linkedIssueKey: 'ERP-8194' }, now)
    const failNote = await createNote({ title: 'Ghi lỗi', linkedIssueKey: 'ERP-2' }, now)
    await updateNote(okNote.id, { status: 'done' }, now)
    await updateNote(failNote.id, { status: 'done' }, now)
    const started = formatJiraDcTimestamp(new Date(2026, 11, 2, 8, 0, 0, 0))
    let calls = 0

    await executeBatchLogwork(
      '2026-12-02',
      [
        {
          issueKey: 'ERP-8194',
          timeSpentSeconds: 900,
          started,
          comment: 'Ghi được',
          sourceNoteId: okNote.id,
        },
        {
          issueKey: 'ERP-2',
          timeSpentSeconds: 900,
          started,
          comment: 'Ghi lỗi',
          sourceNoteId: failNote.id,
        },
      ],
      { allowOverTarget: true },
      {
        getMyWorklogsByDate: async (date) => ({ date, worklogs: [], alreadyLoggedSeconds: 0 }),
        addWorklog: async (issueKey) => {
          calls += 1
          if (issueKey === 'ERP-2') throw new Error('mock từ chối')
          return {
            id: 'wl-test',
            author: { name: null, key: null, displayName: null, emailAddress: null, accountId: null },
            started,
            created: null,
            updated: null,
            timeSpent: '15m',
            timeSpentSeconds: 900,
            comment: 'Ghi được',
          }
        },
        recordHistory: async () => {},
      },
    )

    assert.equal(calls, 2)
    const notes = await listNotes({ includeClosed: true }, now)
    assert.equal(notes.notes.find((item) => item.id === okNote.id)?.loggedToWorklog, true)
    assert.equal(notes.notes.find((item) => item.id === failNote.id)?.loggedToWorklog, false)
  })

  it('runs prepareAutoEstimate with combined seconds and applyPostWorklogHandoff once per issue', async () => {
    const estCalls: Array<{ key: string; seconds: number }> = []
    const handoffCalls: string[] = []

    const run = await executeBatchLogwork(
      '2026-04-20',
      [
        {
          issueKey: 'ERP-9103',
          timeSpentSeconds: 3600,
          started: '2026-04-20T08:00:00.000+0700',
          comment: 'Part 1',
          adjustEstimate: 'auto',
          autoEstimateIfMissing: true,
          autoHandoff: true,
        },
        {
          issueKey: 'ERP-9103',
          timeSpentSeconds: 1800,
          started: '2026-04-20T13:00:00.000+0700',
          comment: 'Part 2',
          adjustEstimate: 'auto',
          autoEstimateIfMissing: true,
          autoHandoff: true,
        },
      ],
      { allowOverTarget: true },
      {
        getMyWorklogsByDate: async (date) => ({ date, worklogs: [], alreadyLoggedSeconds: 0 }),
        addWorklog: async () => ({
          id: 'wl-1',
          author: { name: 'hieu', key: null, displayName: null, emailAddress: null, accountId: null },
          started: null,
          created: null,
          updated: null,
          timeSpent: '1h',
          timeSpentSeconds: 3600,
          comment: '',
        }),
        prepareAutoEstimate: async (key, seconds) => {
          estCalls.push({ key, seconds })
          return { applied: true, estimate: '90m' }
        },
        applyPostWorklogHandoff: async (key) => {
          handoffCalls.push(key)
          return { transition: { ok: true, targetName: 'Chờ kiểm' }, assigned: { ok: true, assignee: 'qa' }, rule: null, warnings: [] }
        },
        recordHistory: async () => {},
      },
    )

    assert.equal(run.status, 'submitted')
    assert.deepEqual(estCalls, [{ key: 'ERP-9103', seconds: 5400 }])
    assert.deepEqual(handoffCalls, ['ERP-9103'])
  })
})
