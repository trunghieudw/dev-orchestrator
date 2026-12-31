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

      // US Breakdown Demo Mode: subtask-meta, bulk creation with secret guard, and Inbox/Context reflection
      const metaRes = await fetch(`${baseUrl}/api/jira/tasks/ACME-1042/subtask-meta`)
      assert.equal(metaRes.status, 200)
      const metaJson = (await metaRes.json()) as {
        canCreate: boolean
        defaultIssueTypeId: string
        inheritedComponents: string[]
        existingSubtasks: Array<{ key: string }>
      }
      assert.equal(metaJson.canCreate, true)
      assert.equal(metaJson.defaultIssueTypeId, '10003')
      assert.ok(metaJson.inheritedComponents.includes('Inventory'))
      assert.equal(metaJson.existingSubtasks.some((s) => s.key === 'ACME-1051'), true)

      // Task parent (ACME-1057) also supports subtask-meta & bulk creation in Demo Mode
      const taskMetaRes = await fetch(`${baseUrl}/api/jira/tasks/ACME-1057/subtask-meta`)
      assert.equal(taskMetaRes.status, 200)
      const taskMetaJson = (await taskMetaRes.json()) as {
        canCreate: boolean
        parentIssueType: string
        defaultIssueTypeId: string
      }
      assert.equal(taskMetaJson.canCreate, true)
      assert.equal(taskMetaJson.parentIssueType, 'Task')
      assert.equal(taskMetaJson.defaultIssueTypeId, '10003')

      const taskBulkRes = await fetch(`${baseUrl}/api/jira/tasks/ACME-1057/subtasks/bulk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          items: [{ summary: '[BE] Export CSV streaming', originalEstimate: '2h' }],
        }),
      })
      assert.equal(taskBulkRes.status, 200)
      const taskBulkJson = (await taskBulkRes.json()) as { createdCount: number }
      assert.equal(taskBulkJson.createdCount, 1)

      const bulkRes = await fetch(`${baseUrl}/api/jira/tasks/ACME-1042/subtasks/bulk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          inheritComponents: true,
          inheritPriority: true,
          items: [
            {
              summary: '[BE] Add idempotency repository check',
              description: 'Do not leak Bearer demo-subtask-secret-777',
              originalEstimate: '3h',
            },
          ],
        }),
      })
      assert.equal(bulkRes.status, 200)
      const bulkJson = (await bulkRes.json()) as {
        createdCount: number
        results: Array<{ ok: boolean; key?: string }>
      }
      assert.equal(bulkJson.createdCount, 1)
      const createdSubtaskKey = bulkJson.results[0]?.key
      assert.ok(createdSubtaskKey)

      const ctxAfterRes = await fetch(`${baseUrl}/api/jira/tasks/${createdSubtaskKey}/context`)
      assert.equal(ctxAfterRes.status, 200)
      const ctxAfter = (await ctxAfterRes.json()) as { issue: { key: string; descriptionMarkdown: string } }
      assert.equal(ctxAfter.issue.key, createdSubtaskKey)
      assert.equal(ctxAfter.issue.descriptionMarkdown.includes('demo-subtask-secret-777'), false)

      const savePromptRes = await fetch(`${baseUrl}/api/task-pack/save-breakdown-prompt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderKey: 'ACME-1040', issueKey: 'ACME-1042', promptMarkdown: '# Prompt ACME-1042' }),
      })
      assert.equal(savePromptRes.status, 200)
      const savePromptJson = (await savePromptRes.json()) as { promptPath: string; resultPath: string; agentCommand: string }
      assert.match(savePromptJson.promptPath, /ACME-1042-breakdown-prompt\.md$/)
      assert.match(savePromptJson.resultPath, /ACME-1042-breakdown-subtasks\.json$/)
      assert.ok(savePromptJson.agentCommand.includes('ACME-1042-breakdown-subtasks.json'))

      const seedSyncRes = await fetch(`${baseUrl}/api/task-pack/breakdown-sync/demo-seed`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          folderKey: 'ACME-1040',
          issueKey: 'ACME-1042',
          rawText: JSON.stringify({ subtasks: [{ scope: 'BE', summary: '[BE] Synced task', originalEstimate: '2h' }] }),
        }),
      })
      assert.equal(seedSyncRes.status, 200)
      const seedSyncJson = (await seedSyncRes.json()) as { contentHash: string }
      assert.equal(seedSyncJson.contentHash.length, 64)

      const syncReadRes = await fetch(`${baseUrl}/api/task-pack/breakdown-sync?folderKey=ACME-1040&issueKey=ACME-1042`)
      assert.equal(syncReadRes.status, 200)
      const syncRead = (await syncReadRes.json()) as { exists: boolean; alreadyApplied: boolean; contentHash: string }
      assert.equal(syncRead.exists, true)
      assert.equal(syncRead.alreadyApplied, false)

      const markAppliedRes = await fetch(`${baseUrl}/api/task-pack/breakdown-sync/applied`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          folderKey: 'ACME-1040',
          issueKey: 'ACME-1042',
          contentHash: syncRead.contentHash,
          createdKeys: [createdSubtaskKey],
        }),
      })
      assert.equal(markAppliedRes.status, 200)

      const syncAfterApplied = (await (
        await fetch(`${baseUrl}/api/task-pack/breakdown-sync?folderKey=ACME-1040&issueKey=ACME-1042`)
      ).json()) as { alreadyApplied: boolean; appliedKeys: string[] }
      assert.equal(syncAfterApplied.alreadyApplied, true)
      assert.deepEqual(syncAfterApplied.appliedKeys, [createdSubtaskKey])

      // Merge Existing Sub-tasks Demo Mode: preview & merge ACME-1051 + createdSubtaskKey -> keep ACME-1051, close createdSubtaskKey
      const mergePreviewRes = await fetch(`${baseUrl}/api/jira/tasks/ACME-1042/subtasks/merge-preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keys: ['ACME-1051', createdSubtaskKey] }),
      })
      assert.equal(mergePreviewRes.status, 200)
      const mergePreviewJson = (await mergePreviewRes.json()) as {
        defaultTargetKey: string
        totalOriginalEstimate: string
        sources: Array<{ key: string }>
      }
      assert.equal(mergePreviewJson.defaultTargetKey, 'ACME-1051')
      assert.equal(mergePreviewJson.sources.length, 2)
      assert.equal(mergePreviewJson.totalOriginalEstimate, '9h')

      const mergeExecRes = await fetch(`${baseUrl}/api/jira/tasks/ACME-1042/subtasks/merge`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetMode: 'existing',
          targetKey: 'ACME-1051',
          sourceKeys: [createdSubtaskKey],
          mergedSummary: '[DEV] Consolidated receipt approval & idempotency check',
          mergedDescription: 'Merged description',
          mergedOriginalEstimate: '9h',
          closeSources: true,
          addCommentToSources: true,
          linkSources: true,
        }),
      })
      assert.equal(mergeExecRes.status, 200)
      const mergeExecJson = (await mergeExecRes.json()) as {
        ok: boolean
        targetKey: string
        sourceResults: Array<{ key: string; transitioned: boolean; targetStatusName: string }>
      }
      assert.equal(mergeExecJson.ok, true)
      assert.equal(mergeExecJson.targetKey, 'ACME-1051')
      assert.equal(mergeExecJson.sourceResults[0]?.transitioned, true)
      assert.equal(mergeExecJson.sourceResults[0]?.targetStatusName, 'Cancelled')

      // Parent context reflects merged summary on ACME-1051 and Cancelled status on createdSubtaskKey
      const parentCtxAfterMerge = (await (await fetch(`${baseUrl}/api/jira/tasks/ACME-1042/context`)).json()) as {
        subtasks: Array<{ key: string; summary: string; status: string }>
      }
      assert.equal(
        parentCtxAfterMerge.subtasks.find((s) => s.key === 'ACME-1051')?.summary,
        '[DEV] Consolidated receipt approval & idempotency check',
      )
      assert.equal(
        parentCtxAfterMerge.subtasks.find((s) => s.key === createdSubtaskKey)?.status,
        'Cancelled',
      )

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

      // Self-Verifying Task Pack Prompt Engine & Verification Report in Demo Mode
      const detectRes = await fetch(`${baseUrl}/api/setup/detect-repo-runtime`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: 'C:/Workspace/acme-core-api' }),
      })
      assert.equal(detectRes.status, 200)
      const detectJson = (await detectRes.json()) as { exists: boolean; detected: { role: string } | null }
      assert.equal(detectJson.exists, true)
      assert.equal(detectJson.detected?.role, 'backend')

      const packRes = await fetch(`${baseUrl}/api/task-pack/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          issue: { key: 'ACME-1048', summary: 'Fix rounding error', issueType: 'Bug', status: 'Re-open' },
          folderKey: 'ACME-1048',
          confluenceDocs: [],
          figmaUrls: [],
          selectedRepos: [
            { repoId: 'admin', branchName: 'bugfix/ACME-1048-ui', commitPrefix: '[ACME-1048]' },
            { repoId: 'be', branchName: 'bugfix/ACME-1048-api', commitPrefix: '[ACME-1048]' },
          ],
          promptProfile: 'strict',
          acceptanceCriteria: ['Rounding 0.335 -> 0.34'],
          extraNotes: 'Test secret Bearer demo-leak-guard-9999',
          dryRun: true,
        }),
      })
      assert.equal(packRes.status, 200)
      const packJson = (await packRes.json()) as {
        kickoffMarkdown: string
        promptProfile: string
        bugReproEnforced: boolean
        secretsRedacted: boolean
      }
      assert.equal(packJson.promptProfile, 'strict')
      assert.equal(packJson.bugReproEnforced, true)
      assert.equal(packJson.secretsRedacted, true)
      assert.match(packJson.kickoffMarkdown, /Reproduce First/)
      assert.equal(packJson.kickoffMarkdown.includes('demo-leak-guard-9999'), false)
      assert.ok(
        packJson.kickoffMarkdown.indexOf('acme-core-api (Backend)') <
          packJson.kickoffMarkdown.indexOf('acme-admin-web (Frontend)'),
      )

      const reportPassRes = await fetch(`${baseUrl}/api/task-pack/verification-report?folderKey=ACME-1042`)
      assert.equal(reportPassRes.status, 200)
      const reportPassJson = (await reportPassRes.json()) as { exists: boolean; status: string; checkedCount: number; totalChecks: number }
      assert.equal(reportPassJson.exists, true)
      assert.equal(reportPassJson.status, 'PASS')
      assert.equal(reportPassJson.checkedCount, 4)
      assert.equal(reportPassJson.totalChecks, 4)

      const reportPartialRes = await fetch(`${baseUrl}/api/task-pack/verification-report?folderKey=ACME-1048`)
      assert.equal(reportPartialRes.status, 200)
      const reportPartialJson = (await reportPartialRes.json()) as { exists: boolean; status: string }
      assert.equal(reportPartialJson.exists, true)
      assert.equal(reportPartialJson.status, 'PARTIAL')

      const badReportRes = await fetch(`${baseUrl}/api/task-pack/verification-report?folderKey=../etc`)
      assert.equal(badReportRes.status, 400)

      // Mobile screenshot gallery & verification-asset endpoint in Demo Mode
      const mobileDetectRes = await fetch(`${baseUrl}/api/setup/detect-repo-runtime`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: 'C:/Workspace/acme-flutter-mobile' }),
      })
      const mobileDetectJson = (await mobileDetectRes.json()) as { detected: { role: string; stack: string } | null }
      assert.equal(mobileDetectJson.detected?.role, 'mobile')
      assert.equal(mobileDetectJson.detected?.stack, 'flutter')

      const reportWithShots = (await (
        await fetch(`${baseUrl}/api/task-pack/verification-report?folderKey=ACME-1042`)
      ).json()) as { screenshots: Array<{ filename: string; url: string }> }
      assert.equal(reportWithShots.screenshots.length, 2)
      assert.equal(reportWithShots.screenshots[0]?.filename, '01-initial.png')

      const assetRes = await fetch(`${baseUrl}${reportWithShots.screenshots[0]!.url}`)
      assert.equal(assetRes.status, 200)
      assert.equal(assetRes.headers.get('content-type'), 'image/png')
      assert.equal(assetRes.headers.get('x-content-type-options'), 'nosniff')
      const pngBytes = Buffer.from(await assetRes.arrayBuffer())
      assert.equal(pngBytes[0], 137)
      assert.equal(pngBytes[1], 80)

      const badAssetTraversal = await fetch(`${baseUrl}/api/task-pack/verification-asset?folderKey=ACME-1042&file=../spec.md`)
      assert.equal(badAssetTraversal.status, 400)
      const badAssetExt = await fetch(`${baseUrl}/api/task-pack/verification-asset?folderKey=ACME-1042&file=hack.svg`)
      assert.equal(badAssetExt.status, 400)

      // GET / PUT repo-runtimes aliases & .NET multi-candidate detection in Demo Mode
      const dotnetDetectRes = await fetch(`${baseUrl}/api/setup/detect-repo-runtime`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: 'C:/Workspace/acme-dotnet-api' }),
      })
      const dotnetDetectJson = (await dotnetDetectRes.json()) as {
        detected: { stack: string; launchProfile?: string } | null
        candidates?: Array<{ projectPath: string }>
      }
      assert.equal(dotnetDetectJson.detected?.stack, 'dotnet')
      assert.equal(dotnetDetectJson.candidates?.length, 2)

      const putSingleRes = await fetch(`${baseUrl}/api/setup/repo-runtimes/be`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ runtime: { role: 'backend', stack: 'dotnet', readyTimeoutSec: 55 } }),
      })
      assert.equal(putSingleRes.status, 200)

      const getRuntimesRes = await fetch(`${baseUrl}/api/setup/repo-runtimes`)
      assert.equal(getRuntimesRes.status, 200)
      const getRuntimesJson = (await getRuntimesRes.json()) as {
        schemaVersion: number
        runtimes: Record<string, { readyTimeoutSec?: number }>
      }
      assert.equal(getRuntimesJson.schemaVersion, 1)
      assert.equal(getRuntimesJson.runtimes.be?.readyTimeoutSec, 55)

      // Local Task Knowledge Graph endpoints in Demo Mode
      const relatedRes = await fetch(
        `${baseUrl}/api/task-pack/related?issueKey=ACME-1042&parentKey=ACME-1040&folderKey=ACME-1040&components=Inventory`,
      )
      assert.equal(relatedRes.status, 200)
      const relatedJson = (await relatedRes.json()) as {
        matches: Array<{ entry: { issueKey: string; hasHandover: boolean }; score: number }>
        dossierAvailable: boolean
        dossierGroupKey: string | null
      }
      assert.equal(relatedJson.dossierAvailable, true)
      assert.equal(relatedJson.dossierGroupKey, 'ACME-1040')
      assert.equal(relatedJson.matches[0]?.entry.issueKey, 'ACME-1041')
      assert.equal(relatedJson.matches[0]?.entry.hasHandover, true)
      assert.ok((relatedJson.matches[0]?.score ?? 0) >= 100)

      const handoverRes = await fetch(`${baseUrl}/api/task-pack/handover?folderKey=ACME-1041`)
      assert.equal(handoverRes.status, 200)
      const handoverJson = (await handoverRes.json()) as { exists: boolean; markdown: string }
      assert.equal(handoverJson.exists, true)
      assert.match(handoverJson.markdown, /POST \/api\/receipts/)

      const badHandoverRes = await fetch(`${baseUrl}/api/task-pack/handover?folderKey=../etc`)
      assert.equal(badHandoverRes.status, 400)

      const rebuildRes = await fetch(`${baseUrl}/api/task-pack/knowledge/rebuild`, { method: 'POST' })
      assert.equal(rebuildRes.status, 200)
      const rebuildJson = (await rebuildRes.json()) as { ok: boolean; totalEntries: number }
      assert.equal(rebuildJson.ok, true)
      assert.equal(rebuildJson.totalEntries, 2)

      const rebuildAliasRes = await fetch(`${baseUrl}/api/task-pack/graph/rebuild`, { method: 'POST' })
      assert.equal(rebuildAliasRes.status, 200)

      const linkedPackRes = await fetch(`${baseUrl}/api/task-pack/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          issue: { key: 'ACME-1042', summary: 'FE Receipt modal', issueType: 'Sub-task' },
          parent: { key: 'ACME-1040', summary: 'Batch receipt US' },
          folderKey: 'ACME-1040',
          confluenceDocs: [],
          figmaUrls: [],
          selectedRepos: [{ repoId: 'admin', branchName: 'feature/ACME-1042-ui', commitPrefix: '[ACME-1042]' }],
          relatedFolderKeys: ['ACME-1041'],
          includeParentDossier: true,
          dryRun: true,
        }),
      })
      assert.equal(linkedPackRes.status, 200)
      const linkedPackJson = (await linkedPackRes.json()) as { kickoffMarkdown: string; relatedContextMarkdown: string | null }
      assert.match(linkedPackJson.kickoffMarkdown, /related-context\.md/)
      assert.match(linkedPackJson.kickoffMarkdown, /ACME-1040-dossier\.md/)
      assert.match(linkedPackJson.kickoffMarkdown, /handover\.md/)
      assert.match(linkedPackJson.relatedContextMarkdown ?? '', /POST \/api\/receipts/)

      // Enterprise Workflow Policy, Git Guardrails & Release Manifest in Demo Mode
      const wfPolicyInitial = (await (await fetch(`${baseUrl}/api/workflow/policy`)).json()) as {
        policy: { enabled: boolean; gitlab: { baseUrl: string } }
      }
      assert.equal(wfPolicyInitial.policy.enabled, false)
      assert.equal(wfPolicyInitial.policy.gitlab.baseUrl, 'https://gitlab.example.com')

      const wfDisabledState = (await (await fetch(`${baseUrl}/api/workflow/task-state/ACME-1042`)).json()) as {
        enabled: boolean
        steps: unknown[]
      }
      assert.equal(wfDisabledState.enabled, false)
      assert.equal(wfDisabledState.steps.length, 0)

      // Enable Workflow Policy in Demo Mode
      const wfEnableRes = await fetch(`${baseUrl}/api/workflow/policy`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      })
      assert.equal(wfEnableRes.status, 200)

      const wfEnabledState = (await (await fetch(`${baseUrl}/api/workflow/task-state/ACME-1042`)).json()) as {
        enabled: boolean
        steps: unknown[]
        nextBestAction: { kind: string } | null
        manifest: { aiDraftUsed: boolean; approvedByUser: boolean } | null
      }
      assert.equal(wfEnabledState.enabled, true)
      assert.equal(wfEnabledState.steps.length, 7)
      assert.equal(wfEnabledState.manifest?.aiDraftUsed, true)
      assert.equal(wfEnabledState.manifest?.approvedByUser, false)
      assert.equal(wfEnabledState.nextBestAction?.kind, 'review_manifest')

      // Approve Manifest in Demo Mode
      const wfApproveRes = await fetch(`${baseUrl}/api/workflow/manifest/ACME-1042/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rollbackPlan: 'Redeploy v2026.12.10 on orders-api',
        }),
      })
      assert.equal(wfApproveRes.status, 200)
      const wfApprovedJson = (await wfApproveRes.json()) as {
        ok: boolean
        manifest: { approvedByUser: boolean }
        state: { nextBestAction: { kind: string } | null }
      }
      assert.equal(wfApprovedJson.ok, true)
      assert.equal(wfApprovedJson.manifest.approvedByUser, true)
      // ACME-1042 is a Story that still has open sub-task ACME-1051, so subtask_gate blocks direct handoff
      assert.equal(wfApprovedJson.state.nextBestAction?.kind, 'handoff_qc')
      const usPreviewRes = await fetch(`${baseUrl}/api/workflow/actions/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ issueKey: 'ACME-1042', actionKind: 'handoff_qc' }),
      })
      assert.equal(usPreviewRes.status, 200)
      const usPreviewJson = (await usPreviewRes.json()) as {
        canExecute: boolean
        subtaskGate: { remainingSubtasks: Array<{ key: string }> } | null
      }
      assert.equal(usPreviewJson.canExecute, false)
      assert.ok(usPreviewJson.subtaskGate?.remainingSubtasks.some((s) => s.key === 'ACME-1051'))

      // Scenario: ACME-1054 (To Do Story without branch) -> start_task
      const startTaskState = (await (await fetch(`${baseUrl}/api/workflow/task-state/ACME-1054`)).json()) as {
        nextBestAction: { kind: string } | null
      }
      assert.equal(startTaskState.nextBestAction?.kind, 'start_task')
      const startTaskExec = (await (
        await fetch(`${baseUrl}/api/workflow/actions/start-task`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ issueKey: 'ACME-1054', createBranches: true }),
        })
      ).json()) as { ok: boolean; steps: Array<{ id: string; status: string }> }
      assert.equal(startTaskExec.ok, true)

      // Scenario: ACME-1051 (last open Sub-task of ACME-1042) -> Partial Success simulation & Retry recovery!
      const subPreviewRes = await fetch(`${baseUrl}/api/workflow/actions/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ issueKey: 'ACME-1051' }),
      })
      assert.equal(subPreviewRes.status, 200)
      const subPreviewJson = (await subPreviewRes.json()) as {
        actionKind: string
        canCombineParentHandoff: boolean
        commentPreview: string
      }
      assert.equal(subPreviewJson.actionKind, 'complete_subtask_and_handoff_us')
      assert.equal(subPreviewJson.canCombineParentHandoff, true)
      assert.match(subPreviewJson.commentPreview, /\[QC Handoff 6\.4\] ACME-1042/)

      const partialExec = (await (
        await fetch(`${baseUrl}/api/workflow/actions/complete-subtask`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            issueKey: 'ACME-1051',
            alsoHandoffParentStory: true,
            simulatePartialFailure: true,
          }),
        })
      ).json()) as {
        ok: boolean
        partialSuccess: boolean
        steps: Array<{ id: string; status: string; retryable: boolean }>
      }
      assert.equal(partialExec.ok, false)
      assert.equal(partialExec.partialSuccess, true)
      assert.equal(partialExec.steps.find((s) => s.id === 'transition_subtask_done')?.status, 'done')
      assert.equal(partialExec.steps.find((s) => s.id === 'transition_story_review')?.retryable, true)

      const retryExec = (await (
        await fetch(`${baseUrl}/api/workflow/actions/complete-subtask`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            issueKey: 'ACME-1051',
            alsoHandoffParentStory: true,
            skipStepIds: ['transition_subtask_done'],
          }),
        })
      ).json()) as { ok: boolean; steps: Array<{ id: string; status: string }> }
      assert.equal(retryExec.ok, true)
      assert.equal(retryExec.steps.find((s) => s.id === 'transition_subtask_done')?.status, 'skipped')
      assert.equal(retryExec.steps.find((s) => s.id === 'transition_story_review')?.status, 'done')

      // Check contaminated ACME-1048 (including Pre-Staging Gatekeeper block), then rebuild-v2 -> clean!
      const contaminatedState = (await (await fetch(`${baseUrl}/api/workflow/task-state/ACME-1048`)).json()) as {
        nextBestAction: { kind: string } | null
        reopen: { reopenDetected: boolean }
      }
      assert.equal(contaminatedState.nextBestAction?.kind, 'rebuild_v2')
      assert.equal(contaminatedState.reopen.reopenDetected, true)

      const contaminatedGateRes = await fetch(`${baseUrl}/api/gitlab/pre-staging-gate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repoId: 'be', branchName: 'fix/ACME-1048-decimal-rounding', expectedIssueKey: 'ACME-1048' }),
      })
      assert.equal(contaminatedGateRes.status, 200)
      const contaminatedGateJson = (await contaminatedGateRes.json()) as { blocked: boolean; recommendedAction: string }
      assert.equal(contaminatedGateJson.blocked, true)
      assert.equal(contaminatedGateJson.recommendedAction, 'rebuild_v2')

      const rebuildV2Res = await fetch(`${baseUrl}/api/git-guard/rebuild-v2`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repoId: 'be', sourceBranch: 'fix/ACME-1048-decimal-rounding' }),
      })
      assert.equal(rebuildV2Res.status, 200)
      const rebuildV2Json = (await rebuildV2Res.json()) as { status: string; v2Branch: string }
      assert.equal(rebuildV2Json.status, 'rebuilt_clean')
      assert.equal(rebuildV2Json.v2Branch, 'fix/ACME-1048-decimal-rounding-v2')

      const tagsRes = await fetch(`${baseUrl}/api/git-guard/tags?repoId=be`)
      assert.equal(tagsRes.status, 200)
      const tagsJson = (await tagsRes.json()) as { latestQcTag: string; previousStableProdTag: string }
      assert.equal(tagsJson.latestQcTag, 'qc-v1.4.2')
      assert.equal(tagsJson.previousStableProdTag, 'v2026.12.10')

      const conflictRes = await fetch(`${baseUrl}/api/git-guard/conflict-branch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repoId: 'be', sourceBranch: 'feat/ACME-1042-inventory-receipt' }),
      })
      assert.equal(conflictRes.status, 200)
      const conflictJson = (await conflictRes.json()) as { conflictBranch: string }
      assert.equal(conflictJson.conflictBranch, 'feat/ACME-1042-inventory-receipt-develop')

      const auditRes = await fetch(`${baseUrl}/api/git-guard/audit-staging`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repoId: 'be', branchName: 'feat/ACME-1042-inventory-receipt', expectedIssueKey: 'ACME-1042' }),
      })
      assert.equal(auditRes.status, 200)
      const auditJson = (await auditRes.json()) as { clean: boolean }
      assert.equal(auditJson.clean, true)

      const resetRes = await fetch(`${baseUrl}/api/workflow/policy/reset`, { method: 'POST' })
      assert.equal(resetRes.status, 200)

      // Phase 3 Demo: Setup GitLab Host-Origin Guard, MR 5.6 preview/create/revert, Pre-Staging Gatekeeper & promote-staging
      const gitlabHostGuardRes = await fetch(`${baseUrl}/api/setup/gitlab/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseUrl: 'https://other-host.attacker.local' }),
      })
      assert.equal(gitlabHostGuardRes.status, 400)

      const gitlabTestOkRes = await fetch(`${baseUrl}/api/setup/gitlab/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseUrl: 'https://gitlab.example.com' }),
      })
      assert.equal(gitlabTestOkRes.status, 200)

      const cleanGateRes = await fetch(`${baseUrl}/api/gitlab/pre-staging-gate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repoId: 'be', branchName: 'fix/ACME-1048-decimal-rounding-v2', expectedIssueKey: 'ACME-1048' }),
      })
      assert.equal(cleanGateRes.status, 200)
      const cleanGateJson = (await cleanGateRes.json()) as { blocked: boolean; recommendedAction: string }
      assert.equal(cleanGateJson.blocked, false)
      assert.equal(cleanGateJson.recommendedAction, 'create_staging_mr')

      const mrPreviewRes = await fetch(`${baseUrl}/api/gitlab/mr/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ issueKey: 'ACME-1042', targetKind: 'staging', repoId: 'be' }),
      })
      assert.equal(mrPreviewRes.status, 200)
      const mrPreviewJson = (await mrPreviewRes.json()) as { mrPreview?: { title: string; targetBranch: string } }
      assert.equal(mrPreviewJson.mrPreview?.targetBranch, 'staging')
      assert.match(mrPreviewJson.mrPreview?.title ?? '', /ACME-1042/)

      const createMrRes = await fetch(`${baseUrl}/api/gitlab/mr`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ issueKey: 'ACME-1042', repoId: 'be', targetKind: 'staging' }),
      })
      assert.equal(createMrRes.status, 200)
      const createMrJson = (await createMrRes.json()) as { ok: boolean; mr: { iid: number; targetBranch: string } }
      assert.equal(createMrJson.ok, true)
      assert.equal(createMrJson.mr.iid, 109)

      const promotePartialRes = await fetch(`${baseUrl}/api/workflow/actions/promote-staging`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ issueKey: 'ACME-1042', tagName: 'qc-v1.4.3', repoIds: ['be'], simulatePartialFailure: true }),
      })
      assert.equal(promotePartialRes.status, 200)
      const promotePartialJson = (await promotePartialRes.json()) as {
        partialSuccess: boolean
        steps: Array<{ id: string; status: string }>
      }
      assert.equal(promotePartialJson.partialSuccess, true)
      assert.equal(promotePartialJson.steps.find((s) => s.id === 'create_qc_tag')?.status, 'done')
      assert.equal(promotePartialJson.steps.find((s) => s.id === 'transition_story_on_staging')?.status, 'failed')

      const promoteRetryRes = await fetch(`${baseUrl}/api/workflow/actions/promote-staging`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          issueKey: 'ACME-1042',
          tagName: 'qc-v1.4.3',
          repoIds: ['be'],
          skipStepIds: ['create_qc_tag'],
        }),
      })
      assert.equal(promoteRetryRes.status, 200)
      const promoteRetryJson = (await promoteRetryRes.json()) as { ok: boolean; qcTag: string; steps: Array<{ id: string; status: string }> }
      assert.equal(promoteRetryJson.ok, true)
      assert.equal(promoteRetryJson.qcTag, 'qc-v1.4.3')
      assert.equal(promoteRetryJson.steps.find((s) => s.id === 'create_qc_tag')?.status, 'skipped')
      assert.equal(promoteRetryJson.steps.find((s) => s.id === 'transition_story_on_staging')?.status, 'done')

      // Phase 4 Demo: Release Readiness, Inline DoR patch, Bulk Build Subtasks (Dedupe + Partial Success Retry) & PROD Deploy Pack
      const readinessRes = await fetch(`${baseUrl}/api/release/readiness`)
      assert.equal(readinessRes.status, 200)
      const readinessJson = (await readinessRes.json()) as {
        readyForProd: Array<{ issueKey: string; dor: { status: string } }>
        onStagingWatch: Array<{ issueKey: string }>
        services: Array<{ serviceName: string; dor: { status: string } }>
      }
      assert.equal(readinessJson.readyForProd.some((s) => s.issueKey === 'ACME-1042' && s.dor.status === 'ready'), true)
      assert.equal(readinessJson.readyForProd.some((s) => s.issueKey === 'ACME-1055' && s.dor.status === 'blocked'), true)
      assert.equal(readinessJson.onStagingWatch.some((s) => s.issueKey === 'ACME-1048'), true)
      assert.equal(
        readinessJson.services.find((s) => s.serviceName === 'acme-billing-worker')?.dor.status,
        'blocked',
      )

      const patchDorRes = await fetch(`${baseUrl}/api/release/manifest/ACME-1055`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          migration: { rollbackSteps: 'DROP TABLE IF EXISTS billing_ledger_sync;' },
        }),
      })
      assert.equal(patchDorRes.status, 200)
      const patchDorJson = (await patchDorRes.json()) as {
        ok: boolean
        readiness: { services: Array<{ serviceName: string; dor: { status: string } }> }
      }
      assert.equal(patchDorJson.ok, true)
      assert.equal(
        patchDorJson.readiness.services.find((s) => s.serviceName === 'acme-billing-worker')?.dor.status,
        'ready',
      )

      const buildPreviewRes = await fetch(`${baseUrl}/api/release/build-subtasks/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parentIssueKey: 'ACME-1100' }),
      })
      assert.equal(buildPreviewRes.status, 200)
      const buildPreviewJson = (await buildPreviewRes.json()) as {
        items: Array<{ serviceName: string; alreadyExists: boolean; existingKey: string | null }>
      }
      assert.equal(
        buildPreviewJson.items.find((i) => i.serviceName === 'acme-admin-web')?.alreadyExists,
        true,
      )

      // Test Partial Success + Retry on ACME-1199
      const partialBuildRes = await fetch(`${baseUrl}/api/release/build-subtasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parentIssueKey: 'ACME-1199' }),
      })
      assert.equal(partialBuildRes.status, 200)
      const partialBuildJson = (await partialBuildRes.json()) as {
        partialSuccess: boolean
        createdCount: number
        failedCount: number
        items: Array<{ serviceName: string; status: string; retryable: boolean }>
      }
      assert.equal(partialBuildJson.partialSuccess, true)
      assert.equal(partialBuildJson.failedCount, 1)
      const failedServices = partialBuildJson.items.filter((i) => i.status === 'failed').map((i) => i.serviceName)
      assert.equal(failedServices.length, 1)

      // Normal create on ACME-1100 skips acme-admin-web and creates remaining cleanly
      const execBuildRes = await fetch(`${baseUrl}/api/release/build-subtasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ parentIssueKey: 'ACME-1100' }),
      })
      assert.equal(execBuildRes.status, 200)
      const execBuildJson = (await execBuildRes.json()) as {
        ok: boolean
        skippedCount: number
        createdCount: number
      }
      assert.equal(execBuildJson.ok, true)
      assert.equal(execBuildJson.skippedCount, 1)
      assert.equal(execBuildJson.createdCount >= 2, true)

      const prodPackRes = await fetch(`${baseUrl}/api/release/prod-deploy-pack`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ releaseTitle: '[PROD Deploy] Sprint 42 Demo', publishToIssueKey: 'ACME-1100' }),
      })
      assert.equal(prodPackRes.status, 200)
      const prodPackJson = (await prodPackRes.json()) as { ok: boolean; markdown: string; publishedIssueKey: string | null }
      assert.equal(prodPackJson.ok, true)
      assert.equal(prodPackJson.publishedIssueKey, 'ACME-1100')
      assert.match(prodPackJson.markdown, /\[PROD Deploy\] Sprint 42 Demo/)
      assert.match(prodPackJson.markdown, /acme-billing-worker/)

      // Phase 5 Demo: Hotfix Command Mode, STG Freeze Live Sync + Override, 3-Way Backport, Rollback Card, Follow-up & Post-Mortem
      const hotfixOverviewRes = await fetch(`${baseUrl}/api/hotfix/overview`)
      assert.equal(hotfixOverviewRes.status, 200)
      const hotfixOverviewJson = (await hotfixOverviewRes.json()) as {
        effectiveStgFreeze: { active: boolean; source: string; activeHotfixKeys: string[] }
        activeHotfixes: Array<{ issueKey: string; sla: { status: string } }>
        rollbackCandidates: Array<{ issueKey: string }>
      }
      assert.equal(hotfixOverviewJson.effectiveStgFreeze.active, true)
      assert.equal(hotfixOverviewJson.effectiveStgFreeze.source, 'jira_live_sync')
      assert.equal(hotfixOverviewJson.effectiveStgFreeze.activeHotfixKeys.includes('ACME-1099'), true)
      assert.equal(hotfixOverviewJson.activeHotfixes.some((h) => h.issueKey === 'ACME-1099'), true)

      const unfreezeRes = await fetch(`${baseUrl}/api/hotfix/freeze-override`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ manualUnfreezeOverride: true, reason: 'Isolated checkout service' }),
      })
      assert.equal(unfreezeRes.status, 200)
      const unfreezeJson = (await unfreezeRes.json()) as { effectiveStgFreeze: { active: boolean; overriddenOff: boolean } }
      assert.equal(unfreezeJson.effectiveStgFreeze.active, false)
      assert.equal(unfreezeJson.effectiveStgFreeze.overriddenOff, true)

      const startMissingRes = await fetch(`${baseUrl}/api/hotfix/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ issueKey: 'ACME-1099', severity: 'critical', hotfixMeta: { reason: 'Only reason' } }),
      })
      assert.equal(startMissingRes.status, 400)

      const backportInspectRes = await fetch(`${baseUrl}/api/hotfix/backport/inspect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repoId: 'be', issueKey: 'ACME-1099' }),
      })
      assert.equal(backportInspectRes.status, 200)
      const backportInspectJson = (await backportInspectRes.json()) as {
        complete3Way: boolean
        branches: Array<{ key: string; merged: boolean }>
      }
      assert.equal(backportInspectJson.complete3Way, false)
      assert.equal(backportInspectJson.branches.find((b) => b.key === 'production')?.merged, true)
      assert.equal(backportInspectJson.branches.find((b) => b.key === 'staging')?.merged, false)

      const backportMrRes = await fetch(`${baseUrl}/api/hotfix/backport/mr`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repoId: 'be', issueKey: 'ACME-1099', sourceBranch: 'hotfix/ACME-1099-null-guard', targetBranchKey: 'staging' }),
      })
      assert.equal(backportMrRes.status, 200)
      const backportMrJson = (await backportMrRes.json()) as { ok: boolean; mr: { iid: number } }
      assert.equal(backportMrJson.ok, true)
      assert.ok(backportMrJson.mr.iid >= 120)

      const rollbackRes = await fetch(`${baseUrl}/api/hotfix/rollback-card/ACME-1042`)
      assert.equal(rollbackRes.status, 200)
      const rollbackJson = (await rollbackRes.json()) as {
        servicesOrderedForRollback: Array<{ serviceName: string }>
        markdown: string
      }
      assert.equal(rollbackJson.servicesOrderedForRollback[0]?.serviceName, 'acme-admin-web')
      assert.match(rollbackJson.markdown, /\[EMERGENCY ROLLBACK\] ACME-1042/)

      const followupRes = await fetch(`${baseUrl}/api/hotfix/followup-ticket`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hotfixIssueKey: 'ACME-1099', summary: 'Add integration test for zero-tax receipts', description: 'Prevent regression' }),
      })
      assert.equal(followupRes.status, 200)
      const followupJson = (await followupRes.json()) as { ok: boolean; createdKey: string }
      assert.equal(followupJson.ok, true)
      assert.equal(followupJson.createdKey, 'ACME-1120')

      const postMortemRes = await fetch(`${baseUrl}/api/hotfix/post-mortem`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hotfixIssueKey: 'ACME-1099', summary: 'Checkout null guard', followupIssueKey: 'ACME-1120' }),
      })
      assert.equal(postMortemRes.status, 200)
      const postMortemJson = (await postMortemRes.json()) as { ok: boolean; noteId: string; markdown: string }
      assert.equal(postMortemJson.ok, true)
      assert.ok(postMortemJson.noteId)
      assert.match(postMortemJson.markdown, /ACME-1120/)

      // Diverged Develop Demo: 2-MR (Draft staging), Pre-Undraft Audit, Undraft & replace with -staging
      const depCheckRes = await fetch(`${baseUrl}/api/git-guard/check-dependency`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repoId: 'be' }),
      })
      assert.equal(depCheckRes.status, 200)

      const dualMrRes = await fetch(`${baseUrl}/api/gitlab/mr/dual`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ issueKey: 'ACME-1042', repoId: 'be', dependsOnIssueKey: 'ACME-1040' }),
      })
      assert.equal(dualMrRes.status, 200)
      const dualMrJson = (await dualMrRes.json()) as {
        ok: boolean
        devBranch: string
        devMr: { iid: number; draft: boolean }
        stagingMr: { iid: number; draft: boolean; title: string }
      }
      assert.equal(dualMrJson.ok, true)
      assert.equal(dualMrJson.devBranch, 'feature/ACME-1042-inventory-receipt-dev')
      assert.equal(dualMrJson.devMr.draft, false)
      assert.equal(dualMrJson.stagingMr.draft, true)
      assert.match(dualMrJson.stagingMr.title, /^Draft: /)

      const undraftRes = await fetch(`${baseUrl}/api/gitlab/mr/undraft`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ issueKey: 'ACME-1042', repoId: 'be', mrIid: 202 }),
      })
      assert.equal(undraftRes.status, 200)
      const undraftJson = (await undraftRes.json()) as { ok: boolean; mr: { draft: boolean; title: string }; audit: { readyToUndraft: boolean } }
      assert.equal(undraftJson.ok, true)
      assert.equal(undraftJson.mr.draft, false)
      assert.equal(undraftJson.mr.title.startsWith('Draft:'), false)
      assert.equal(undraftJson.audit.readyToUndraft, true)

      const replaceRes = await fetch(`${baseUrl}/api/gitlab/mr/replace-staging`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          issueKey: 'ACME-1042',
          repoId: 'be',
          stagingConflictBranch: 'feature/ACME-1042-inventory-receipt-staging',
          oldMrIid: 202,
        }),
      })
      assert.equal(replaceRes.status, 200)
      const replaceJson = (await replaceRes.json()) as { ok: boolean; newMr: { iid: number; draft: boolean }; closedOldMr: { state: string } }
      assert.equal(replaceJson.ok, true)
      assert.equal(replaceJson.newMr.draft, true)
      assert.equal(replaceJson.closedOldMr.state, 'closed')

      const bundleRes = await fetch(`${baseUrl}/api/task-pack/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          issue: { key: 'ACME-1040', summary: 'Batch receipt US', issueType: 'Story' },
          includedSubtasks: [
            { key: 'ACME-1041', summary: 'API part', issueType: 'Sub-task', status: 'To Do' },
            { key: 'ACME-1042', summary: 'FE part', issueType: 'Sub-task', status: 'In Progress' },
          ],
          folderKey: 'ACME-1040',
          confluenceDocs: [],
          figmaUrls: [],
          selectedRepos: [],
          dryRun: true,
        }),
      })
      assert.equal(bundleRes.status, 200)
      const bundleJson = (await bundleRes.json()) as { specMarkdown: string; kickoffMarkdown: string }
      assert.match(bundleJson.specMarkdown, /## Sub-task đi kèm \(2\)/)
      assert.match(bundleJson.kickoffMarkdown, /## Sub-task trong gói triển khai \(2\)/)

      const batchRes = await fetch(`${baseUrl}/api/task-pack/generate-batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          parentIssue: { key: 'ACME-1040', summary: 'Batch receipt US' },
          subtasks: [
            { key: 'ACME-1041', summary: 'API part' },
            { key: 'BAD', summary: 'Invalid' },
          ],
        }),
      })
      assert.equal(batchRes.status, 200)
      const batchJson = (await batchRes.json()) as {
        total: number
        succeededCount: number
        failedCount: number
        results: Array<{ issueKey: string; ok: boolean }>
      }
      assert.equal(batchJson.total, 2)
      assert.equal(batchJson.succeededCount, 1)
      assert.equal(batchJson.failedCount, 1)
      assert.equal(batchJson.results[0]?.ok, true)
      assert.equal(batchJson.results[1]?.ok, false)

      // v1.3.2 Live Task Radar Demo endpoints
      const radarRes = await fetch(`${baseUrl}/api/pipeline/radar`)
      assert.equal(radarRes.status, 200)
      const radarJson = (await radarRes.json()) as {
        activeCount: number
        doneCleanupCount: number
        needsActionCount: number
        rows: Array<{ issueKey: string; flags: string[]; bucket: string; repos: unknown[] }>
      }
      assert.equal(radarJson.activeCount, 5)
      assert.equal(radarJson.doneCleanupCount, 1)
      assert.equal(radarJson.needsActionCount, 5)
      assert.ok(radarJson.rows.some((r) => r.issueKey === 'ACME-2041' && r.flags.includes('dev_drift')))
      assert.ok(radarJson.rows.some((r) => r.issueKey === 'ACME-2042' && r.flags.includes('missing_code_risk')))
      assert.ok(radarJson.rows.some((r) => r.issueKey === 'ACME-2043' && r.flags.includes('ai_proof_missing')))
      assert.ok(radarJson.rows.some((r) => r.issueKey === 'ACME-2044' && r.flags.includes('draft_stale')))
      assert.ok(radarJson.rows.some((r) => r.issueKey === 'ACME-2045' && r.repos.length === 2 && r.flags.includes('staging_conflict')))
      assert.ok(radarJson.rows.some((r) => r.issueKey === 'ACME-2046' && r.bucket === 'done_cleanup'))

      const radarRefreshRes = await fetch(`${baseUrl}/api/pipeline/tasks/ACME-2041/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fetch: false }),
      })
      assert.equal(radarRefreshRes.status, 200)

      // Wave 4A Google Ecosystem Bridge Demo endpoints & Cross-Provider Barrier
      const blockedBeforeSwitch = await fetch(`${baseUrl}/api/google-bridge/backlog`)
      assert.equal(blockedBeforeSwitch.status, 403)
      const googleBlockedJson = (await blockedBeforeSwitch.json()) as { code: string }
      assert.equal(googleBlockedJson.code, 'CROSS_PROVIDER_SYNC_BLOCKED')

      await fetch(`${baseUrl}/api/workspace-providers/current`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'google_workspace' }),
      })
      await fetch(`${baseUrl}/api/google-bridge/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      })

      const gBacklogRes = await fetch(`${baseUrl}/api/google-bridge/backlog`)
      assert.equal(gBacklogRes.status, 200)
      const gBacklogJson = (await gBacklogRes.json()) as {
        spreadsheetId: string
        totalCount: number
        dorFailedCount: number
        tasks: Array<{ taskId: string; dor: { dorPassed: boolean; extracted: { agentMode: string | null } } }>
      }
      assert.equal(gBacklogJson.spreadsheetId, 'demo-backlog-sheet-id')
      assert.equal(gBacklogJson.totalCount, 4)
      assert.equal(gBacklogJson.dorFailedCount, 1)
      assert.equal(gBacklogJson.tasks.find((t) => t.taskId === 'ACME-001')?.dor.extracted.agentMode, 'auto-safe')
      assert.equal(gBacklogJson.tasks.find((t) => t.taskId === 'ACME-003')?.dor.dorPassed, false)

      const jiraOriginBlocked = await fetch(`${baseUrl}/api/google-bridge/tasks/ACME-001/sync-result`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dryRun: true, status: 'Done', originKind: 'jira' }),
      })
      assert.equal(jiraOriginBlocked.status, 403)

      const drySyncRes = await fetch(`${baseUrl}/api/google-bridge/tasks/ACME-004/sync-result`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dryRun: true,
          status: 'Done',
          acNotes: '=SUM(1,2) Authorization: Bearer demo_fake_bearer_token_987654321',
        }),
      })
      assert.equal(drySyncRes.status, 200)
      const drySyncJson = (await drySyncRes.json()) as {
        redactedCount: number
        cellDiffs: Array<{ field: string; nextValue: string }>
      }
      assert.ok(drySyncJson.redactedCount >= 1)
      const acDiff = drySyncJson.cellDiffs.find((c) => c.field === 'acNotes')
      assert.equal(acDiff?.nextValue.startsWith("'="), true)
      assert.equal(acDiff?.nextValue.includes('demo_fake_bearer_token_987654321'), false)

      // v1.5.0 Antigravity MCP Bridge & Agent Loop Demo endpoints
      const mcpCfgRes = await fetch(`${baseUrl}/api/mcp/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true }),
      })
      assert.equal(mcpCfgRes.status, 200)
      const mcpReadyRes = await fetch(`${baseUrl}/api/mcp/tasks/ready`)
      assert.equal(mcpReadyRes.status, 200)
      const mcpReadyJson = (await mcpReadyRes.json()) as {
        readyCount: number
        autoSafeReadyCount: number
        tasks: Array<{ taskId: string; dispatchEligibility: string }>
      }
      assert.equal(mcpReadyJson.readyCount, 3)
      assert.equal(mcpReadyJson.autoSafeReadyCount, 1)
      assert.equal(mcpReadyJson.tasks.find((t) => t.taskId === 'ACME-001')?.dispatchEligibility, 'auto_safe_ready')
      assert.equal(mcpReadyJson.tasks.find((t) => t.taskId === 'ACME-003')?.dispatchEligibility, 'dor_blocked')

      const mcpDorFail = await fetch(`${baseUrl}/api/mcp/worktrees/prepare`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId: 'ACME-003' }),
      })
      assert.equal(mcpDorFail.status, 400)

      const mcpNotesRes = await fetch(`${baseUrl}/api/mcp/notes/search`)
      assert.equal(mcpNotesRes.status, 200)
      const mcpLessonsRes = await fetch(`${baseUrl}/api/mcp/lessons/pending`)
      assert.equal(mcpLessonsRes.status, 200)
      const mcpLessonsJson = (await mcpLessonsRes.json()) as { lessons: Array<{ id: string }> }
      assert.equal(mcpLessonsJson.lessons.length, 2)

      const mcpSnippetRes = await fetch(`${baseUrl}/api/mcp/client-config-snippet`)
      assert.equal(mcpSnippetRes.status, 200)
      const mcpSnippetJson = (await mcpSnippetRes.json()) as { mcpServersJson: string }
      assert.match(mcpSnippetJson.mcpServersJson, /"dev-orchestrator"/)
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()))
      })
    }
  })
})
