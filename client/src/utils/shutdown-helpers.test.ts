import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { ShutdownStatus } from '../types'
import { countShutdownWarnings, dirtyRepoIdsFromStatus } from './shutdown-helpers'

function baseStatus(overrides: Partial<ShutdownStatus> = {}): ShutdownStatus {
  return {
    date: '2026-12-17',
    nextWorkDay: '2026-12-18',
    allClear: false,
    repos: [
      {
        id: 'be',
        name: 'acme-core-api',
        path: '/tmp/be',
        exists: true,
        branch: 'feat/ACME-1042',
        dirty: true,
        dirtyFiles: [' M a.ts'],
        aheadCount: 0,
        message: null,
      },
      {
        id: 'fe',
        name: 'acme-admin-web',
        path: '/tmp/fe',
        exists: true,
        branch: 'main',
        dirty: false,
        dirtyFiles: [],
        aheadCount: 0,
        message: null,
      },
    ],
    dirtyRepoCount: 1,
    unpushedRepoCount: 0,
    logwork: {
      ok: true,
      loggedSeconds: 7 * 3600,
      targetSeconds: 9 * 3600,
      missingSeconds: 2 * 3600,
      complete: false,
      error: null,
    },
    runningTimers: [{ kind: 'note', id: 'n1', label: 'Debug API' }],
    pendingReminders: [{ id: 'r1', title: 'Nhắc review PR', remindAt: '2026-12-17T16:30:00.000+0700', linkedIssueKey: 'ACME-1042' }],
    existingCheckpoint: null,
    ...overrides,
  }
}

describe('shutdown-helpers (DO-046)', () => {
  it('extracts dirty repo IDs and counts all actionable shutdown warnings', () => {
    const status = baseStatus()
    assert.deepEqual(dirtyRepoIdsFromStatus(status), ['be'])
    // dirtyRepo + missingLogwork + runningTimers + pendingReminders = 4
    assert.equal(countShutdownWarnings(status), 4)
  })

  it('drops warning count to 0 after all 1-Click Fixes resolve issues', () => {
    const clean = baseStatus({
      repos: [],
      dirtyRepoCount: 0,
      unpushedRepoCount: 0,
      logwork: {
        ok: true,
        loggedSeconds: 9 * 3600,
        targetSeconds: 9 * 3600,
        missingSeconds: 0,
        complete: true,
        error: null,
      },
      runningTimers: [],
      pendingReminders: [],
      allClear: true,
    })

    assert.deepEqual(dirtyRepoIdsFromStatus(clean), [])
    assert.equal(countShutdownWarnings(clean), 0)
  })
})
