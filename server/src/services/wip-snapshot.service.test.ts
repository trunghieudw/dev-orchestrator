import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { reloadConfig, resetConfigCacheForTests } from '../config'
import { listNotes, setNotesFileForTests } from './notes.service'
import { ApiError } from '../utils/http'
import type { RepoInspection } from './git.service'
import {
  findMatchingStashEntry,
  listWipSnapshots,
  restoreWipSnapshot,
  saveWipSnapshot,
  setWipSnapshotsFileForTests,
} from './wip-snapshot.service'

function liveRepo(overrides: Partial<RepoInspection> & { id: string; name: string }): RepoInspection {
  return {
    path: `/tmp/repos/${overrides.name}`,
    exists: true,
    branch: 'feature/ACME-1042-wip',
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

let tempDir = ''

beforeEach(async () => {
  tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wip-snapshot-test-'))
  setWipSnapshotsFileForTests(path.join(tempDir, 'wip-snapshots.json'))
})

afterEach(async () => {
  setWipSnapshotsFileForTests(null)
  if (tempDir) {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})

describe('wip-snapshot.service', () => {
  it('saves multi-repo WIP snapshot, stashes dirty changes, and pauses running timer', async () => {
    const stashedRepos: string[] = []
    const pausedTimers: string[] = []

    const snap = await saveWipSnapshot(
      {
        taskKey: 'ACME-1042',
        checkpoint: 'Đang dở validate inventory dòng 120',
        includeUntracked: true,
      },
      {
        now: new Date('2026-12-02T10:30:00+07:00'),
        inspectRepos: async () => [
          liveRepo({ id: 'be', name: 'backend-repo', dirty: true, dirtyFiles: [' M ImportService.cs'] }),
          liveRepo({ id: 'admin', name: 'frontend-repo', dirty: false }),
        ],
        createRepoStash: async (repoPath) => {
          stashedRepos.push(repoPath)
          const isBe = repoPath.includes('backend') || repoPath.includes('-be')
          return { ok: true, stashed: isBe, stashHash: isBe ? 'deadbeef123' : null, error: null }
        },
        listTimers: async () => [
          { key: 'ACME-1042', elapsedSeconds: 1200, runningSince: Date.now() - 5000, updatedAt: '', running: true, displaySeconds: 1205 },
        ],
        applyTimerAction: async (key) => {
          pausedTimers.push(key)
          return { key, elapsedSeconds: 1205, updatedAt: '', running: false, displaySeconds: 1205 }
        },
        listNotes: async () => ({ today: '2026-12-02', notes: [] }),
      },
    )

    assert.equal(snap.status, 'saved')
    assert.equal(snap.taskKey, 'ACME-1042')
    assert.equal(snap.pausedTaskTimerKey, 'ACME-1042')
    assert.deepEqual(pausedTimers, ['ACME-1042'])
    assert.equal(stashedRepos.length, 2)
    assert.equal(snap.repos[0].hadDirtyChanges, true)
    assert.equal(snap.repos[0].stashRef, 'deadbeef123')
    assert.equal(snap.repos[1].hadDirtyChanges, false)
  })

  it('refuses restore with 409 Conflict when any target repo currently has uncommitted files', async () => {
    const snap = await saveWipSnapshot(
      { checkpoint: 'Đang dở form' },
      {
        inspectRepos: async () => [liveRepo({ id: 'be', name: 'backend-repo', dirty: true, dirtyFiles: [' M A.cs'] })],
        createRepoStash: async () => ({ ok: true, stashed: true, stashHash: 'hash-1', error: null }),
        listTimers: async () => [],
        listNotes: async () => ({ today: '2026-12-02', notes: [] }),
      },
    )

    let checkoutCalled = false
    await assert.rejects(
      () =>
        restoreWipSnapshot(snap.id, {
          inspectRepos: async () => [
            liveRepo({ id: 'be', name: 'backend-repo', branch: 'bugfix/ACME-1099', dirty: true, dirtyFiles: [' M Hotfix.cs'] }),
          ],
          checkoutRepoBranch: async () => {
            checkoutCalled = true
            return { ok: true, error: null }
          },
        }),
      (err: unknown) => err instanceof ApiError && err.status === 409,
    )
    assert.equal(checkoutCalled, false)
  })

  it('restores exact matched stash (not blindly stash@{0}), checks out branch, and resumes timer', async () => {
    const snap = await saveWipSnapshot(
      { taskKey: 'ACME-1042', checkpoint: 'Đang dở validate' },
      {
        inspectRepos: async () => [liveRepo({ id: 'be', name: 'backend-repo', dirty: true, dirtyFiles: [' M A.cs'] })],
        createRepoStash: async () => ({ ok: true, stashed: true, stashHash: 'hash-target', error: null }),
        listTimers: async () => [
          { key: 'ACME-1042', elapsedSeconds: 500, runningSince: Date.now(), updatedAt: '', running: true, displaySeconds: 500 },
        ],
        applyTimerAction: async (key) => ({ key, elapsedSeconds: 500, updatedAt: '', running: false, displaySeconds: 500 }),
        listNotes: async () => ({ today: '2026-12-02', notes: [] }),
      },
    )

    let checkedOutBranch = ''
    let appliedRef = ''
    let resumedKey = ''

    const res = await restoreWipSnapshot(snap.id, {
      inspectRepos: async () => [
        liveRepo({ id: 'be', name: 'backend-repo', branch: 'bugfix/ACME-1099-urgent', dirty: false }),
      ],
      checkoutRepoBranch: async (_path, branch) => {
        checkedOutBranch = branch
        return { ok: true, error: null }
      },
      listRepoStashes: async () => [
        { ref: 'stash@{0}', hash: 'other-newer-stash', subject: 'WIP on bugfix/ACME-1099' },
        { ref: 'stash@{1}', hash: 'hash-target', subject: `On feature/ACME-1042-wip: dev-orchestrator-wip:${snap.id}:ACME-1042` },
      ],
      applyAndDropRepoStash: async (_path, ref) => {
        appliedRef = ref
        return { ok: true, applied: true, dropped: true, error: null }
      },
      applyTimerAction: async (key) => {
        resumedKey = key
        return { key, elapsedSeconds: 500, runningSince: Date.now(), updatedAt: '', running: true, displaySeconds: 500 }
      },
    })

    assert.equal(res.ok, true)
    assert.equal(checkedOutBranch, 'feature/ACME-1042-wip')
    assert.equal(appliedRef, 'stash@{1}')
    assert.equal(resumedKey, 'ACME-1042')
    assert.equal(res.snapshot.status, 'restored')

    const listed = await listWipSnapshots({ inspectRepos: async () => [], listTimers: async () => [], listNotes: async () => ({ today: '', notes: [] }) })
    assert.equal(listed.snapshots[0].status, 'restored')
  })

  it('keeps snapshot saved if stash apply conflicts so user never loses work', async () => {
    const snap = await saveWipSnapshot(
      { checkpoint: 'Đang dở sửa conflict' },
      {
        inspectRepos: async () => [liveRepo({ id: 'be', name: 'backend-repo', dirty: true, dirtyFiles: [' M A.cs'] })],
        createRepoStash: async () => ({ ok: true, stashed: true, stashHash: 'hash-conflict', error: null }),
        listTimers: async () => [],
        listNotes: async () => ({ today: '2026-12-02', notes: [] }),
      },
    )

    const match = findMatchingStashEntry(
      [{ ref: 'stash@{0}', hash: 'hash-conflict', subject: `dev-orchestrator-wip:${snap.id}:WIP` }],
      snap.id,
      snap.repos[0],
    )
    assert.equal(match?.ref, 'stash@{0}')

    const res = await restoreWipSnapshot(snap.id, {
      inspectRepos: async () => [liveRepo({ id: 'be', name: 'backend-repo', dirty: false })],
      checkoutRepoBranch: async () => ({ ok: true, error: null }),
      listRepoStashes: async () => [{ ref: 'stash@{0}', hash: 'hash-conflict', subject: `dev-orchestrator-wip:${snap.id}:WIP` }],
      applyAndDropRepoStash: async () => ({
        ok: false,
        applied: false,
        dropped: false,
        error: 'CONFLICT in A.cs',
      }),
    })

    assert.equal(res.ok, false)
    assert.equal(res.snapshot.status, 'saved')
    assert.ok(res.warnings.some((w) => w.includes('CONFLICT')))
  })

  it('auto-creates Breadcrumb Note with dirtyFiles & branch on saveWipSnapshot and re-pins it on restore', async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'wip-bc-home-'))
    const prevHome = process.env.DEV_ORCHESTRATOR_HOME
    try {
      process.env.DEV_ORCHESTRATOR_HOME = home
      reloadConfig({ homeDir: home, migrateLegacy: false })
      setNotesFileForTests(path.join(home, 'data', 'dev-notes.json'))

      const snap = await saveWipSnapshot(
        {
          taskKey: 'ACME-1055',
          checkpoint: 'Đang sửa validation tồn kho ở bước 2',
        },
        {
          now: new Date('2026-12-14T10:00:00+07:00'),
          inspectRepos: async () => [
            liveRepo({ id: 'be', name: 'backend-repo', branch: 'feat/ACME-1055-stock', dirty: true, dirtyFiles: [' M StockService.cs', '?? Test.cs'] }),
          ],
          createRepoStash: async () => ({ ok: true, stashed: true, stashHash: 'bc-stash-1', error: null }),
          listTimers: async () => [],
        },
      )

      assert.ok(snap.breadcrumbNoteId)
      assert.deepEqual(snap.repos[0]?.dirtyFiles, [' M StockService.cs', '?? Test.cs'])

      const notesBefore = await listNotes({ kind: 'breadcrumb', includeClosed: true })
      const createdBc = notesBefore.notes.find((n) => n.id === snap.breadcrumbNoteId)
      assert.ok(createdBc)
      assert.equal(createdBc?.pinned, true)
      assert.equal(createdBc?.linkedIssueKey, 'ACME-1055')
      assert.equal(createdBc?.gitContext?.branch, 'feat/ACME-1055-stock')

      const res = await restoreWipSnapshot(snap.id, {
        inspectRepos: async () => [liveRepo({ id: 'be', name: 'backend-repo', branch: 'main', dirty: false })],
        checkoutRepoBranch: async () => ({ ok: true, error: null }),
        listRepoStashes: async () => [{ ref: 'stash@{0}', hash: 'bc-stash-1', subject: `dev-orchestrator-wip:${snap.id}:ACME-1055` }],
        applyAndDropRepoStash: async () => ({ ok: true, applied: true, dropped: true, error: null }),
        listTimers: async () => [],
      })
      assert.equal(res.ok, true)

      const notesAfter = await listNotes({ kind: 'breadcrumb', includeClosed: true })
      const restoredBc = notesAfter.notes.find((n) => n.id === snap.breadcrumbNoteId)
      assert.equal(restoredBc?.pinned, true)
      assert.equal(restoredBc?.status, 'in_progress')
    } finally {
      setNotesFileForTests(null)
      if (prevHome === undefined) delete process.env.DEV_ORCHESTRATOR_HOME
      else process.env.DEV_ORCHESTRATOR_HOME = prevHome
      resetConfigCacheForTests()
      await fs.rm(home, { recursive: true, force: true })
    }
  })
})
