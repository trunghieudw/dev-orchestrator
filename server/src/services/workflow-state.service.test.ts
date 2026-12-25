import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createDefaultWorkflowPolicy } from '../utils/workflow-policy'
import { resolveTaskWorkflowState, type RepoWorkflowSnapshot } from './workflow-state.service'

function makeRepo(overrides: Partial<RepoWorkflowSnapshot> = {}): RepoWorkflowSnapshot {
  return {
    repoId: 'be',
    repoName: 'orders-api',
    repoPath: '/tmp/orders-api',
    exists: true,
    expectedBranch: 'feat/ACME-1042-checkout',
    isHotfix: false,
    currentBranch: 'staging',
    branchExistsForIssue: false,
    dirty: false,
    dirtyFilesCount: 0,
    inProgress: null,
    conflictedFiles: [],
    contamination: null,
    tagScan: {
      latestQcTag: 'qc-v1.4.2',
      previousStableProdTag: 'v2026.12.10',
      qcTags: ['qc-v1.4.2'],
      prodTags: ['v2026.12.10'],
      fetched: false,
      warnings: [],
    },
    ...overrides,
  }
}

describe('workflow-state.service (WorkflowStateResolver)', () => {
  it('ẩn hoàn toàn steps/chips/nextBestAction khi policy.enabled === false', () => {
    const policy = createDefaultWorkflowPolicy()
    const state = resolveTaskWorkflowState({
      issueKey: 'ACME-1042',
      folderKey: 'ACME-1042',
      policy,
      repos: [makeRepo()],
      verification: { exists: false, status: null, checkedCount: 0, totalChecks: 0 },
      manifest: null,
    })
    assert.equal(state.enabled, false)
    assert.equal(state.steps.length, 0)
    assert.equal(state.chips.length, 0)
    assert.equal(state.nextBestAction, null)
  })

  it('ưu tiên đúng Next Best Action theo thứ tự conflict -> nhiễm develop -> tạo nhánh -> duyệt manifest -> verify -> sẵn sàng Staging', () => {
    const policy = { ...createDefaultWorkflowPolicy(), enabled: true }

    // 1. Active merge/cherry-pick conflict wins top priority
    const conflictState = resolveTaskWorkflowState({
      issueKey: 'ACME-1042',
      folderKey: 'ACME-1042',
      policy,
      repos: [makeRepo({ branchExistsForIssue: true, inProgress: 'merge', conflictedFiles: ['src/index.ts'] })],
      verification: { exists: false, status: null, checkedCount: 0, totalChecks: 0 },
      manifest: null,
    })
    assert.equal(conflictState.nextBestAction?.kind, 'abort_git_op')
    assert.equal(conflictState.nextBestAction?.tone, 'danger')

    // 2. Contaminated branch -> rebuild_v2
    const contaminatedState = resolveTaskWorkflowState({
      issueKey: 'ACME-1042',
      folderKey: 'ACME-1042',
      policy,
      repos: [
        makeRepo({
          branchExistsForIssue: true,
          currentBranch: 'feat/ACME-1042-checkout',
          contamination: {
            branchName: 'feat/ACME-1042-checkout',
            branchExists: true,
            stagingRef: 'origin/staging',
            developRef: 'origin/develop',
            clean: false,
            reason: 'develop_merged',
            suspiciousCommits: [{ sha: 'abc1234', subject: 'Merge origin/develop' }],
            aheadOfStagingCount: 2,
            ownCommitCount: 1,
            recommendedAction: 'rebuild_v2',
            warnings: [],
          },
        }),
      ],
      verification: { exists: false, status: null, checkedCount: 0, totalChecks: 0 },
      manifest: null,
    })
    assert.equal(contaminatedState.nextBestAction?.kind, 'rebuild_v2')
    assert.equal(contaminatedState.nextBestAction?.tone, 'warning')

    // 3. No task branch yet -> create_guarded_branch (and Hotfix variant)
    const noBranchState = resolveTaskWorkflowState({
      issueKey: 'ACME-1042',
      folderKey: 'ACME-1042',
      issueType: 'Hotfix',
      policy,
      repos: [makeRepo({ branchExistsForIssue: false, isHotfix: true })],
      verification: { exists: false, status: null, checkedCount: 0, totalChecks: 0 },
      manifest: null,
    })
    assert.equal(noBranchState.isHotfix, true)
    assert.equal(noBranchState.nextBestAction?.kind, 'create_guarded_branch')
    assert.match(noBranchState.nextBestAction?.label ?? '', /Prod tag/)

    // 4. Branch clean but manifest unapproved -> review_manifest (plus missing rollback chip)
    const manifestPendingState = resolveTaskWorkflowState({
      issueKey: 'ACME-1042',
      folderKey: 'ACME-1042',
      policy,
      repos: [makeRepo({ branchExistsForIssue: true, currentBranch: 'feat/ACME-1042-checkout' })],
      verification: { exists: true, status: 'PASS' as const, checkedCount: 3, totalChecks: 3 },
      manifest: {
        schemaVersion: 1,
        issueKey: 'ACME-1042',
        folderKey: 'ACME-1042',
        workspaceRootHash: 'h',
        checklist: { localBuildPass: true, unitTestsPass: true, selfTestedAc: false },
        services: [],
        dependencyOrder: [],
        migration: { hasMigration: true, scripts: ['001.sql'], rollbackSteps: '' },
        configChange: { hasConfigChange: false, keys: [], note: '' },
        releaseNotesInternal: '',
        releaseNotesUser: '',
        rollbackPlan: '',
        aiDraftUsed: true,
        aiDraftWarnings: [],
        approvedByUser: false,
        updatedAt: '2026-12-22T00:00:00.000Z',
      },
    })
    assert.equal(manifestPendingState.nextBestAction?.kind, 'review_manifest')
    assert.ok(manifestPendingState.chips.some((c) => c.id === 'manifest_migration' && c.severity === 'fail'))

    // 5. All green + manifest approved + verification PASS -> audit_staging
    const allReadyState = resolveTaskWorkflowState({
      issueKey: 'ACME-1042',
      folderKey: 'ACME-1042',
      policy,
      repos: [makeRepo({ branchExistsForIssue: true, currentBranch: 'feat/ACME-1042-checkout' })],
      verification: { exists: true, status: 'PASS', checkedCount: 4, totalChecks: 4 },
      manifest: {
        schemaVersion: 1,
        issueKey: 'ACME-1042',
        folderKey: 'ACME-1042',
        workspaceRootHash: 'h',
        checklist: { localBuildPass: true, unitTestsPass: true, selfTestedAc: true },
        services: [],
        dependencyOrder: ['be'],
        migration: { hasMigration: false, scripts: [], rollbackSteps: '' },
        configChange: { hasConfigChange: false, keys: [], note: '' },
        releaseNotesInternal: 'Clean change',
        releaseNotesUser: 'User benefit',
        rollbackPlan: 'Revert tag',
        aiDraftUsed: true,
        aiDraftWarnings: [],
        approvedByUser: true,
        approvedAt: '2026-12-22T00:00:00.000Z',
        updatedAt: '2026-12-22T00:00:00.000Z',
      },
      now: new Date('2026-12-22T09:00:00.000Z'), // before Tuesday 17:00 ICT cutoff
    })
    assert.equal(allReadyState.nextBestAction?.kind, 'audit_staging')
    assert.equal(allReadyState.nextBestAction?.tone, 'success')
    assert.equal(allReadyState.steps.length, 7)
  })

  it('Phase 2: gợi ý gộp đóng Sub-task cuối + Comment 6.4, chặn US còn Sub-task mở, và cảnh báo Re-Open', () => {
    const policy = { ...createDefaultWorkflowPolicy(), enabled: true }
    const approvedManifest = {
      schemaVersion: 1 as const,
      issueKey: 'ACME-1042',
      folderKey: 'ACME-1042',
      workspaceRootHash: 'h',
      checklist: { localBuildPass: true, unitTestsPass: true, selfTestedAc: true },
      services: [],
      dependencyOrder: ['be'],
      migration: { hasMigration: false, scripts: [], rollbackSteps: '' },
      configChange: { hasConfigChange: false, keys: [], note: '' },
      releaseNotesInternal: 'Ready',
      releaseNotesUser: '',
      rollbackPlan: 'Revert',
      aiDraftUsed: true,
      aiDraftWarnings: [],
      approvedByUser: true,
      approvedAt: '2026-12-22T08:00:00.000Z',
      updatedAt: '2026-12-22T08:00:00.000Z',
    }

    // 1. Sub-task cuối cùng của US -> complete_subtask_and_handoff_us
    const lastSubtaskState = resolveTaskWorkflowState({
      issueKey: 'ACME-1051',
      folderKey: 'ACME-1042',
      issueType: 'Sub-task',
      isSubtask: true,
      currentStatus: 'In Progress',
      statusCategory: 'indeterminate',
      parentKey: 'ACME-1042',
      policy,
      repos: [makeRepo({ branchExistsForIssue: true, currentBranch: 'feat/ACME-1051-ui' })],
      verification: { exists: true, status: 'PASS' as const, checkedCount: 3, totalChecks: 3 },
      manifest: approvedManifest,
      parentSubtaskGate: {
        parentKey: 'ACME-1042',
        totalSubtasks: 2,
        doneCount: 1,
        remainingSubtasks: [{ key: 'ACME-1051', summary: 'UI', status: 'In Progress' }],
        allSubtasksDone: false,
        isLastOpenSubtask: true,
        canHandoffParentAfterComplete: true,
      },
      now: new Date('2026-12-22T09:00:00.000Z'),
    })
    assert.equal(lastSubtaskState.nextBestAction?.kind, 'complete_subtask_and_handoff_us')

    // 2. US còn Sub-task mở -> fail chip subtask_gate + chặn handoff
    const blockedStoryState = resolveTaskWorkflowState({
      issueKey: 'ACME-1042',
      folderKey: 'ACME-1042',
      issueType: 'Story',
      isSubtask: false,
      currentStatus: 'In Progress',
      statusCategory: 'indeterminate',
      policy,
      repos: [makeRepo({ branchExistsForIssue: true, currentBranch: 'feat/ACME-1042-api' })],
      verification: { exists: true, status: 'PASS' as const, checkedCount: 3, totalChecks: 3 },
      manifest: approvedManifest,
      parentSubtaskGate: {
        parentKey: 'ACME-1042',
        totalSubtasks: 2,
        doneCount: 1,
        remainingSubtasks: [{ key: 'ACME-1051', summary: 'UI', status: 'In Progress' }],
        allSubtasksDone: false,
        isLastOpenSubtask: false,
        canHandoffParentAfterComplete: false,
      },
      now: new Date('2026-12-22T09:00:00.000Z'),
    })
    assert.ok(blockedStoryState.chips.some((c) => c.id === 'subtask_gate' && c.severity === 'fail'))
    assert.match(blockedStoryState.nextBestAction?.label ?? '', /Chờ 1 Sub-task Done/)

    // 3. Task Re-Open chưa verify lại PASS -> cảnh báo reopen_verify_required
    const reopenState = resolveTaskWorkflowState({
      issueKey: 'ACME-1048',
      folderKey: 'ACME-1048',
      issueType: 'Bug',
      isSubtask: false,
      currentStatus: 'Reopened',
      statusCategory: 'indeterminate',
      policy,
      repos: [makeRepo({ branchExistsForIssue: true, currentBranch: 'fix/ACME-1048-round' })],
      verification: { exists: true, status: 'PARTIAL', checkedCount: 1, totalChecks: 2 },
      manifest: approvedManifest,
      now: new Date('2026-12-22T09:00:00.000Z'),
    })
    assert.equal(reopenState.reopen.reopenDetected, true)
    assert.ok(reopenState.chips.some((c) => c.id === 'reopen_verify_required' && c.severity === 'fail'))
    assert.match(reopenState.nextBestAction?.label ?? '', /Verify lại sau Re-Open/)

    // 4. Phase 3: Story In Review + GitLab configured -> create_stg_mr; when STG Freeze -> blocked; when merged -> promote_staging
    const baseStgReady = {
      issueKey: 'ACME-1042',
      folderKey: 'ACME-1042',
      issueType: 'Story',
      isSubtask: false,
      currentStatus: 'In Review',
      statusCategory: 'indeterminate',
      policy,
      repos: [makeRepo({ branchExistsForIssue: true, currentBranch: 'feat/ACME-1042-api' })],
      verification: { exists: true, status: 'PASS' as const, checkedCount: 3, totalChecks: 3 },
      manifest: { ...approvedManifest, qcTag: null },
      now: new Date('2026-12-22T09:00:00.000Z'),
    }

    const createStgMrState = resolveTaskWorkflowState({
      ...baseStgReady,
      gitlab: { configured: true, baseUrl: 'https://gitlab.example.com', developMr: null, stagingMr: null, preStagingGate: null },
    })
    assert.equal(createStgMrState.nextBestAction?.kind, 'create_stg_mr')

    const frozenState = resolveTaskWorkflowState({
      ...baseStgReady,
      policy: { ...policy, stgFreeze: { ...policy.stgFreeze, manualOverride: true, reason: 'Bảo trì QA' } },
      gitlab: { configured: true, baseUrl: 'https://gitlab.example.com', developMr: null, stagingMr: null, preStagingGate: null },
    })
    assert.equal(frozenState.nextBestAction?.kind, 'create_stg_mr')
    assert.equal(frozenState.nextBestAction?.disabled, true)
    assert.ok(frozenState.chips.some((c) => c.id === 'stg_freeze' && c.severity === 'fail'))

    const promoteState = resolveTaskWorkflowState({
      ...baseStgReady,
      gitlab: {
        configured: true,
        baseUrl: 'https://gitlab.example.com',
        stagingMr: {
          iid: 109,
          id: 100109,
          title: '[ACME-1042][STG] Receipt API',
          description: '',
          state: 'merged',
          sourceBranch: 'feat/ACME-1042-api',
          targetBranch: 'staging',
          webUrl: 'https://gitlab.example.com/acme/be/-/merge_requests/109',
          hasConflicts: false,
          mergeCommitSha: 'deadbeef',
          approvalsCount: 1,
          approvalsRequired: 1,
          approved: true,
          unresolvedDiscussionsCount: 0,
          pipeline: { id: 90109, status: 'success', webUrl: 'https://gitlab.example.com/p/-/pipelines/90109' },
        },
      },
    })
    assert.equal(promoteState.nextBestAction?.kind, 'promote_staging')

    // 5. Phase 5: STG Freeze synced via Jira Live Sync (liveHotfixes) blocks create_stg_mr
    const liveSyncFrozenState = resolveTaskWorkflowState({
      ...baseStgReady,
      gitlab: { configured: true, baseUrl: 'https://gitlab.example.com', developMr: null, stagingMr: null, preStagingGate: null },
      liveHotfixes: [
        {
          issueKey: 'ACME-1099',
          summary: 'Critical checkout timeout',
          status: 'In Progress',
          severity: 'critical',
          createdAt: '2026-12-22T08:30:00.000Z',
        },
      ],
    })
    assert.equal(liveSyncFrozenState.nextBestAction?.kind, 'create_stg_mr')
    assert.equal(liveSyncFrozenState.nextBestAction?.disabled, true)
    assert.ok(liveSyncFrozenState.chips.some((c) => c.id === 'stg_freeze' && c.label.includes('ACME-1099')))

    // 6. Diverged Develop + Draft Staging MR mode
    const divergedPolicy = {
      ...policy,
      workflowMode: 'diverged_dev_draft' as const,
      mrTitleFormat: 'dash' as const,
    }
    const divergedCreateDualState = resolveTaskWorkflowState({
      ...baseStgReady,
      policy: divergedPolicy,
      gitlab: { configured: true, baseUrl: 'https://gitlab.example.com', developMr: null, stagingMr: null, preStagingGate: null },
    })
    assert.equal(divergedCreateDualState.nextBestAction?.kind, 'create_dual_mrs')
    assert.ok(divergedCreateDualState.secondaryActions.some((a) => a.kind === 'check_dependency'))
    assert.ok(divergedCreateDualState.secondaryActions.some((a) => a.kind === 'sync_dev_branch'))

    const draftStagingMr = {
      iid: 202,
      id: 2002,
      title: 'Draft: [ACME-1042] - Receipt API',
      description: '',
      state: 'opened',
      sourceBranch: 'feature/ACME-1042-api',
      targetBranch: 'staging',
      webUrl: 'https://gitlab.example.com/acme/be/-/merge_requests/202',
      hasConflicts: false,
      draft: true,
      mergeCommitSha: null,
      approvalsCount: 0,
      approvalsRequired: 1,
      approved: false,
      unresolvedDiscussionsCount: 0,
      pipeline: { id: 9202, status: 'success', webUrl: 'https://gitlab.example.com/p/-/pipelines/9202' },
    }
    // Not at Ready for Staging -> undraft_staging_mr is NOT unlocked as Next Best Action
    const divergedStillInReview = resolveTaskWorkflowState({
      ...baseStgReady,
      currentStatus: 'In Review',
      policy: divergedPolicy,
      gitlab: { configured: true, baseUrl: 'https://gitlab.example.com', developMr: draftStagingMr, stagingMr: draftStagingMr, preStagingGate: null },
    })
    assert.notEqual(divergedStillInReview.nextBestAction?.kind, 'undraft_staging_mr')

    // At Ready for Staging + Draft MR opened -> unlocks undraft_staging_mr
    const divergedReadyToUndraft = resolveTaskWorkflowState({
      ...baseStgReady,
      currentStatus: 'Ready for Staging',
      policy: divergedPolicy,
      gitlab: { configured: true, baseUrl: 'https://gitlab.example.com', developMr: draftStagingMr, stagingMr: draftStagingMr, preStagingGate: null },
    })
    assert.equal(divergedReadyToUndraft.nextBestAction?.kind, 'undraft_staging_mr')
  })
})
