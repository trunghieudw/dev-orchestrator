import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { defaultDailyConfig } from './daily-config.service'
import type { RepoInspection } from './git.service'
import type { NoteView } from './notes.service'
import { completeShutdown, getShutdownStatus } from './shutdown.service'
import type { TimerView } from './timer.service'

function repo(overrides: Partial<RepoInspection> & { id: string; name: string }): RepoInspection {
  return {
    path: `/tmp/repos/${overrides.name}`,
    exists: true,
    branch: 'feature/ACME-1042-test',
    dirty: false,
    dirtyFiles: [],
    baseBranch: 'origin/staging',
    behindBaseCount: 0,
    aheadCount: 0,
    hasUpstream: true,
    message: null,
    ...overrides,
  }
}

function note(overrides: Partial<NoteView> & { id: string; title: string }): NoteView {
  return {
    body: '',
    category: 'todo',
    status: 'todo',
    scope: 'daybook',
    kind: 'note',
    pinned: false,
    linkedIssueKey: null,
    targetMemberUsername: null,
    tags: [],
    checklist: [],
    trackedSeconds: 0,
    runningSince: null,
    remindAt: null,
    reminderFired: false,
    targetDate: '2026-12-03',
    createdAt: '2026-12-02T10:00:00.000Z',
    updatedAt: '2026-12-02T10:00:00.000Z',
    completedAt: null,
    loggedToWorklog: false,
    queuedForWorklog: false,
    sortOrder: null,
    archived: false,
    gitContext: null,
    debugRecipe: null,
    secretWarnings: [],
    sensitiveRedacted: false,
    mdRelativePath: null,
    overdueDays: 0,
    displaySeconds: 0,
    running: false,
    ...overrides,
  }
}

describe('shutdown.service', () => {
  it('flags dirty repos, unpushed commits, missing 9h logwork, and running timers', async () => {
    const status = await getShutdownStatus({
      now: new Date('2026-12-02T17:45:00+07:00'),
      readDailyConfig: async () => defaultDailyConfig(),
      inspectRepos: async () => [
        repo({ id: 'be', name: 'backend-repo', dirty: true, dirtyFiles: [' M A.cs'], aheadCount: 2 }),
        repo({ id: 'admin', name: 'frontend-repo', dirty: false, aheadCount: 0 }),
      ],
      getMyWorklogsByDate: async () => ({
        date: '2026-12-02',
        worklogs: [],
        alreadyLoggedSeconds: 7 * 3600,
      }),
      listTimers: async (): Promise<TimerView[]> => [
        { key: 'ERP-8065', elapsedSeconds: 600, runningSince: Date.now() - 1000, updatedAt: '', running: true, displaySeconds: 601 },
      ],
      listNotes: async () => ({
        today: '2026-12-02',
        notes: [note({ id: 'n1', title: 'Debug SQL', running: true, targetDate: '2026-12-02' })],
      }),
    })

    assert.equal(status.date, '2026-12-02')
    assert.equal(status.nextWorkDay, '2026-12-03')
    assert.equal(status.dirtyRepoCount, 1)
    assert.equal(status.unpushedRepoCount, 1)
    assert.equal(status.logwork.complete, false)
    assert.equal(status.logwork.missingSeconds, 2 * 3600)
    assert.equal(status.runningTimers.length, 2)
    assert.equal(status.allClear, false)
  })

  it('reports allClear when repos are clean & pushed, 9h logged, no running timers, and next-day checkpoint exists', async () => {
    const status = await getShutdownStatus({
      now: new Date('2026-12-02T17:50:00+07:00'),
      readDailyConfig: async () => defaultDailyConfig(),
      inspectRepos: async () => [repo({ id: 'be', name: 'backend-repo' })],
      getMyWorklogsByDate: async () => ({
        date: '2026-12-02',
        worklogs: [],
        alreadyLoggedSeconds: 9 * 3600,
      }),
      listTimers: async () => [],
      listNotes: async () => ({
        today: '2026-12-02',
        notes: [note({ id: 'cp1', title: 'Mở MR ERP-8065', pinned: true, targetDate: '2026-12-03' })],
      }),
    })

    assert.equal(status.allClear, true)
    assert.equal(status.existingCheckpoint?.id, 'cp1')
  })

  it('pauses running timers and saves next-morning checkpoint note on completeShutdown', async () => {
    const pausedTasks: string[] = []
    const pausedNotes: string[] = []
    let createdTitle = ''

    const res = await completeShutdown(
      {
        nextMorningTitle: 'Review PR & chạy migration',
        linkedIssueKey: 'ERP-8065',
        stopRunningTimers: true,
      },
      {
        now: new Date('2026-12-02T17:55:00+07:00'),
        readDailyConfig: async () => defaultDailyConfig(),
        listTimers: async () => [
          { key: 'ERP-8065', elapsedSeconds: 100, runningSince: Date.now(), updatedAt: '', running: true, displaySeconds: 100 },
        ],
        applyTimerAction: async (key) => {
          pausedTasks.push(key)
          return { key, elapsedSeconds: 100, updatedAt: '', running: false, displaySeconds: 100 }
        },
        listNotes: async () => ({
          today: '2026-12-02',
          notes: [note({ id: 'n-run', title: 'Check bug', running: true, targetDate: '2026-12-02' })],
        }),
        applyNoteTimer: async (id) => {
          pausedNotes.push(id)
          return note({ id, title: 'Check bug', running: false })
        },
        createCheckpointNote: async (input) => {
          createdTitle = input.title
          return note({ id: 'cp-new', title: input.title, pinned: true, targetDate: '2026-12-03', linkedIssueKey: input.linkedIssueKey ?? null })
        },
      },
    )

    assert.equal(res.ok, true)
    assert.equal(res.stoppedCount, 2)
    assert.deepEqual(pausedTasks, ['ERP-8065'])
    assert.deepEqual(pausedNotes, ['n-run'])
    assert.equal(createdTitle, 'Review PR & chạy migration')
    assert.equal(res.checkpointNote?.id, 'cp-new')
  })
})
