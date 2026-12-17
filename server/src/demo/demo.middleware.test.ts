import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { createApp } from '../app'
import { reloadConfig, resetConfigCacheForTests } from '../config'

describe('Demo Showcase Mode guard', { concurrency: false }, () => {
  let tmpRoot = ''
  let prevDemoEnv: string | undefined
  let prevHomeEnv: string | undefined

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-orch-demo-guard-'))
    prevDemoEnv = process.env.DEV_ORCHESTRATOR_DEMO_MODE
    prevHomeEnv = process.env.DEV_ORCHESTRATOR_HOME
    process.env.DEV_ORCHESTRATOR_HOME = tmpRoot
    delete process.env.JIRA_PAT
    delete process.env.CONFLUENCE_PAT
    reloadConfig({ rootDir: tmpRoot, homeDir: tmpRoot, overrideEnv: true, migrateLegacy: false })
  })

  afterEach(async () => {
    if (prevDemoEnv === undefined) delete process.env.DEV_ORCHESTRATOR_DEMO_MODE
    else process.env.DEV_ORCHESTRATOR_DEMO_MODE = prevDemoEnv

    if (prevHomeEnv === undefined) delete process.env.DEV_ORCHESTRATOR_HOME
    else process.env.DEV_ORCHESTRATOR_HOME = prevHomeEnv

    resetConfigCacheForTests()
    if (tmpRoot) {
      await fs.rm(tmpRoot, { recursive: true, force: true })
    }
  })

  it('does NOT intercept /api/* routes when DEV_ORCHESTRATOR_DEMO_MODE is unset or false', async () => {
    delete process.env.DEV_ORCHESTRATOR_DEMO_MODE
    const { app } = createApp({ clientDistDir: path.join(tmpRoot, 'no-client') })
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
    })

    try {
      const address = server.address() as AddressInfo
      const baseUrl = `http://127.0.0.1:${address.port}`

      const setupRes = await fetch(`${baseUrl}/api/setup/status`)
      assert.equal(setupRes.status, 200)
      const setupJson = (await setupRes.json()) as { needsOnboarding: boolean; jiraBaseUrl: string }
      assert.equal(setupJson.needsOnboarding, true)
      assert.notEqual(setupJson.jiraBaseUrl, 'https://jira.acme.local')
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()))
      })
    }
  })

  it('serves clean ACME demo fixtures across key endpoints when DEV_ORCHESTRATOR_DEMO_MODE=true', async () => {
    process.env.DEV_ORCHESTRATOR_DEMO_MODE = 'true'
    const { app } = createApp({ clientDistDir: path.join(tmpRoot, 'no-client') })
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
    })

    try {
      const address = server.address() as AddressInfo
      const baseUrl = `http://127.0.0.1:${address.port}`

      const setupRes = await fetch(`${baseUrl}/api/setup/status`)
      const setupJson = (await setupRes.json()) as { needsOnboarding: boolean; jiraBaseUrl: string }
      assert.equal(setupJson.needsOnboarding, false)
      assert.equal(setupJson.jiraBaseUrl, 'https://jira.acme.local')

      const tasksRes = await fetch(`${baseUrl}/api/jira/my-tasks`)
      const tasksJson = (await tasksRes.json()) as { issues: Array<{ key: string }> }
      assert.equal(tasksJson.issues.some((t) => t.key === 'ACME-1042'), true)

      const suiteRes = await fetch(`${baseUrl}/api/api-test/tasks/ACME-1042`)
      const suiteJson = (await suiteRes.json()) as { cases: Array<{ lastRun?: { status: number; durationMs: number } }> }
      assert.equal(suiteJson.cases[0]?.lastRun?.status, 200)
      assert.equal(suiteJson.cases[0]?.lastRun?.durationMs, 84)

      const activityRes = await fetch(`${baseUrl}/api/reports/activity`)
      const activityJson = (await activityRes.json()) as { summary: { currentStreakDays: number }; todayBreakdown: { totalLoggedSeconds: number } }
      assert.equal(activityJson.summary.currentStreakDays, 12)
      assert.equal(activityJson.todayBreakdown.totalLoggedSeconds, 27000)

      const fastHealthRes = await fetch(`${baseUrl}/api/health?fast=1`)
      assert.equal(fastHealthRes.status, 200)
      const fastHealthJson = (await fastHealthRes.json()) as { ok: boolean; fast: boolean }
      assert.equal(fastHealthJson.ok, true)
      assert.equal(fastHealthJson.fast, true)

      const diagRes = await fetch(`${baseUrl}/api/diagnostics`)
      assert.equal(diagRes.status, 200)
      const diagJson = (await diagRes.json()) as { bundle: { recentLogs: Array<{ source: string }> } }
      assert.equal(diagJson.bundle.recentLogs[0]?.source, 'demo')

      const commitsRes = await fetch(`${baseUrl}/api/git/tasks/ACME-1042/commits`)
      assert.equal(commitsRes.status, 200)
      const commitsJson = (await commitsRes.json()) as { taskKey: string; repos: unknown[] }
      assert.equal(commitsJson.taskKey, 'ACME-1042')
      assert.ok(commitsJson.repos.length > 0)

      const qaRes = await fetch(`${baseUrl}/api/git/tasks/ACME-1042/qa-handoff`)
      assert.equal(qaRes.status, 200)
      const qaJson = (await qaRes.json()) as { taskKey: string; renderedComment: string }
      assert.equal(qaJson.taskKey, 'ACME-1042')
      assert.ok(qaJson.renderedComment.includes('ACME-1042'))

      const leaderCapRes = await fetch(`${baseUrl}/api/leader/capabilities`)
      assert.equal(leaderCapRes.status, 200)
      const leaderCap = (await leaderCapRes.json()) as { effectiveEnabled: boolean; projectKey: string }
      assert.equal(leaderCap.effectiveEnabled, true)
      assert.equal(leaderCap.projectKey, 'ACME')

      const leaderBoardRes = await fetch(`${baseUrl}/api/leader/board`)
      assert.equal(leaderBoardRes.status, 200)
      const leaderBoard = (await leaderBoardRes.json()) as {
        members: Array<{ loadLevel: string }>
        triageQueue: Array<{ key: string }>
        handedOffToQaIssues: Array<{ key: string; currentHolderUsername: string | null; isStaleReview: boolean }>
        outsideSprintCount: number
        sprintHealth: { scopeCreepCount: number; scopeCreepPercent: number }
        bottlenecks: { staleInProgressCount: number; staleReviewCount: number; overdueCount: number; dueSoonCount: number }
        needsLeaderActionCount: number
        rhythmHighlights: { flowHealthPercent: number; qaBlockedCount: number }
      }
      assert.equal(leaderBoard.members.length, 6)
      assert.equal(leaderBoard.triageQueue.length, 3)
      assert.equal(leaderBoard.handedOffToQaIssues.length, 2)
      assert.equal(leaderBoard.handedOffToQaIssues.some((q) => q.isStaleReview), true)
      assert.equal(leaderBoard.outsideSprintCount, 2)
      assert.equal(leaderBoard.sprintHealth.scopeCreepCount, 2)
      assert.ok(leaderBoard.sprintHealth.scopeCreepPercent > 0)
      assert.equal(leaderBoard.members.some((m) => m.loadLevel === 'overloaded'), true)
      assert.ok(leaderBoard.bottlenecks.staleReviewCount >= 1)
      assert.ok(leaderBoard.bottlenecks.dueSoonCount >= 1)
      assert.ok(leaderBoard.needsLeaderActionCount >= 4)

      const standupRes = await fetch(`${baseUrl}/api/leader/standup-digest?mode=standup`)
      assert.equal(standupRes.status, 200)
      const standupJson = (await standupRes.json()) as {
        mode: string
        markdown: string
        stats: { handedOffCount: number; scopeCreepCount: number }
      }
      assert.equal(standupJson.mode, 'standup')
      assert.equal(standupJson.stats.handedOffCount, 2)
      assert.equal(standupJson.stats.scopeCreepCount, 2)
      assert.match(standupJson.markdown, /Daily Standup · ACME/)

      const eodRes = await fetch(`${baseUrl}/api/leader/standup-digest?mode=eod`)
      assert.equal(eodRes.status, 200)
      const eodJson = (await eodRes.json()) as { mode: string; markdown: string }
      assert.equal(eodJson.mode, 'eod')
      assert.match(eodJson.markdown, /Báo cáo cuối ngày \(EOD\) · ACME/)

      const leaderActionRes = await fetch(`${baseUrl}/api/leader/board?filter=action`)
      assert.equal(leaderActionRes.status, 200)
      const leaderAction = (await leaderActionRes.json()) as {
        activeFilter: string
        tasks: Array<{ needsLeaderAction: boolean }>
      }
      assert.equal(leaderAction.activeFilter, 'action')
      assert.ok(leaderAction.tasks.length > 0)
      assert.equal(leaderAction.tasks.every((t) => t.needsLeaderAction), true)

      const complianceRes = await fetch(`${baseUrl}/api/leader/logwork-compliance`)
      assert.equal(complianceRes.status, 200)
      const compliance = (await complianceRes.json()) as {
        days: unknown[]
        members: unknown[]
        overEstimateIssues: Array<{ issueKey: string; overrunSeconds: number }>
      }
      assert.equal(compliance.days.length, 5)
      assert.equal(compliance.members.length, 6)
      assert.equal(compliance.overEstimateIssues.length, 2)
      assert.ok(compliance.overEstimateIssues[0]!.overrunSeconds > 0)

      // Stateful in-memory Notes & Task Pack Append work in demo mode WITHOUT touching disk storage
      const createdNoteRes = await fetch(`${baseUrl}/api/notes`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawInput: 'Kiểm tra demo notebook #ACME-1042 #sql' }),
      })
      assert.equal(createdNoteRes.status, 200)
      const createdNote = (await createdNoteRes.json()) as { id: string; scope: string; tags: string[] }
      assert.equal(createdNote.scope, 'task')
      assert.deepEqual(createdNote.tags, ['sql'])

      const promotedRes = await fetch(`${baseUrl}/api/notes/promote`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: createdNote.id, scope: 'playbook', pinned: true }),
      })
      assert.equal(promotedRes.status, 200)
      const promotedNote = (await promotedRes.json()) as { scope: string; pinned: boolean }
      assert.equal(promotedNote.scope, 'playbook')
      assert.equal(promotedNote.pinned, true)

      const recipeRes = await fetch(`${baseUrl}/api/notes/from-api-test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          taskKey: 'ACME-1042',
          method: 'POST',
          url: 'https://localhost:44300/api/receipts',
          body: '{"token":"demo-secret-1234"}',
        }),
      })
      assert.equal(recipeRes.status, 200)
      const recipeJson = (await recipeRes.json()) as { kind: string; sensitiveRedacted: boolean; body: string }
      assert.equal(recipeJson.kind, 'debug_recipe')
      assert.equal(recipeJson.body.includes('demo-secret-1234'), false)

      // v1.2.6 Demo Mode: Note image attachment upload/read + path traversal guard + /taskpack/append-note + Shutdown 1-Click Fix
      const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII='
      const attachUploadRes = await fetch(`${baseUrl}/api/notes/attachments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ noteId: createdNote.id, mimeType: 'image/png', dataBase64: tinyPng, alt: 'Demo Shot' }),
      })
      assert.equal(attachUploadRes.status, 200)
      const attachUpload = (await attachUploadRes.json()) as { ok: boolean; filename: string; url: string; markdown: string }
      assert.equal(attachUpload.ok, true)
      assert.match(attachUpload.markdown, /^!\[Demo Shot\]\(\/api\/notes\/attachments\//)

      const attachReadRes = await fetch(`${baseUrl}${attachUpload.url}`)
      assert.equal(attachReadRes.status, 200)
      assert.equal(attachReadRes.headers.get('content-type'), 'image/png')

      const badAttachRes = await fetch(`${baseUrl}/api/notes/attachments/..%2Fdev-notes.json`)
      assert.equal(badAttachRes.status, 400)

      const taskpackAliasRes = await fetch(`${baseUrl}/api/taskpack/append-note`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderKey: 'ACME-1042', title: 'QA note', body: 'Bearer secret-token-9999' }),
      })
      assert.equal(taskpackAliasRes.status, 200)
      const taskpackAlias = (await taskpackAliasRes.json()) as { ok: boolean; secretsRedacted: boolean; appendedMarkdown: string }
      assert.equal(taskpackAlias.ok, true)
      assert.equal(taskpackAlias.secretsRedacted, true)
      assert.equal(taskpackAlias.appendedMarkdown.includes('secret-token-9999'), false)

      const shutdownBefore = (await (await fetch(`${baseUrl}/api/shutdown/status`)).json()) as {
        dirtyRepoCount: number
        runningTimers: unknown[]
        pendingReminders: unknown[]
      }
      assert.ok(shutdownBefore.dirtyRepoCount >= 1)
      assert.ok(shutdownBefore.runningTimers.length >= 1)
      assert.ok(shutdownBefore.pendingReminders.length >= 1)

      const stopTimersRes = await fetch(`${baseUrl}/api/shutdown/stop-timers`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      assert.equal(stopTimersRes.status, 200)
      const deferRemRes = await fetch(`${baseUrl}/api/shutdown/defer-reminders`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      assert.equal(deferRemRes.status, 200)
      const quickWipRes = await fetch(`${baseUrl}/api/wip-snapshots`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskKey: 'ACME-1042', checkpoint: 'Demo quick stash', repoIds: ['be'] }),
      })
      assert.equal(quickWipRes.status, 200)

      const shutdownAfter = (await (await fetch(`${baseUrl}/api/shutdown/status`)).json()) as {
        dirtyRepoCount: number
        runningTimers: unknown[]
        pendingReminders: unknown[]
      }
      assert.equal(shutdownAfter.dirtyRepoCount, 0)
      assert.equal(shutdownAfter.runningTimers.length, 0)
      assert.equal(shutdownAfter.pendingReminders.length, 0)

      // Unmatched mutating requests MUST still be blocked with 403 and NEVER touch disk storage
      const blockedMutation = await fetch(`${baseUrl}/api/daily-logwork/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entries: [] }),
      })
      assert.equal(blockedMutation.status, 403)
      const blockedJson = (await blockedMutation.json()) as { code: string }
      assert.equal(blockedJson.code, 'DEMO_MODE_READ_ONLY')

      let notesExists = true
      try {
        await fs.access(path.join(tmpRoot, 'data', 'dev-notes.json'))
      } catch {
        notesExists = false
      }
      assert.equal(notesExists, false)

      const unknownGet = await fetch(`${baseUrl}/api/non-existent-demo-endpoint`)
      assert.equal(unknownGet.status, 404)
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()))
      })
    }
  })
})
