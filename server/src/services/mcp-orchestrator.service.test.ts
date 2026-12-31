import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { evaluateGoogleTaskDoR } from '../utils/google-task-dor'
import { writeTextAtomic } from '../utils/json-file'
import {
  McpOrchestratorService,
  setMcpOrchestratorFileForTests,
} from './mcp-orchestrator.service'
import type { NoteView } from './notes.service'

function gitSync(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function makeNote(partial: Partial<NoteView> & { id: string; title: string; sensitive?: boolean }): NoteView {
  const now = '2026-12-30T00:00:00.000Z'
  return {
    body: '',
    category: 'tech',
    status: 'todo',
    scope: 'playbook',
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
    targetDate: '2026-12-30',
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    loggedToWorklog: false,
    queuedForWorklog: false,
    sortOrder: 0,
    archived: false,
    gitContext: null,
    debugRecipe: null,
    secretWarnings: [],
    sensitiveRedacted: false,
    mdRelativePath: null,
    overdueDays: 0,
    displaySeconds: 0,
    running: false,
    ...partial,
  }
}

describe('mcp-orchestrator.service (DO-029..039)', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    setMcpOrchestratorFileForTests(null)
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  function setupWorkspace() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-orch-'))
    tempDirs.push(root)
    const homeDir = path.join(root, 'home')
    const tasksRoot = path.join(root, '.ai', 'tasks')
    const repoDir = path.join(root, 'demo-repo')
    fs.mkdirSync(path.join(homeDir, 'data'), { recursive: true })
    fs.mkdirSync(tasksRoot, { recursive: true })
    fs.mkdirSync(repoDir, { recursive: true })

    gitSync(repoDir, ['init'])
    gitSync(repoDir, ['config', 'user.email', 'test@example.com'])
    gitSync(repoDir, ['config', 'user.name', 'Test User'])
    fs.writeFileSync(path.join(repoDir, 'index.ts'), 'export const ok = true\n', 'utf8')
    gitSync(repoDir, ['add', 'index.ts'])
    gitSync(repoDir, ['commit', '-m', 'init'])

    setMcpOrchestratorFileForTests(path.join(homeDir, 'data', 'mcp-orchestrator.json'))
    return { root, homeDir, tasksRoot, repoDir }
  }

  it('chặn prepareWorktreeForTask khi DoR chưa đạt, phân biệt auto-safe vs supervised', async () => {
    const { homeDir, tasksRoot, repoDir } = setupWorkspace()
    const svc = new McpOrchestratorService({
      homeDirOverride: homeDir,
      tasksRootOverride: tasksRoot,
      reposOverride: [{ id: 'be', name: 'demo-repo', path: repoDir, matchKeywords: [] }],
      getBinding: () => ({
        workspaceRootHash: 'test-hash',
        provider: 'google_workspace',
        updatedAt: '2026-12-30T00:00:00.000Z',
      }),
      listGoogleBacklog: async () => ({
        spreadsheetId: 'demo-backlog-sheet-id',
        sheetTabName: 'Backlog',
        cached: false,
        fetchedAt: '2026-12-30T00:00:00.000Z',
        totalCount: 3,
        readyCount: 3,
        testingCount: 0,
        dorFailedCount: 1,
        tasks: [
          {
            rowNumber: 2,
            taskId: 'ACME-001',
            title: 'Auto safe task',
            status: 'Ready',
            priorityScore: 90,
            branchPrTag: '',
            acNotes: '',
            docSectionRef: '',
            originKind: 'google_workspace',
            dor: evaluateGoogleTaskDoR({
              taskId: 'ACME-001',
              title: 'Auto safe task',
              status: 'Ready',
              acNotes:
                '[Goal] Optimize index\n[Non-Scope] No schema change\n[Files] server/src/a.ts\n[AC] Passes under 5ms',
              dorFields: { agentMode: 'auto-safe' },
            }),
          },
          {
            rowNumber: 3,
            taskId: 'ACME-002',
            title: 'Supervised task',
            status: 'Ready',
            priorityScore: 80,
            branchPrTag: '',
            acNotes: '',
            docSectionRef: '',
            originKind: 'google_workspace',
            dor: evaluateGoogleTaskDoR({
              taskId: 'ACME-002',
              title: 'Supervised task',
              status: 'Ready',
              acNotes:
                '[Goal] Filter labels\n[Non-Scope] No API change\n[Files] client/src/a.tsx\n[AC] Filter clears smoothly',
              dorFields: { agentMode: 'supervised' },
            }),
          },
          {
            rowNumber: 4,
            taskId: 'ACME-003',
            title: 'Incomplete DoR task',
            status: 'Ready',
            priorityScore: 70,
            branchPrTag: '',
            acNotes: '',
            docSectionRef: '',
            originKind: 'google_workspace',
            dor: evaluateGoogleTaskDoR({
              taskId: 'ACME-003',
              title: 'Incomplete DoR task',
              status: 'Ready',
              acNotes: '[Goal] Missing AC & files',
            }),
          },
        ],
      }),
    })

    // ACME-003 thiếu DoR -> bắt buộc chặn
    await assert.rejects(() => svc.prepareWorktreeForTask({ taskId: 'ACME-003' }), /DOR_GATE_FAILED/)

    // ACME-001 đủ 4/4 + auto-safe -> autoDispatchAllowed = true
    const wt1 = await svc.prepareWorktreeForTask({ taskId: 'ACME-001' })
    assert.equal(wt1.dispatchMode, 'auto_safe_ready')
    assert.equal(wt1.autoDispatchAllowed, true)

    // ACME-002 đủ 4/4 + supervised -> luôn chờ 1-Click Dispatch
    const wt2 = await svc.prepareWorktreeForTask({ taskId: 'ACME-002' })
    assert.equal(wt2.dispatchMode, 'supervised_1click_only')
    assert.equal(wt2.autoDispatchAllowed, false)
  })

  it('searchPlaybookNotesSafe loại bỏ 100% note sensitive/secretWarnings/leader_private', async () => {
    const { homeDir, tasksRoot, repoDir } = setupWorkspace()
    const svc = new McpOrchestratorService({
      homeDirOverride: homeDir,
      tasksRootOverride: tasksRoot,
      reposOverride: [{ id: 'be', name: 'demo-repo', path: repoDir, matchKeywords: [] }],
      listNotes: async () => [
        makeNote({ id: 'n1', title: 'Atomic write guide', body: 'Use withFileLock + writeJsonAtomic' }),
        makeNote({
          id: 'n2',
          title: 'Secret warning note',
          body: 'Should never appear',
          secretWarnings: [{ type: 'bearer_token', label: 'Bearer', preview: 'tok…123' }],
        }),
        makeNote({
          id: 'n3',
          title: 'Sensitive redacted note',
          body: 'Should never appear',
          sensitiveRedacted: true,
        }),
        makeNote({
          id: 'n4',
          title: 'Sensitive flag note',
          body: 'Should never appear',
          sensitive: true,
        }),
        makeNote({
          id: 'n5',
          title: 'Leader private note',
          body: 'Should never appear',
          kind: 'leader_private',
        }),
      ],
    })

    const results = await svc.searchPlaybookNotesSafe('')
    assert.equal(results.length, 1)
    assert.equal(results[0]?.id, 'n1')
  })

  it('proposeLessonLearned chặn đề xuất chưa PASS/Zero-Leak, chỉ duyệt 1-click mới lưu Playbook và reportTaskResult qua Cloud Sanitizer', async () => {
    const { homeDir, tasksRoot, repoDir } = setupWorkspace()
    const createdNotes: NoteView[] = []
    const syncedInputs: unknown[] = []
    const publishedEvents: Array<{ event: string; data: unknown }> = []

    const svc = new McpOrchestratorService({
      homeDirOverride: homeDir,
      tasksRootOverride: tasksRoot,
      reposOverride: [{ id: 'be', name: 'demo-repo', path: repoDir, matchKeywords: [] }],
      getBinding: () => ({
        workspaceRootHash: 'test-hash',
        provider: 'google_workspace',
        updatedAt: '2026-12-30T00:00:00.000Z',
      }),
      listGoogleBacklog: async () => ({
        spreadsheetId: 'demo-backlog-sheet-id',
        sheetTabName: 'Backlog',
        cached: false,
        fetchedAt: '2026-12-30T00:00:00.000Z',
        totalCount: 1,
        readyCount: 1,
        testingCount: 0,
        dorFailedCount: 0,
        tasks: [
          {
            rowNumber: 2,
            taskId: 'ACME-001',
            title: 'Auto safe task',
            status: 'Ready',
            priorityScore: 90,
            branchPrTag: '',
            acNotes: '',
            docSectionRef: '',
            originKind: 'google_workspace',
            dor: evaluateGoogleTaskDoR({
              taskId: 'ACME-001',
              title: 'Auto safe task',
              status: 'Ready',
              acNotes:
                '[Goal] Safe\n[Non-Scope] None\n[Files] server/src/a.ts\n[AC] Green',
              dorFields: { agentMode: 'auto-safe' },
            }),
          },
        ],
      }),
      syncGoogleResult: async (_taskId, input) => {
        syncedInputs.push(input)
        return {
          dryRun: false,
          ok: true,
          partialSuccess: false,
          taskId: 'ACME-001',
          rowNumber: 2,
          steps: [{ id: 'sheets_update', label: 'Sheets', status: 'succeeded', detail: 'OK', retryable: false }],
          warnings: [],
          redactedCount: 1,
        }
      },
      createNote: async (input) => {
        const note = makeNote({
          id: `note-${createdNotes.length + 1}`,
          title: input.title ?? '',
          body: input.body ?? '',
          linkedIssueKey: input.linkedIssueKey ?? null,
        })
        createdNotes.push(note)
        return note
      },
      publishEvent: (event, data) => publishedEvents.push({ event, data }),
      now: () => Date.parse('2026-12-30T09:00:00.000Z'),
    })

    // 1. Reject PARTIAL, zeroLeakPassed=false, failing tests, or secret inside lesson
    await assert.rejects(
      () =>
        svc.proposeLessonLearned({
          taskId: 'ACME-001',
          title: 'Bad lesson',
          body: 'Should fail because verificationStatus is PARTIAL',
          verificationStatus: 'PARTIAL',
          testsPassed: 10,
          testsTotal: 10,
          zeroLeakPassed: true,
          commitSha: 'a1b2c3d',
        }),
      /LESSON_GATE_REJECTED/,
    )
    await assert.rejects(
      () =>
        svc.proposeLessonLearned({
          taskId: 'ACME-001',
          title: 'Bad lesson zero leak',
          body: 'Should fail because zeroLeakPassed is false',
          verificationStatus: 'PASS',
          testsPassed: 10,
          testsTotal: 10,
          zeroLeakPassed: false,
          commitSha: 'a1b2c3d',
        }),
      /LESSON_GATE_REJECTED/,
    )
    await assert.rejects(
      () =>
        svc.proposeLessonLearned({
          taskId: 'ACME-001',
          title: 'Incomplete tests',
          body: 'Should fail when testsPassed < testsTotal',
          verificationStatus: 'PASS',
          testsPassed: 9,
          testsTotal: 10,
          zeroLeakPassed: true,
          commitSha: 'a1b2c3d',
        }),
      /LESSON_GATE_REJECTED/,
    )
    await assert.rejects(
      () =>
        svc.proposeLessonLearned({
          taskId: 'ACME-001',
          title: 'Leaked token lesson',
          body: 'Use Bearer my-real-secret-token-value-12345 when testing',
          verificationStatus: 'PASS',
          testsPassed: 10,
          testsTotal: 10,
          zeroLeakPassed: true,
          commitSha: 'a1b2c3d',
        }),
      /LESSON_SECRET_BLOCKED/,
    )

    // 2. Valid lesson goes to pendingLessons ONLY (not auto-created as note!)
    const lesson = await svc.proposeLessonLearned({
      taskId: 'ACME-001',
      title: 'Atomic lock on Windows',
      body: 'Always pair withFileLock with writeJsonAtomic to prevent EBUSY race.',
      verificationStatus: 'PASS',
      testsPassed: 10,
      testsTotal: 10,
      zeroLeakPassed: true,
      commitSha: 'a1b2c3d',
    })
    assert.equal(lesson.status, 'pending')
    assert.equal(createdNotes.length, 0)

    // 3. Human 1-Click approve promotes into Playbook note
    const approved = await svc.approvePendingLesson(lesson.id)
    assert.equal(approved.lesson.status, 'approved')
    assert.equal(createdNotes.length, 1)

    // 4. reportTaskResult redacts secrets & neutralizes Formula Injection before Sheets sync
    await svc.updateConfig({ enabled: true, autoSyncReportToSheets: true })
    const reportOut = await svc.reportTaskResult({
      taskId: 'ACME-001',
      commitSha: 'a1b2c3d',
      testsPassed: 10,
      testsTotal: 10,
      zeroLeakPassed: true,
      verificationStatus: 'PASS',
      summary: '=SUM(1,2) Bearer super_secret_leak_value_123',
    })
    assert.equal(reportOut.report.sheetSyncStatus, 'synced')
    assert.equal(reportOut.report.summary.includes('super_secret_leak_value_123'), false)
    assert.equal(reportOut.report.summary.startsWith("'="), true)
    assert.equal(syncedInputs.length, 1)

    // 5. Scheduler tick: ready_for_dispatch + dor_blocked + stopScheduler cleanup
    await writeTextAtomic(path.join(tasksRoot, 'ACME-009', 'spec.md'), '# ACME-009 missing fields\n')
    const schedGood = await svc.createSchedule({
      taskId: 'ACME-001',
      scheduledAt: '2026-12-30T08:30:00.000Z',
    })
    const schedBlocked = await svc.createSchedule({
      taskId: 'ACME-009',
      scheduledAt: '2026-12-30T08:30:00.000Z',
    })
    const ticked = await svc.runSchedulerTick(Date.parse('2026-12-30T09:00:00.000Z'))
    assert.equal(ticked.find((s) => s.id === schedGood.id)?.status, 'ready_for_dispatch')
    assert.equal(ticked.find((s) => s.id === schedBlocked.id)?.status, 'dor_blocked')
    assert.ok(publishedEvents.some((ev) => ev.event === 'pipeline:artifact-ready'))

    svc.startScheduler(60_000)
    svc.stopScheduler()
  })
})
