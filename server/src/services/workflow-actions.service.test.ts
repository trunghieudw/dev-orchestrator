import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { getActiveSubmissionsCount } from '../utils/active-submissions'
import { createDefaultWorkflowPolicy } from '../utils/workflow-policy'
import type { TaskContext } from './jira.service'
import {
  buildActionDryRunPreview,
  completeSubtaskAction,
  createGitLabMrAction,
  handoffStoryToQcAction,
  promoteToStagingAction,
  startWorkflowTask,
  type WorkflowActionsDeps,
} from './workflow-actions.service'
import { getConfig, reloadConfig } from '../config'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

function makeTaskContext(overrides: Partial<TaskContext['issue']> = {}, extras: Partial<TaskContext> = {}): TaskContext {
  return {
    issue: {
      key: 'ACME-1051',
      summary: 'Receipt UI drawer',
      status: 'In Progress',
      statusCategory: 'indeterminate',
      issueType: 'Sub-task',
      subtask: true,
      priority: 'Medium',
      parentKey: 'ACME-1042',
      parentSummary: 'Batch Receipt US',
      estimate: '4h',
      updated: '2026-12-22T09:00:00.000Z',
      components: ['Admin Web'],
      url: 'https://jira.example.com/browse/ACME-1051',
      descriptionMarkdown: 'Task description',
      attachments: [],
      labels: [],
      jiraLinks: [],
      ...overrides,
    },
    parent: {
      key: 'ACME-1042',
      summary: 'Batch Receipt US',
      status: 'In Progress',
      statusCategory: 'indeterminate',
      issueType: 'Story',
      subtask: false,
      priority: 'High',
      parentKey: 'ACME-1040',
      parentSummary: 'Epic',
      estimate: '8h',
      updated: '2026-12-22T09:00:00.000Z',
      components: ['Inventory'],
      url: 'https://jira.example.com/browse/ACME-1042',
      descriptionMarkdown: 'US description',
      attachments: [],
    },
    subtasks: [],
    folderKey: 'ACME-1042',
    branchType: 'feature',
    suggestedBranch: 'feat/ACME-1051-receipt-ui-drawer',
    suggestedRepos: [],
    confluencePages: [],
    figmaUrls: [],
    warnings: [],
    ...extras,
  }
}

describe('workflow-actions.service (DO-070, DO-071)', () => {
  it('bọc withActiveSubmission + recordLocalMutation cho cả Sub-task & Parent US khi gộp đóng Sub-task cuối', async () => {
    const policy = { ...createDefaultWorkflowPolicy(), enabled: true }
    const mutations: Array<{ key: string; change: unknown }> = []
    let activeObservedDuringTransition = 0
    let invalidateCalled = false
    const postedComments: Array<{ key: string; body: string }> = []

    const parentCtx = makeTaskContext(
      { key: 'ACME-1042', summary: 'Batch Receipt US', issueType: 'Story', subtask: false, parentKey: 'ACME-1040' },
      {
        parent: null,
        subtasks: [
          { key: 'ACME-1050', summary: 'BE', status: 'Done', statusCategory: 'done', issueType: 'Sub-task', url: '' },
          { key: 'ACME-1051', summary: 'FE', status: 'In Progress', statusCategory: 'indeterminate', issueType: 'Sub-task', url: '' },
        ],
      },
    )
    const subCtx = makeTaskContext()

    const deps: Partial<WorkflowActionsDeps> = {
      readWorkflowPolicy: () => policy,
      getTaskContext: async (k) => (k === 'ACME-1042' ? parentCtx : subCtx),
      getTransitions: async () => [
        { id: '21', name: 'In Progress', toName: 'In Progress', toCategory: 'inprogress' },
        { id: '31', name: 'In Review', toName: 'In Review', toCategory: 'inprogress' },
        { id: '41', name: 'Done', toName: 'Done', toCategory: 'done' },
      ],
      transitionIssue: async () => {
        activeObservedDuringTransition = getActiveSubmissionsCount()
      },
      addComment: async (key, body) => {
        postedComments.push({ key, body })
      },
      assignIssueToUser: async () => {},
      searchAssignableUsers: async () => [{ name: 'qa.minh', key: 'qa.minh', accountId: null, displayName: 'QA Minh', emailAddress: null }],
      recordLocalMutation: (key, change) => {
        mutations.push({ key, change })
      },
      invalidateActivityCache: () => {
        invalidateCalled = true
      },
      buildHydratedManifestDraft: async () => ({
        schemaVersion: 1,
        issueKey: 'ACME-1042',
        folderKey: 'ACME-1042',
        workspaceRootHash: 'h',
        checklist: { localBuildPass: true, unitTestsPass: true, selfTestedAc: true },
        services: [{ repoId: 'be', repoName: 'orders-api', branch: 'feat/ACME-1042-api', headCommitSha: 'abcdef123456' }],
        dependencyOrder: ['be'],
        migration: { hasMigration: false, scripts: [], rollbackSteps: '' },
        configChange: { hasConfigChange: false, keys: [], note: '' },
        releaseNotesInternal: 'Add idempotent receipt API',
        releaseNotesUser: '',
        rollbackPlan: 'Redeploy v2026.12.10',
        aiDraftUsed: true,
        aiDraftWarnings: [],
        approvedByUser: true,
        approvedAt: '2026-12-22T09:00:00.000Z',
        updatedAt: '2026-12-22T09:00:00.000Z',
      }),
      readVerificationReport: () => ({
        folderKey: 'ACME-1042',
        exists: true,
        path: 'verification-report.md',
        status: 'PASS',
        updatedAt: '2026-12-22T09:10:00.000Z',
        checkedCount: 3,
        totalChecks: 3,
        sections: { build: true, test: true, runtime: true, edgeCases: true, bugsFixed: true },
        screenshots: [],
        previewMarkdown: '- [x] Receipt flow PASS',
        error: null,
      }),
      collectRuntimeSecretsList: () => ['MY_SUPER_SECRET_PAT_VALUE'],
    }

    const preview = await buildActionDryRunPreview({ issueKey: 'ACME-1051' }, deps)
    assert.equal(preview.actionKind, 'complete_subtask_and_handoff_us')
    assert.equal(preview.canCombineParentHandoff, true)
    assert.equal(preview.canExecute, true)
    assert.equal(preview.jiraTransitions.length, 2)

    const result = await completeSubtaskAction(
      {
        issueKey: 'ACME-1051',
        alsoHandoffParentStory: true,
        reviewerUsername: 'qa.minh',
      },
      deps,
    )

    assert.equal(result.ok, true)
    assert.equal(result.partialSuccess, false)
    assert.equal(activeObservedDuringTransition >= 1, true)
    assert.equal(getActiveSubmissionsCount(), 0)
    assert.equal(invalidateCalled, true)
    assert.ok(mutations.some((m) => m.key === 'ACME-1051'))
    assert.ok(mutations.some((m) => m.key === 'ACME-1042'))
    assert.equal(postedComments[0]?.key, 'ACME-1042')
    assert.match(postedComments[0]?.body ?? '', /\[QC Handoff 6\.4\] ACME-1042/)
  })

  it('Partial Success: đóng Sub-task thành công nhưng chuyển US lỗi trả partialSuccess=true & retryable=true và giải phóng activeSubmissions', async () => {
    const policy = { ...createDefaultWorkflowPolicy(), enabled: true }
    const mutations: string[] = []
    const parentCtx = makeTaskContext(
      { key: 'ACME-1042', issueType: 'Story', subtask: false },
      {
        parent: null,
        subtasks: [
          { key: 'ACME-1051', summary: 'FE', status: 'In Progress', statusCategory: 'indeterminate', issueType: 'Sub-task', url: '' },
        ],
      },
    )
    const subCtx = makeTaskContext()

    const deps: Partial<WorkflowActionsDeps> = {
      readWorkflowPolicy: () => policy,
      getTaskContext: async (k) => (k === 'ACME-1042' ? parentCtx : subCtx),
      getTransitions: async () => [
        { id: '31', name: 'In Review', toName: 'In Review', toCategory: 'inprogress' },
        { id: '41', name: 'Done', toName: 'Done', toCategory: 'done' },
      ],
      transitionIssue: async (k) => {
        if (k === 'ACME-1042') throw new Error('HTTP 400 Workflow condition failed on parent US')
      },
      addComment: async () => {},
      recordLocalMutation: (key) => {
        mutations.push(key)
      },
      invalidateActivityCache: () => {},
      buildHydratedManifestDraft: async () => null,
      readVerificationReport: () => ({
        folderKey: 'ACME-1042',
        exists: true,
        path: 'v.md',
        status: 'PASS',
        updatedAt: null,
        checkedCount: 1,
        totalChecks: 1,
        sections: { build: true, test: true, runtime: true, edgeCases: true, bugsFixed: true },
        screenshots: [],
        previewMarkdown: null,
        error: null,
      }),
      collectRuntimeSecretsList: () => [],
    }

    const res = await completeSubtaskAction(
      {
        issueKey: 'ACME-1051',
        alsoHandoffParentStory: true,
        commentOverride: '1. Branch: feat/ACME-1042\n3. Summary: test',
      },
      deps,
    )

    assert.equal(getActiveSubmissionsCount(), 0)
    assert.equal(res.ok, false)
    assert.equal(res.partialSuccess, true)
    assert.equal(res.steps.find((s) => s.id === 'transition_subtask_done')?.status, 'done')
    const failedStep = res.steps.find((s) => s.id === 'transition_story_review')
    assert.equal(failedStep?.status, 'failed')
    assert.equal(failedStep?.retryable, true)
    assert.ok(mutations.includes('ACME-1051'))

    // Retrying skipping done steps recovers cleanly when US condition is fixed
    const retryRes = await completeSubtaskAction(
      {
        issueKey: 'ACME-1051',
        alsoHandoffParentStory: true,
        commentOverride: '1. Branch: feat/ACME-1042',
        skipStepIds: ['transition_subtask_done'],
      },
      {
        ...deps,
        transitionIssue: async () => {},
      },
    )
    assert.equal(retryRes.ok, true)
    assert.equal(retryRes.steps.find((s) => s.id === 'transition_subtask_done')?.status, 'skipped')
    assert.equal(retryRes.steps.find((s) => s.id === 'transition_story_review')?.status, 'done')
  })

  it('handoffStoryToQcAction chặn khi US còn Sub-task mở hoặc Re-Open chưa verify lại; startWorkflowTask bọc activeSubmissions', async () => {
    const policy = { ...createDefaultWorkflowPolicy(), enabled: true }
    const openSubtaskUsCtx = makeTaskContext(
      { key: 'ACME-1042', status: 'In Progress', issueType: 'Story', subtask: false },
      {
        parent: null,
        subtasks: [
          { key: 'ACME-1051', summary: 'FE', status: 'In Progress', statusCategory: 'indeterminate', issueType: 'Sub-task', url: '' },
        ],
      },
    )

    await assert.rejects(
      () =>
        handoffStoryToQcAction(
          { issueKey: 'ACME-1042' },
          {
            readWorkflowPolicy: () => policy,
            getTaskContext: async () => openSubtaskUsCtx,
          },
        ),
      /100% Sub-task Done/,
    )
    assert.equal(getActiveSubmissionsCount(), 0)

    let activeDuringStart = 0
    const startRes = await startWorkflowTask(
      { issueKey: 'ACME-1051', createBranches: false },
      {
        readWorkflowPolicy: () => policy,
        getTaskContext: async () => makeTaskContext({ status: 'To Do', statusCategory: 'new' }),
        getTransitions: async () => [{ id: '21', name: 'In Progress', toName: 'In Progress', toCategory: 'inprogress' }],
        transitionIssue: async () => {
          activeDuringStart = getActiveSubmissionsCount()
        },
        recordLocalMutation: () => {},
        invalidateActivityCache: () => {},
      },
    )
    assert.equal(startRes.ok, true)
    assert.equal(activeDuringStart >= 1, true)
    assert.equal(getActiveSubmissionsCount(), 0)
  })

  it('createGitLabMrAction blocks -develop branch onto staging and enforces Pre-Staging Gatekeeper', async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-mr-action-'))
    const prevHome = process.env.DEV_ORCHESTRATOR_HOME
    try {
      fs.writeFileSync(path.join(tmpHome, '.env'), 'PORT=3456\nALLOW_SELF_SIGNED_SSL=true\n', 'utf8')
      fs.writeFileSync(
        path.join(tmpHome, 'workspace.config.json'),
        JSON.stringify({
          schemaVersion: 2,
          jiraBaseUrl: 'https://jira.example.com',
          confluenceBaseUrl: 'https://confluence.example.com',
          aiTasksRoot: path.join(tmpHome, '.ai', 'tasks'),
          defaultBaseBranch: 'origin/staging',
          repos: [{ id: 'be', name: 'orders-api', path: path.join(tmpHome, 'orders-api'), matchKeywords: ['[BE]'] }],
        }),
        'utf8',
      )
      process.env.DEV_ORCHESTRATOR_HOME = tmpHome
      reloadConfig({ homeDir: tmpHome, overrideEnv: true, migrateLegacy: false })

      const policy = { ...createDefaultWorkflowPolicy(), enabled: true }
      const repoPath = getConfig().repos[0]!.path

      await assert.rejects(
        () =>
          createGitLabMrAction(
            {
              issueKey: 'ACME-1042',
              repoId: 'be',
              targetKind: 'staging',
              sourceBranch: 'feat/ACME-1042-api-develop',
            },
            {
              readWorkflowPolicy: () => policy,
              resolveGitLabRuntimeConfig: () => ({
                configured: true,
                baseUrl: 'https://gitlab.example.com',
                pat: 'glpat-test00000000000',
                allowSelfSignedSsl: true,
                host: 'gitlab.example.com',
              }),
              getTaskContext: async () =>
                makeTaskContext({ key: 'ACME-1042', issueType: 'Story', subtask: false }),
            },
          ),
        /-develop/,
      )

      await assert.rejects(
        () =>
          createGitLabMrAction(
            {
              issueKey: 'ACME-1042',
              repoId: 'be',
              targetKind: 'staging',
              sourceBranch: 'feat/ACME-1042-api',
            },
            {
              readWorkflowPolicy: () => ({
                ...policy,
                stgFreeze: { ...policy.stgFreeze, manualOverride: true, reason: 'Freeze' },
              }),
              resolveGitLabRuntimeConfig: () => ({
                configured: true,
                baseUrl: 'https://gitlab.example.com',
                pat: 'glpat-test00000000000',
                allowSelfSignedSsl: true,
                host: 'gitlab.example.com',
              }),
              getTaskContext: async () =>
                makeTaskContext({ key: 'ACME-1042', issueType: 'Story', subtask: false }),
              evaluatePreStagingGate: async () => ({
                ready: false,
                blocked: true,
                repoPath,
                branchName: 'feat/ACME-1042-api',
                stagingRef: 'origin/staging',
                stgFreezeActive: true,
                stgFreezeReason: 'Freeze',
                pastCutoff: { isPastCutoff: false, shouldBlock: false, currentWeekday: 1, currentTimeLabel: '10:00', cutoffTimeLabel: '17:00', reason: null },
                contamination: {
                  branchName: 'feat/ACME-1042-api',
                  branchExists: true,
                  developRef: 'origin/develop',
                  stagingRef: 'origin/staging',
                  clean: true,
                  reason: 'clean',
                  suspiciousCommits: [],
                  aheadOfStagingCount: 1,
                  ownCommitCount: 1,
                  recommendedAction: 'none',
                  warnings: [],
                },
                foreignCommitsCount: 0,
                hasConflictInProgress: false,
                checks: [{ id: 'stg_freeze', label: 'STG Freeze', severity: 'fail', message: 'Freeze đang bật', blocking: true }],
                recommendedAction: 'wait_unfreeze',
              }),
            },
          ),
        /Pre-Staging Gatekeeper chặn/,
      )
    } finally {
      if (prevHome === undefined) delete process.env.DEV_ORCHESTRATOR_HOME
      else process.env.DEV_ORCHESTRATOR_HOME = prevHome
      reloadConfig({ homeDir: prevHome, overrideEnv: true, migrateLegacy: false })
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })

  it('promoteToStagingAction wraps withActiveSubmission, calls recordLocalMutation, persists qcTag & supports Partial Success retry', async () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'wf-promote-stg-'))
    const prevHome = process.env.DEV_ORCHESTRATOR_HOME
    try {
      fs.writeFileSync(path.join(tmpHome, '.env'), 'PORT=3456\nALLOW_SELF_SIGNED_SSL=true\n', 'utf8')
      fs.writeFileSync(
        path.join(tmpHome, 'workspace.config.json'),
        JSON.stringify({
          schemaVersion: 2,
          jiraBaseUrl: 'https://jira.example.com',
          confluenceBaseUrl: 'https://confluence.example.com',
          aiTasksRoot: path.join(tmpHome, '.ai', 'tasks'),
          defaultBaseBranch: 'origin/staging',
          repos: [{ id: 'be', name: 'orders-api', path: path.join(tmpHome, 'orders-api'), matchKeywords: ['[BE]'] }],
        }),
        'utf8',
      )
      process.env.DEV_ORCHESTRATOR_HOME = tmpHome
      reloadConfig({ homeDir: tmpHome, overrideEnv: true, migrateLegacy: false })

      const policy = { ...createDefaultWorkflowPolicy(), enabled: true }
      const mutations: string[] = []
      const savedTags: Array<{ key: string; tag: string }> = []
      let activeInsideTransition = 0
      let failTransition = true

      const baseDeps: Partial<WorkflowActionsDeps> = {
        readWorkflowPolicy: () => policy,
        resolveGitLabRuntimeConfig: () => ({
          configured: true,
          baseUrl: 'https://gitlab.example.com',
          pat: 'glpat-test00000000000',
          allowSelfSignedSsl: true,
          host: 'gitlab.example.com',
        }),
        resolveGitLabProjectId: async () => ({
          projectId: '101',
          pathWithNamespace: 'acme/orders-api',
          webUrl: 'https://gitlab.example.com/acme/orders-api',
          host: 'gitlab.example.com',
        }),
        createRepositoryTag: async () => ({
          name: 'qc-v1.4.3',
          targetCommitSha: 'a1b2c3d4',
          message: 'Release tag qc-v1.4.3',
          alreadyExisted: false,
        }),
        saveManifestQcTag: async (key, tag) => {
          savedTags.push({ key, tag })
          return {
            schemaVersion: 1,
            issueKey: key,
            parentKey: null,
            folderKey: key,
            workspaceRootHash: 'test-hash',
            checklist: { localBuildPass: true, unitTestsPass: true, selfTestedAc: true },
            services: [],
            dependencyOrder: ['be'],
            migration: { hasMigration: false, scripts: [], rollbackSteps: '' },
            configChange: { hasConfigChange: false, keys: [], note: '' },
            releaseNotesInternal: '',
            releaseNotesUser: '',
            rollbackPlan: 'Rollback',
            rollbackTag: 'v2026.12.10',
            qcTag: tag,
            aiDraftUsed: false,
            aiDraftWarnings: [],
            approvedByUser: true,
            approvedAt: '2026-12-22T09:00:00.000Z',
            updatedAt: '2026-12-22T09:00:00.000Z',
            exportedPath: null,
          }
        },
        getTaskContext: async () =>
          makeTaskContext({ key: 'ACME-1042', status: 'In Review', issueType: 'Story', subtask: false }, { parent: null }),
        getTransitions: async () => [{ id: '35', name: 'On Staging', toName: 'On Staging', toCategory: 'inprogress' }],
        transitionIssue: async () => {
          activeInsideTransition = getActiveSubmissionsCount()
          if (failTransition) throw new Error('Simulated transition error')
        },
        addComment: async () => {},
        recordLocalMutation: (key) => {
          mutations.push(key)
        },
        invalidateActivityCache: () => {},
        collectRuntimeSecretsList: () => [],
      }

      const partialRes = await promoteToStagingAction(
        { issueKey: 'ACME-1042', tagName: 'qc-v1.4.3', repoIds: ['be'] },
        baseDeps,
      )
      assert.equal(getActiveSubmissionsCount(), 0)
      assert.equal(activeInsideTransition >= 1, true)
      assert.equal(partialRes.partialSuccess, true)
      assert.equal(partialRes.steps.find((s) => s.id === 'create_qc_tag')?.status, 'done')
      assert.equal(partialRes.steps.find((s) => s.id === 'transition_story_on_staging')?.status, 'failed')
      assert.equal(savedTags[0]?.tag, 'qc-v1.4.3')

      failTransition = false
      const retryRes = await promoteToStagingAction(
        {
          issueKey: 'ACME-1042',
          tagName: 'qc-v1.4.3',
          repoIds: ['be'],
          skipStepIds: ['create_qc_tag'],
        },
        baseDeps,
      )
      assert.equal(retryRes.ok, true)
      assert.equal(retryRes.steps.find((s) => s.id === 'create_qc_tag')?.status, 'skipped')
      assert.equal(retryRes.steps.find((s) => s.id === 'transition_story_on_staging')?.status, 'done')
      assert.equal(mutations.includes('ACME-1042'), true)
    } finally {
      if (prevHome === undefined) delete process.env.DEV_ORCHESTRATOR_HOME
      else process.env.DEV_ORCHESTRATOR_HOME = prevHome
      reloadConfig({ homeDir: prevHome, overrideEnv: true, migrateLegacy: false })
      fs.rmSync(tmpHome, { recursive: true, force: true })
    }
  })
})
