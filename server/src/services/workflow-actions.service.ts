import { getConfig, normalizeIssueKey } from '../config'
import { withActiveSubmission } from '../utils/active-submissions'
import { collectRuntimeSecretsList } from '../utils/diagnostics'
import { isAlreadyAtHandoffStatus, sameJiraUser } from '../utils/handoff-rules'
import { ApiError } from '../utils/http'
import {
  classifyWorkflowEntity,
  detectReopenCycle,
  evaluateSubtaskCompletionGate,
  getTargetStatusForPhase,
  matchesWorkflowStatus,
  resolveTargetTransition,
  type ParentSubtaskGate,
  type ReopenDetectionResult,
  type WorkflowEntityKind,
} from '../utils/jira-workflow-machine'
import { buildEnterpriseQcHandoffComment } from '../utils/qa-handoff'
import {
  buildDualMrsJiraComment,
  buildEnterpriseMrPayload,
  buildQcTagJiraComment,
  suggestNextQcTag,
} from '../utils/gitlab-mr-template'
import { redactText } from '../utils/secret-guard'
import { isValidQcTag, type WorkflowPolicy } from '../utils/workflow-policy'
import { invalidateActivityCache } from './activity.service'
import {
  createGuardedBranch,
  createLocalGitTag,
  detectGitOperationState,
  evaluatePreStagingGate,
  evaluatePreUndraftAudit,
  pushGitBranch,
  scanRepoTags,
  syncCherryPickDevBranch,
  type PreStagingGateResult,
  type PreUndraftAuditResult,
} from './git-guard.service'
import {
  closeMergeRequest,
  createMergeRequest,
  createRepositoryTag,
  findLatestMergeRequest,
  getMergeRequestInspection,
  resolveGitLabProjectId,
  resolveGitLabRuntimeConfig,
  revertMergeRequest,
  undraftMergeRequest,
  type GitLabMergeRequestInspection,
  type GitLabMergeRequestSummary,
  type GitLabRevertResult,
} from '../connectors/gitlab.connector'
import { recordLocalMutation, type LocalMutationChange } from './jira-sync.service'
import {
  addComment,
  assignIssueToUser,
  getTaskContext,
  getTransitions,
  searchAssignableUsers,
  transitionIssue,
  type JiraTransition,
  type TaskContext,
  type WorklogAuthor,
} from './jira.service'
import {
  buildHydratedManifestDraft,
  getStoredManifest,
  saveManifestMrLinks,
  saveManifestQcTag,
  type ReleaseManifestRecord,
} from './release-manifest.service'
import { readVerificationReport, type VerificationReportSummary } from './taskpack.service'
import { readWorkflowPolicy } from './workflow-policy.service'

export type WorkflowExecutionActionKind =
  | 'start_task'
  | 'complete_subtask'
  | 'complete_subtask_and_handoff_us'
  | 'handoff_qc'
  | 'create_dev_mr'
  | 'create_stg_mr'
  | 'create_dual_mrs'
  | 'undraft_staging_mr'
  | 'replace_staging_mr'
  | 'promote_staging'

export type WorkflowExecutionStepStatus = 'done' | 'skipped' | 'failed'

export type WorkflowExecutionStepResult = {
  id: string
  label: string
  issueKey?: string
  status: WorkflowExecutionStepStatus
  detail?: string
  error?: string
  retryable: boolean
}

export type WorkflowActionExecutionResult = {
  ok: boolean
  partialSuccess: boolean
  actionKind: WorkflowExecutionActionKind
  issueKey: string
  parentKey: string | null
  steps: WorkflowExecutionStepResult[]
  warnings: string[]
  commentRedactedCount: number
}

export type WorkflowDryRunPreflightCheck = {
  id: string
  label: string
  severity: 'pass' | 'warn' | 'fail'
  message: string
  blocking: boolean
}

export type WorkflowDryRunTransition = {
  issueKey: string
  entityLabel: string
  fromStatus: string
  toStatus: string
  transitionId: string | null
  transitionName: string | null
  willSkip: boolean
}

export type WorkflowActionDryRunPreview = {
  actionKind: WorkflowExecutionActionKind
  issueKey: string
  entityKind: WorkflowEntityKind
  currentStatus: string
  parentKey: string | null
  parentCurrentStatus: string | null
  preflightChecks: WorkflowDryRunPreflightCheck[]
  canExecute: boolean
  jiraTransitions: WorkflowDryRunTransition[]
  commentPreview: string
  commentRedactedCount: number
  subtaskGate: ParentSubtaskGate | null
  reopen: ReopenDetectionResult
  canCombineParentHandoff: boolean
  defaultCombineParentHandoff: boolean
  verification: {
    exists: boolean
    status: string | null
    checkedCount: number
    totalChecks: number
  }
  mrPreview?: {
    repoId: string
    repoName: string
    sourceBranch: string
    targetBranch: string
    isStagingTarget: boolean
    title: string
    description: string
    redactedCount: number
  } | null
  preStagingGate?: PreStagingGateResult | null
  suggestedQcTag?: string | null
}

export type WorkflowActionsDeps = {
  readWorkflowPolicy: () => WorkflowPolicy
  getTaskContext: (key: string) => Promise<TaskContext>
  getTransitions: (key: string) => Promise<JiraTransition[]>
  transitionIssue: (key: string, transitionId: string) => Promise<void>
  addComment: (key: string, body: string) => Promise<void>
  assignIssueToUser: (key: string, user: Pick<WorklogAuthor, 'name' | 'accountId'>) => Promise<void>
  searchAssignableUsers: (key: string, query: string) => Promise<WorklogAuthor[]>
  recordLocalMutation: (key: string, change?: LocalMutationChange) => void
  invalidateActivityCache: () => void
  withActiveSubmission: typeof withActiveSubmission
  createGuardedBranch: typeof createGuardedBranch
  pushGitBranch: typeof pushGitBranch
  createLocalGitTag: typeof createLocalGitTag
  evaluatePreStagingGate: typeof evaluatePreStagingGate
  evaluatePreUndraftAudit: typeof evaluatePreUndraftAudit
  syncCherryPickDevBranch: typeof syncCherryPickDevBranch
  scanRepoTags: typeof scanRepoTags
  resolveGitLabRuntimeConfig: typeof resolveGitLabRuntimeConfig
  resolveGitLabProjectId: typeof resolveGitLabProjectId
  findLatestMergeRequest: typeof findLatestMergeRequest
  createMergeRequest: typeof createMergeRequest
  undraftMergeRequest: typeof undraftMergeRequest
  closeMergeRequest: typeof closeMergeRequest
  getMergeRequestInspection: typeof getMergeRequestInspection
  createRepositoryTag: typeof createRepositoryTag
  revertMergeRequest: typeof revertMergeRequest
  saveManifestQcTag: typeof saveManifestQcTag
  getStoredManifest: typeof getStoredManifest
  saveManifestMrLinks: typeof saveManifestMrLinks
  buildHydratedManifestDraft: (opts: {
    issueKey: string
    parentKey?: string | null
    folderKey?: string
    tasksRootOverride?: string
    manifestsFileOverride?: string
    verificationExists?: boolean
  }) => Promise<ReleaseManifestRecord | null>
  readVerificationReport: (folderKey: string) => VerificationReportSummary
  collectRuntimeSecretsList: () => string[]
}

function defaultWorkflowActionsDeps(): WorkflowActionsDeps {
  return {
    readWorkflowPolicy,
    getTaskContext,
    getTransitions,
    transitionIssue,
    addComment,
    assignIssueToUser,
    searchAssignableUsers,
    recordLocalMutation,
    invalidateActivityCache,
    withActiveSubmission,
    createGuardedBranch,
    pushGitBranch,
    createLocalGitTag,
    evaluatePreStagingGate,
    evaluatePreUndraftAudit,
    syncCherryPickDevBranch,
    scanRepoTags,
    resolveGitLabRuntimeConfig,
    resolveGitLabProjectId,
    findLatestMergeRequest,
    createMergeRequest,
    undraftMergeRequest,
    closeMergeRequest,
    getMergeRequestInspection,
    createRepositoryTag,
    revertMergeRequest,
    saveManifestQcTag,
    getStoredManifest,
    saveManifestMrLinks,
    buildHydratedManifestDraft,
    readVerificationReport: (folderKey) => readVerificationReport(folderKey),
    collectRuntimeSecretsList,
  }
}

function normalizeUserTarget(
  reviewerUsername: string | null | undefined,
  candidates: readonly WorklogAuthor[],
): Pick<WorklogAuthor, 'name' | 'accountId' | 'displayName'> | null {
  const raw = reviewerUsername?.trim()
  if (!raw) return null
  const lower = raw.toLowerCase()
  const matched = candidates.find(
    (u) =>
      (u.name ?? '').toLowerCase() === lower ||
      (u.key ?? '').toLowerCase() === lower ||
      (u.accountId ?? '').toLowerCase() === lower ||
      (u.displayName ?? '').toLowerCase() === lower,
  )
  if (matched) {
    return {
      name: matched.name ?? null,
      accountId: matched.accountId ?? null,
      displayName: matched.displayName,
    }
  }
  return { name: raw, accountId: null, displayName: raw }
}

async function resolveParentContextAndGate(
  ctx: TaskContext,
  policy: WorkflowPolicy,
  deps: WorkflowActionsDeps,
): Promise<{ parentCtx: TaskContext | null; gate: ParentSubtaskGate | null }> {
  const entityKind = classifyWorkflowEntity(ctx.issue.issueType, ctx.issue.subtask)

  if (entityKind === 'story') {
    const subtasks = ctx.subtasks ?? []
    const gate =
      subtasks.length > 0
        ? evaluateSubtaskCompletionGate({
            parentKey: ctx.issue.key,
            subtasks,
            policy,
          })
        : null
    return { parentCtx: ctx, gate }
  }

  const parentKey = ctx.parent?.key?.trim().toUpperCase() || null
  if (!parentKey || parentKey === ctx.issue.key) {
    return { parentCtx: null, gate: null }
  }

  try {
    const parentCtx = await deps.getTaskContext(parentKey)
    const gate = evaluateSubtaskCompletionGate({
      parentKey,
      subtasks: parentCtx.subtasks ?? [],
      currentIssueKey: ctx.issue.key,
      policy,
    })
    return { parentCtx, gate }
  } catch {
    return { parentCtx: null, gate: null }
  }
}

export async function buildActionDryRunPreview(
  input: {
    issueKey: string
    actionKind?: WorkflowExecutionActionKind
    folderKey?: string
    repoId?: string
    sourceBranch?: string
    targetBranch?: string
    mrUrls?: string[]
    impactedModulesNote?: string
    summaryPoints?: string[]
  },
  depsOverride?: Partial<WorkflowActionsDeps>,
): Promise<WorkflowActionDryRunPreview> {
  const deps = { ...defaultWorkflowActionsDeps(), ...depsOverride }
  const issueKey = normalizeIssueKey(input.issueKey)
  const policy = deps.readWorkflowPolicy()
  const ctx = await deps.getTaskContext(issueKey)
  const entityKind = classifyWorkflowEntity(ctx.issue.issueType, ctx.issue.subtask)
  const folderKey = (input.folderKey?.trim() || ctx.folderKey || issueKey).toUpperCase()

  const [{ parentCtx, gate }, transitions] = await Promise.all([
    resolveParentContextAndGate(ctx, policy, deps),
    deps.getTransitions(issueKey).catch(() => [] as JiraTransition[]),
  ])

  let verification: VerificationReportSummary
  try {
    verification = deps.readVerificationReport(folderKey)
  } catch {
    verification = {
      folderKey,
      exists: false,
      path: '',
      status: null,
      updatedAt: null,
      checkedCount: 0,
      totalChecks: 0,
      sections: { build: false, test: false, runtime: false, edgeCases: false, bugsFixed: false },
      screenshots: [],
      previewMarkdown: null,
      error: null,
    }
  }

  const manifest: ReleaseManifestRecord | null = await deps
    .buildHydratedManifestDraft({
      issueKey: entityKind === 'subtask' && parentCtx ? parentCtx.issue.key : issueKey,
      parentKey: ctx.parent?.key ?? null,
      folderKey,
      verificationExists: verification.exists && verification.status === 'PASS',
    })
    .catch(() => null)

  const reopen = detectReopenCycle({
    currentStatus: ctx.issue.status,
    statusCategory: ctx.issue.statusCategory,
    entityKind,
    policy,
    manifestApprovedAt: manifest?.approvedAt ?? null,
    verificationExists: verification.exists,
    verificationStatus: verification.status,
    verificationUpdatedAt: verification.updatedAt,
    jiraUpdatedAt: ctx.issue.updated,
    labels: ctx.issue.labels,
  })

  const canCombineParentHandoff = Boolean(
    entityKind === 'subtask' && parentCtx && gate?.canHandoffParentAfterComplete,
  )
  const defaultCombineParentHandoff = canCombineParentHandoff

  let actionKind: WorkflowExecutionActionKind
  if (input.actionKind) {
    actionKind = input.actionKind
  } else if (entityKind === 'subtask') {
    const isTodo = matchesWorkflowStatus(ctx.issue.status, policy.jiraStatuses.subtask.todo) ||
      (ctx.issue.statusCategory ?? '').toLowerCase() === 'new'
    actionKind = isTodo
      ? 'start_task'
      : defaultCombineParentHandoff
        ? 'complete_subtask_and_handoff_us'
        : 'complete_subtask'
  } else {
    const isNew = (ctx.issue.statusCategory ?? '').toLowerCase() === 'new'
    actionKind = isNew ? 'start_task' : 'handoff_qc'
  }

  const jiraTransitions: WorkflowDryRunTransition[] = []
  const preflightChecks: WorkflowDryRunPreflightCheck[] = []

  // Verification check
  const verificationPassed = verification.exists && verification.status === 'PASS'
  if (actionKind !== 'start_task') {
    preflightChecks.push({
      id: 'verification_report',
      label: verificationPassed ? 'Verification Report PASS' : 'Verification Report chưa PASS',
      severity: verificationPassed ? 'pass' : 'warn',
      message: verificationPassed
        ? `verification-report.md đạt PASS (${verification.checkedCount}/${verification.totalChecks}).`
        : verification.exists
          ? `verification-report.md hiện ở trạng thái ${verification.status ?? 'UNKNOWN'}.`
          : 'Chưa có verification-report.md trong .ai/tasks/.',
      blocking: false,
    })
  }

  if (reopen.reopenDetected) {
    preflightChecks.push({
      id: 'reopen_cycle',
      label: reopen.verificationNeedsRefresh ? 'Task Re-Open — Cần verify lại' : 'Task Re-Open (Đã verify lại)',
      severity: reopen.verificationNeedsRefresh ? 'fail' : 'pass',
      message: reopen.verificationNeedsRefresh
        ? `${reopen.reason ?? 'Phát hiện Re-Open'}. Cần cập nhật verification-report.md đạt PASS mới trước khi bàn giao QC.`
        : 'Task từng Re-Open nhưng đã cập nhật verification-report.md PASS mới.',
      blocking: actionKind !== 'start_task' && reopen.verificationNeedsRefresh,
    })
  }

  let mrPreview: WorkflowActionDryRunPreview['mrPreview'] = null
  let preStagingGate: PreStagingGateResult | null = null
  let suggestedQcTag: string | null = null

  if (actionKind === 'create_dev_mr' || actionKind === 'create_stg_mr') {
    const isStagingTarget = actionKind === 'create_stg_mr'
    const configRepos = getConfig().repos
    const targetRepo =
      (input.repoId ? configRepos.find((r) => r.id === input.repoId) : null) ??
      configRepos.find((r) => Boolean(r.path)) ??
      configRepos[0]
    const targetBranch =
      input.targetBranch?.trim() ||
      (isStagingTarget ? policy.branches.staging : policy.branches.develop)

    let sourceBranch = input.sourceBranch?.trim() || ctx.suggestedBranch
    if (targetRepo?.path) {
      const opState = await detectGitOperationState(targetRepo.path).catch(() => null)
      if (!input.sourceBranch?.trim() && opState?.currentBranch && opState.currentBranch !== 'HEAD') {
        sourceBranch = opState.currentBranch
      }
      if (isStagingTarget) {
        preStagingGate = await deps
          .evaluatePreStagingGate(targetRepo.path, {
            branchName: sourceBranch,
            expectedIssueKey: issueKey,
            policy,
          })
          .catch(() => null)
        if (preStagingGate) {
          for (const check of preStagingGate.checks) {
            preflightChecks.push({
              id: `pre_staging_${check.id}`,
              label: check.label,
              severity: check.severity,
              message: check.message,
              blocking: check.blocking,
            })
          }
        }
      }
    }

    const conflictSuffix = policy.branches.conflictSuffix.toLowerCase()
    if (isStagingTarget && sourceBranch.toLowerCase().endsWith(conflictSuffix)) {
      preflightChecks.push({
        id: 'conflict_branch_to_staging',
        label: `Cấm đẩy nhánh "${conflictSuffix}" vào ${policy.branches.staging}`,
        severity: 'fail',
        message: `Nhánh "${sourceBranch}" là nhánh xử lý conflict cho ${policy.branches.develop}. Hãy chọn nhánh task gốc hoặc tách nhánh sạch ${policy.branches.cleanRebuildSuffix}.`,
        blocking: true,
      })
    }

    const glRuntime = deps.resolveGitLabRuntimeConfig()
    if (!glRuntime.configured) {
      preflightChecks.push({
        id: 'gitlab_not_configured',
        label: 'Chưa cấu hình GitLab PAT',
        severity: 'warn',
        message: 'Kết nối GitLab trong Cài đặt để tạo MR tự động 1-click.',
        blocking: true,
      })
    }

    const mrBuilt = buildEnterpriseMrPayload({
      issueKey,
      parentKey: ctx.parent?.key ?? null,
      summary: ctx.issue.summary,
      jiraUrl: ctx.issue.url,
      sourceBranch,
      targetBranch,
      isStagingTarget,
      repoName: targetRepo?.name ?? targetRepo?.id ?? null,
      manifest,
      verification,
      impactNote: input.impactedModulesNote,
      runtimeSecrets: deps.collectRuntimeSecretsList(),
    })

    mrPreview = {
      repoId: targetRepo?.id ?? 'default',
      repoName: targetRepo?.name ?? 'repository',
      sourceBranch,
      targetBranch,
      isStagingTarget,
      title: mrBuilt.title,
      description: mrBuilt.description,
      redactedCount: mrBuilt.redactedCount,
    }
  } else if (actionKind === 'promote_staging') {
    const storyTarget = entityKind === 'subtask' && parentCtx ? parentCtx : ctx
    const storyTransitions =
      storyTarget.issue.key === issueKey
        ? transitions
        : await deps.getTransitions(storyTarget.issue.key).catch(() => [] as JiraTransition[])
    const onStagingTarget = getTargetStatusForPhase('story', 'onStaging', policy)
    const matched = resolveTargetTransition(storyTransitions, onStagingTarget)
    const alreadyOnStaging = matchesWorkflowStatus(storyTarget.issue.status, onStagingTarget)
    jiraTransitions.push({
      issueKey: storyTarget.issue.key,
      entityLabel: 'User Story',
      fromStatus: storyTarget.issue.status,
      toStatus: matched?.toName || onStagingTarget,
      transitionId: matched?.id ?? null,
      transitionName: matched?.name ?? null,
      willSkip: alreadyOnStaging,
    })
    if (!alreadyOnStaging && !matched) {
      preflightChecks.push({
        id: 'story_staging_missing',
        label: `Thiếu transition "${onStagingTarget}" trên ${storyTarget.issue.key}`,
        severity: 'fail',
        message: `Không tìm thấy transition chuyển ${storyTarget.issue.key} sang "${onStagingTarget}".`,
        blocking: true,
      })
    }
    const repo0 = getConfig().repos.find((r) => Boolean(r.path))
    let latestQcTag = manifest?.qcTag ?? null
    if (repo0?.path) {
      const tagScan = await deps.scanRepoTags(repo0.path, { fetch: false, policy }).catch(() => null)
      if (tagScan?.latestQcTag) latestQcTag = tagScan.latestQcTag
    }
    suggestedQcTag = suggestNextQcTag(latestQcTag, policy)
  } else if (actionKind === 'start_task') {
    const target = getTargetStatusForPhase(entityKind, 'inProgress', policy)
    const matched = resolveTargetTransition(transitions, target, { fallbackCategory: 'inprogress' })
    const already = matchesWorkflowStatus(ctx.issue.status, target)
    jiraTransitions.push({
      issueKey,
      entityLabel: entityKind === 'subtask' ? 'Sub-task' : 'User Story',
      fromStatus: ctx.issue.status,
      toStatus: target,
      transitionId: matched?.id ?? null,
      transitionName: matched?.name ?? null,
      willSkip: already,
    })
    if (!already && !matched) {
      preflightChecks.push({
        id: 'transition_start_missing',
        label: `Không thấy transition tới "${target}"`,
        severity: 'fail',
        message: `Jira không trả về transition hợp lệ để chuyển ${issueKey} sang "${target}".`,
        blocking: true,
      })
    } else {
      preflightChecks.push({
        id: 'transition_start_ok',
        label: already ? `Đã ở ${target}` : `Chuyển sang ${target}`,
        severity: 'pass',
        message: already ? `${issueKey} đã ở "${target}" (sẽ skip).` : `Sẵn sàng chuyển ${issueKey} -> "${target}".`,
        blocking: false,
      })
    }
  } else {
    if (entityKind === 'subtask') {
      const doneTarget = getTargetStatusForPhase('subtask', 'done', policy)
      const doneMatched = resolveTargetTransition(transitions, doneTarget, { fallbackCategory: 'done' })
      const alreadyDone = isAlreadyAtHandoffStatus({
        statusName: ctx.issue.status,
        statusCategory: ctx.issue.statusCategory,
        kind: 'done',
      })
      jiraTransitions.push({
        issueKey,
        entityLabel: 'Sub-task',
        fromStatus: ctx.issue.status,
        toStatus: doneMatched?.toName || doneTarget,
        transitionId: doneMatched?.id ?? null,
        transitionName: doneMatched?.name ?? null,
        willSkip: alreadyDone,
      })
      if (!alreadyDone && !doneMatched) {
        preflightChecks.push({
          id: 'subtask_done_missing',
          label: `Thiếu transition "${doneTarget}" trên ${issueKey}`,
          severity: 'fail',
          message: `Không tìm thấy transition đóng ${issueKey} sang "${doneTarget}".`,
          blocking: true,
        })
      }
    }

    const willHandoffStory =
      actionKind === 'handoff_qc' || actionKind === 'complete_subtask_and_handoff_us'

    if (willHandoffStory) {
      const targetStory = entityKind === 'story' ? ctx : parentCtx
      if (gate && !gate.canHandoffParentAfterComplete && entityKind === 'subtask') {
        preflightChecks.push({
          id: 'subtask_gate',
          label: `Cổng Sub-task chưa đạt (${gate.doneCount}/${gate.totalSubtasks})`,
          severity: 'fail',
          message: `Còn ${gate.remainingSubtasks.length} Sub-task khác chưa Done: ${gate.remainingSubtasks.map((s) => s.key).join(', ')}.`,
          blocking: true,
        })
      } else if (gate && entityKind === 'story' && !gate.allSubtasksDone) {
        preflightChecks.push({
          id: 'subtask_gate',
          label: `Cổng Sub-task chưa đạt (${gate.doneCount}/${gate.totalSubtasks})`,
          severity: 'fail',
          message: `US ${gate.parentKey} còn ${gate.remainingSubtasks.length} Sub-task chưa Done: ${gate.remainingSubtasks.map((s) => s.key).join(', ')}.`,
          blocking: true,
        })
      } else if (gate) {
        preflightChecks.push({
          id: 'subtask_gate',
          label: `Cổng Sub-task đạt (${gate.totalSubtasks}/${gate.totalSubtasks})`,
          severity: 'pass',
          message: `100% Sub-task của ${gate.parentKey} sẽ hoàn tất sau lượt này.`,
          blocking: false,
        })
      }

      if (targetStory) {
        const storyTransitions =
          entityKind === 'story'
            ? transitions
            : await deps.getTransitions(targetStory.issue.key).catch(() => [] as JiraTransition[])
        const reviewTarget = getTargetStatusForPhase('story', 'inReview', policy)
        const reviewMatched = resolveTargetTransition(storyTransitions, reviewTarget)
        const alreadyReview = isAlreadyAtHandoffStatus({
          statusName: targetStory.issue.status,
          statusCategory: targetStory.issue.statusCategory,
          kind: 'review',
        })
        jiraTransitions.push({
          issueKey: targetStory.issue.key,
          entityLabel: 'User Story',
          fromStatus: targetStory.issue.status,
          toStatus: reviewMatched?.toName || reviewTarget,
          transitionId: reviewMatched?.id ?? null,
          transitionName: reviewMatched?.name ?? null,
          willSkip: alreadyReview,
        })
        if (!alreadyReview && !reviewMatched) {
          preflightChecks.push({
            id: 'story_review_missing',
            label: `Thiếu transition "${reviewTarget}" trên ${targetStory.issue.key}`,
            severity: 'fail',
            message: `Không tìm thấy transition chuyển ${targetStory.issue.key} sang "${reviewTarget}".`,
            blocking: true,
          })
        }
      }
    }
  }

  const qcCommentResult =
    actionKind === 'promote_staging'
      ? buildQcTagJiraComment({
          issueKey: entityKind === 'subtask' && parentCtx ? parentCtx.issue.key : issueKey,
          tagName: suggestedQcTag || 'qc-v1.0.0',
          stagingStatusName: getTargetStatusForPhase('story', 'onStaging', policy),
          mrUrls: input.mrUrls,
          notes: input.impactedModulesNote,
          runtimeSecrets: deps.collectRuntimeSecretsList(),
        })
      : buildEnterpriseQcHandoffComment({
          issueKey: entityKind === 'subtask' && parentCtx ? parentCtx.issue.key : issueKey,
          parentKey: ctx.parent?.key ?? null,
          summary: entityKind === 'subtask' && parentCtx ? parentCtx.issue.summary : ctx.issue.summary,
          manifest,
          mrUrls: input.mrUrls,
          summaryPoints: input.summaryPoints,
          verification,
          impactedModulesNote: input.impactedModulesNote,
          runtimeSecrets: deps.collectRuntimeSecretsList(),
        })

  if (qcCommentResult.redactedCount > 0) {
    preflightChecks.push({
      id: 'secret_guard_redacted',
      label: `Secret Guard đã che ${qcCommentResult.redactedCount} chuỗi nhạy cảm`,
      severity: 'warn',
      message: 'Nội dung đã tự động làm sạch token/PAT trước khi preview.',
      blocking: false,
    })
  }

  const canExecute = !preflightChecks.some((c) => c.severity === 'fail' && c.blocking)

  return {
    actionKind,
    issueKey,
    entityKind,
    currentStatus: ctx.issue.status,
    parentKey: ctx.parent?.key ?? null,
    parentCurrentStatus: parentCtx?.issue.status ?? null,
    preflightChecks,
    canExecute,
    jiraTransitions,
    commentPreview: qcCommentResult.comment,
    commentRedactedCount: qcCommentResult.redactedCount,
    subtaskGate: gate,
    reopen,
    canCombineParentHandoff,
    defaultCombineParentHandoff,
    verification: {
      exists: verification.exists,
      status: verification.status,
      checkedCount: verification.checkedCount,
      totalChecks: verification.totalChecks,
    },
    mrPreview,
    preStagingGate,
    suggestedQcTag,
  }
}

export async function startWorkflowTask(
  input: {
    issueKey: string
    createBranches?: boolean
    repoIds?: string[]
    branchNamesByRepo?: Record<string, string>
    isHotfix?: boolean
  },
  depsOverride?: Partial<WorkflowActionsDeps>,
): Promise<WorkflowActionExecutionResult> {
  const deps = { ...defaultWorkflowActionsDeps(), ...depsOverride }
  const issueKey = normalizeIssueKey(input.issueKey)
  const policy = deps.readWorkflowPolicy()
  const warnings: string[] = []
  const steps: WorkflowExecutionStepResult[] = []

  return withActiveSubmission(async () => {
    const ctx = await deps.getTaskContext(issueKey)
    const entityKind = classifyWorkflowEntity(ctx.issue.issueType, ctx.issue.subtask)
    const targetStatus = getTargetStatusForPhase(entityKind, 'inProgress', policy)
    let jiraMutated = false

    if (matchesWorkflowStatus(ctx.issue.status, targetStatus)) {
      steps.push({
        id: 'transition_in_progress',
        label: `Chuyển ${issueKey} sang "${targetStatus}"`,
        issueKey,
        status: 'skipped',
        detail: `Issue đã ở "${ctx.issue.status}".`,
        retryable: false,
      })
    } else {
      try {
        const transitions = await deps.getTransitions(issueKey)
        const matched = resolveTargetTransition(transitions, targetStatus, { fallbackCategory: 'inprogress' })
        if (!matched) {
          throw new Error(`Không tìm thấy transition sang "${targetStatus}" trên ${issueKey}.`)
        }
        await deps.transitionIssue(issueKey, matched.id)
        deps.recordLocalMutation(issueKey, { status: matched.toName || targetStatus })
        jiraMutated = true
        steps.push({
          id: 'transition_in_progress',
          label: `Chuyển ${issueKey} sang "${matched.toName || targetStatus}"`,
          issueKey,
          status: 'done',
          detail: `${ctx.issue.status} -> ${matched.toName || targetStatus}`,
          retryable: false,
        })
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Transition thất bại'
        steps.push({
          id: 'transition_in_progress',
          label: `Chuyển ${issueKey} sang "${targetStatus}"`,
          issueKey,
          status: 'failed',
          error: msg,
          retryable: true,
        })
      }
    }

    if (input.createBranches) {
      const repos = getConfig().repos
      const filterSet = input.repoIds?.length ? new Set(input.repoIds.map((r) => r.trim())) : null
      const targets = filterSet ? repos.filter((r) => filterSet.has(r.id)) : repos
      for (const repo of targets) {
        const branchName = input.branchNamesByRepo?.[repo.id]?.trim() || ctx.suggestedBranch
        try {
          const branchRes = await deps.createGuardedBranch({
            repoPath: repo.path,
            branchName,
            isHotfix: input.isHotfix ?? /hotfix/i.test(ctx.issue.issueType),
            fetch: true,
            policy,
          })
          const okBranch = branchRes.status === 'created' || branchRes.status === 'checked_out'
          steps.push({
            id: `create_branch_${repo.id}`,
            label: `Tạo nhánh sạch (${repo.name})`,
            status: okBranch ? 'done' : 'failed',
            detail: okBranch ? `${branchRes.branchName} từ ${branchRes.baseRef}` : undefined,
            error: okBranch ? undefined : branchRes.message,
            retryable: !okBranch,
          })
        } catch (error) {
          steps.push({
            id: `create_branch_${repo.id}`,
            label: `Tạo nhánh sạch (${repo.name})`,
            status: 'failed',
            error: error instanceof Error ? error.message : 'Lỗi tạo nhánh',
            retryable: true,
          })
        }
      }
    }

    if (jiraMutated) {
      deps.invalidateActivityCache()
    }

    const anyFailed = steps.some((s) => s.status === 'failed')
    const anyDone = steps.some((s) => s.status === 'done')

    return {
      ok: !anyFailed,
      partialSuccess: anyFailed && anyDone,
      actionKind: 'start_task',
      issueKey,
      parentKey: ctx.parent?.key ?? null,
      steps,
      warnings,
      commentRedactedCount: 0,
    }
  })
}

async function runParentHandoffSequence(opts: {
  storyKey: string
  storyStatus: string
  storyStatusCategory?: string | null
  policy: WorkflowPolicy
  commentText: string
  reviewerUsername?: string | null
  skipTransition?: boolean
  skipComment?: boolean
  skipAssign?: boolean
  deps: WorkflowActionsDeps
  steps: WorkflowExecutionStepResult[]
  warnings: string[]
}): Promise<{ mutated: boolean }> {
  const { storyKey, policy, commentText, reviewerUsername, deps, steps, warnings } = opts
  let mutated = false
  const reviewTarget = getTargetStatusForPhase('story', 'inReview', policy)

  // Step A: Transition Story -> In Review
  if (opts.skipTransition) {
    steps.push({
      id: 'transition_story_review',
      label: `Chuyển ${storyKey} sang "${reviewTarget}"`,
      issueKey: storyKey,
      status: 'skipped',
      detail: 'Đã thực hiện ở lượt trước.',
      retryable: false,
    })
  } else if (
    isAlreadyAtHandoffStatus({
      statusName: opts.storyStatus,
      statusCategory: opts.storyStatusCategory,
      kind: 'review',
    }) ||
    matchesWorkflowStatus(opts.storyStatus, reviewTarget)
  ) {
    steps.push({
      id: 'transition_story_review',
      label: `Chuyển ${storyKey} sang "${reviewTarget}"`,
      issueKey: storyKey,
      status: 'skipped',
      detail: `${storyKey} đã ở "${opts.storyStatus}".`,
      retryable: false,
    })
  } else {
    try {
      const transitions = await deps.getTransitions(storyKey)
      const matched = resolveTargetTransition(transitions, reviewTarget)
      if (!matched) {
        throw new Error(`Không tìm thấy transition "${reviewTarget}" trên ${storyKey}.`)
      }
      await deps.transitionIssue(storyKey, matched.id)
      deps.recordLocalMutation(storyKey, { status: matched.toName || reviewTarget })
      mutated = true
      steps.push({
        id: 'transition_story_review',
        label: `Chuyển ${storyKey} sang "${matched.toName || reviewTarget}"`,
        issueKey: storyKey,
        status: 'done',
        detail: `${opts.storyStatus} -> ${matched.toName || reviewTarget}`,
        retryable: false,
      })
    } catch (error) {
      steps.push({
        id: 'transition_story_review',
        label: `Chuyển ${storyKey} sang "${reviewTarget}"`,
        issueKey: storyKey,
        status: 'failed',
        error: error instanceof Error ? error.message : 'Transition thất bại',
        retryable: true,
      })
    }
  }

  // Step B: Post Comment 6.4 (luôn qua secret-guard trước khi gửi)
  if (opts.skipComment) {
    steps.push({
      id: 'comment_story_64',
      label: `Đăng Comment 6.4 lên ${storyKey}`,
      issueKey: storyKey,
      status: 'skipped',
      detail: 'Đã đăng ở lượt trước.',
      retryable: false,
    })
  } else {
    try {
      const safeBody = redactText(commentText, {
        runtimeSecrets: deps.collectRuntimeSecretsList(),
        includeEmailsAndPaths: false,
      }).trim()
      if (!safeBody) throw new Error('Nội dung Comment 6.4 bị trống.')
      await deps.addComment(storyKey, safeBody)
      deps.recordLocalMutation(storyKey, { commentsAdded: 1 })
      mutated = true
      steps.push({
        id: 'comment_story_64',
        label: `Đăng Comment 6.4 lên ${storyKey}`,
        issueKey: storyKey,
        status: 'done',
        detail: 'Đã lọc Secret Guard và đăng lên Jira.',
        retryable: false,
      })
    } catch (error) {
      steps.push({
        id: 'comment_story_64',
        label: `Đăng Comment 6.4 lên ${storyKey}`,
        issueKey: storyKey,
        status: 'failed',
        error: error instanceof Error ? error.message : 'Gửi comment thất bại',
        retryable: true,
      })
    }
  }

  // Step C: Optional Assign QA/Reviewer
  if (reviewerUsername?.trim() && !opts.skipAssign) {
    try {
      const candidates = await deps.searchAssignableUsers(storyKey, reviewerUsername.trim()).catch(() => [])
      const targetUser = normalizeUserTarget(reviewerUsername, candidates)
      if (!targetUser) {
        warnings.push(`Không tìm thấy tài khoản "${reviewerUsername}" để assign.`)
        steps.push({
          id: 'assign_story_qa',
          label: `Giao kiểm thử cho ${reviewerUsername}`,
          issueKey: storyKey,
          status: 'failed',
          error: `Không tìm thấy user "${reviewerUsername}".`,
          retryable: true,
        })
      } else {
        await deps.assignIssueToUser(storyKey, targetUser)
        deps.recordLocalMutation(storyKey, { assignee: true })
        mutated = true
        steps.push({
          id: 'assign_story_qa',
          label: `Giao kiểm thử cho ${targetUser.displayName || targetUser.name || reviewerUsername}`,
          issueKey: storyKey,
          status: 'done',
          retryable: false,
        })
      }
    } catch (error) {
      steps.push({
        id: 'assign_story_qa',
        label: `Giao kiểm thử cho ${reviewerUsername}`,
        issueKey: storyKey,
        status: 'failed',
        error: error instanceof Error ? error.message : 'Assign thất bại',
        retryable: true,
      })
    }
  }

  return { mutated }
}

export async function completeSubtaskAction(
  input: {
    issueKey: string
    folderKey?: string
    alsoHandoffParentStory?: boolean
    commentOverride?: string
    reviewerUsername?: string | null
    overrideSubtaskGate?: boolean
    overrideVerification?: boolean
    overrideReason?: string
    skipStepIds?: string[]
  },
  depsOverride?: Partial<WorkflowActionsDeps>,
): Promise<WorkflowActionExecutionResult> {
  const deps = { ...defaultWorkflowActionsDeps(), ...depsOverride }
  const subtaskKey = normalizeIssueKey(input.issueKey)
  const policy = deps.readWorkflowPolicy()
  const skipSet = new Set(input.skipStepIds ?? [])
  const warnings: string[] = []
  const steps: WorkflowExecutionStepResult[] = []

  return withActiveSubmission(async () => {
    const ctx = await deps.getTaskContext(subtaskKey)
    const entityKind = classifyWorkflowEntity(ctx.issue.issueType, ctx.issue.subtask)
    if (entityKind !== 'subtask') {
      throw new ApiError(400, `${subtaskKey} không phải Sub-task (loại hiện tại: ${ctx.issue.issueType}).`)
    }

    const parentKey = ctx.parent?.key?.trim().toUpperCase() || null
    const folderKey = (input.folderKey?.trim() || ctx.folderKey || parentKey || subtaskKey).toUpperCase()
    const doneTarget = getTargetStatusForPhase('subtask', 'done', policy)
    let jiraMutated = false
    let subtaskClosed = false

    // Step 1: Close Sub-task -> Done
    const alreadyDone =
      skipSet.has('transition_subtask_done') ||
      isAlreadyAtHandoffStatus({
        statusName: ctx.issue.status,
        statusCategory: ctx.issue.statusCategory,
        kind: 'done',
      }) ||
      matchesWorkflowStatus(ctx.issue.status, doneTarget)

    if (alreadyDone) {
      subtaskClosed = true
      steps.push({
        id: 'transition_subtask_done',
        label: `Đóng Sub-task ${subtaskKey} (${doneTarget})`,
        issueKey: subtaskKey,
        status: 'skipped',
        detail: `${subtaskKey} đã ở "${ctx.issue.status}".`,
        retryable: false,
      })
    } else {
      try {
        const transitions = await deps.getTransitions(subtaskKey)
        const matched = resolveTargetTransition(transitions, doneTarget, { fallbackCategory: 'done' })
        if (!matched) {
          throw new Error(`Không tìm thấy transition "${doneTarget}" trên ${subtaskKey}.`)
        }
        await deps.transitionIssue(subtaskKey, matched.id)
        deps.recordLocalMutation(subtaskKey, { status: matched.toName || doneTarget })
        jiraMutated = true
        subtaskClosed = true
        steps.push({
          id: 'transition_subtask_done',
          label: `Đóng Sub-task ${subtaskKey} -> ${matched.toName || doneTarget}`,
          issueKey: subtaskKey,
          status: 'done',
          detail: `${ctx.issue.status} -> ${matched.toName || doneTarget}`,
          retryable: false,
        })
      } catch (error) {
        steps.push({
          id: 'transition_subtask_done',
          label: `Đóng Sub-task ${subtaskKey} (${doneTarget})`,
          issueKey: subtaskKey,
          status: 'failed',
          error: error instanceof Error ? error.message : 'Đóng Sub-task thất bại',
          retryable: true,
        })
      }
    }

    let commentRedactedCount = 0
    const actionKind: WorkflowExecutionActionKind = input.alsoHandoffParentStory
      ? 'complete_subtask_and_handoff_us'
      : 'complete_subtask'

    if (input.alsoHandoffParentStory) {
      if (!parentKey || !subtaskClosed) {
        steps.push({
          id: 'transition_story_review',
          label: 'Bàn giao US cha sang QC',
          issueKey: parentKey ?? undefined,
          status: 'failed',
          error: !parentKey
            ? `${subtaskKey} không gắn Parent US để bàn giao.`
            : `Chưa bàn giao US cha vì đóng ${subtaskKey} thất bại.`,
          retryable: true,
        })
      } else {
        const parentCtx = await deps.getTaskContext(parentKey)
        const gate = evaluateSubtaskCompletionGate({
          parentKey,
          subtasks: parentCtx.subtasks ?? [],
          currentIssueKey: subtaskKey,
          policy,
        })

        if (!gate.canHandoffParentAfterComplete && !input.overrideSubtaskGate) {
          steps.push({
            id: 'subtask_gate_check',
            label: `Kiểm tra cổng 100% Sub-task (${parentKey})`,
            issueKey: parentKey,
            status: 'failed',
            error: `Còn Sub-task chưa Done: ${gate.remainingSubtasks
              .filter((s) => s.key !== subtaskKey)
              .map((s) => s.key)
              .join(', ')}`,
            retryable: true,
          })
        } else {
          let commentText = input.commentOverride?.trim() || ''
          if (!commentText) {
            const verification = deps.readVerificationReport(folderKey)
            const manifest = await deps
              .buildHydratedManifestDraft({
                issueKey: parentKey,
                folderKey,
                verificationExists: verification.exists && verification.status === 'PASS',
              })
              .catch(() => null)
            const built = buildEnterpriseQcHandoffComment({
              issueKey: parentKey,
              parentKey: null,
              summary: parentCtx.issue.summary,
              manifest,
              verification,
              runtimeSecrets: deps.collectRuntimeSecretsList(),
            })
            commentText = built.comment
            commentRedactedCount = built.redactedCount
          }

          if (input.overrideReason?.trim()) {
            warnings.push(`Override xác nhận bởi Dev: ${input.overrideReason.trim()}`)
          }

          const parentRes = await runParentHandoffSequence({
            storyKey: parentKey,
            storyStatus: parentCtx.issue.status,
            storyStatusCategory: parentCtx.issue.statusCategory,
            policy,
            commentText,
            reviewerUsername: input.reviewerUsername,
            skipTransition: skipSet.has('transition_story_review'),
            skipComment: skipSet.has('comment_story_64'),
            skipAssign: skipSet.has('assign_story_qa'),
            deps,
            steps,
            warnings,
          })
          if (parentRes.mutated) jiraMutated = true
        }
      }
    }

    if (jiraMutated) {
      deps.invalidateActivityCache()
    }

    const anyFailed = steps.some((s) => s.status === 'failed')
    const anyDone = steps.some((s) => s.status === 'done')

    return {
      ok: !anyFailed,
      partialSuccess: anyFailed && anyDone,
      actionKind,
      issueKey: subtaskKey,
      parentKey,
      steps,
      warnings,
      commentRedactedCount,
    }
  })
}

export async function handoffStoryToQcAction(
  input: {
    issueKey: string
    folderKey?: string
    commentOverride?: string
    reviewerUsername?: string | null
    overrideSubtaskGate?: boolean
    overrideVerification?: boolean
    overrideReason?: string
    skipStepIds?: string[]
  },
  depsOverride?: Partial<WorkflowActionsDeps>,
): Promise<WorkflowActionExecutionResult> {
  const deps = { ...defaultWorkflowActionsDeps(), ...depsOverride }
  const storyKey = normalizeIssueKey(input.issueKey)
  const policy = deps.readWorkflowPolicy()
  const skipSet = new Set(input.skipStepIds ?? [])
  const warnings: string[] = []
  const steps: WorkflowExecutionStepResult[] = []

  return withActiveSubmission(async () => {
    const ctx = await deps.getTaskContext(storyKey)
    const entityKind = classifyWorkflowEntity(ctx.issue.issueType, ctx.issue.subtask)
    if (entityKind === 'subtask') {
      throw new ApiError(400, `${storyKey} là Sub-task — hãy dùng complete-subtask thay vì handoff-qc.`)
    }

    const folderKey = (input.folderKey?.trim() || ctx.folderKey || storyKey).toUpperCase()
    const gate =
      (ctx.subtasks?.length ?? 0) > 0
        ? evaluateSubtaskCompletionGate({
            parentKey: storyKey,
            subtasks: ctx.subtasks ?? [],
            policy,
          })
        : null

    if (gate && !gate.allSubtasksDone && !input.overrideSubtaskGate) {
      throw new ApiError(
        400,
        `Chưa đủ 100% Sub-task Done trên ${storyKey}: còn ${gate.remainingSubtasks.map((s) => s.key).join(', ')}.`,
      )
    }

    let verification: VerificationReportSummary
    try {
      verification = deps.readVerificationReport(folderKey)
    } catch {
      verification = {
        folderKey,
        exists: false,
        path: '',
        status: null,
        updatedAt: null,
        checkedCount: 0,
        totalChecks: 0,
        sections: { build: false, test: false, runtime: false, edgeCases: false, bugsFixed: false },
        screenshots: [],
        previewMarkdown: null,
        error: null,
      }
    }

    const manifest = await deps
      .buildHydratedManifestDraft({
        issueKey: storyKey,
        folderKey,
        verificationExists: verification.exists && verification.status === 'PASS',
      })
      .catch(() => null)

    const reopen = detectReopenCycle({
      currentStatus: ctx.issue.status,
      statusCategory: ctx.issue.statusCategory,
      entityKind: 'story',
      policy,
      manifestApprovedAt: manifest?.approvedAt ?? null,
      verificationExists: verification.exists,
      verificationStatus: verification.status,
      verificationUpdatedAt: verification.updatedAt,
      jiraUpdatedAt: ctx.issue.updated,
      labels: ctx.issue.labels,
    })

    if (reopen.reopenDetected && reopen.verificationNeedsRefresh && !input.overrideVerification) {
      throw new ApiError(
        400,
        `${storyKey} đang ở vòng lặp Re-Open và cần cập nhật verification-report.md đạt PASS mới trước khi bàn giao QC.`,
      )
    }

    let commentText = input.commentOverride?.trim() || ''
    let commentRedactedCount = 0
    if (!commentText) {
      const built = buildEnterpriseQcHandoffComment({
        issueKey: storyKey,
        parentKey: ctx.parent?.key ?? null,
        summary: ctx.issue.summary,
        manifest,
        verification,
        runtimeSecrets: deps.collectRuntimeSecretsList(),
      })
      commentText = built.comment
      commentRedactedCount = built.redactedCount
    }

    if (input.overrideReason?.trim()) {
      warnings.push(`Override xác nhận bởi Dev: ${input.overrideReason.trim()}`)
    }

    const handoffRes = await runParentHandoffSequence({
      storyKey,
      storyStatus: ctx.issue.status,
      storyStatusCategory: ctx.issue.statusCategory,
      policy,
      commentText,
      reviewerUsername: input.reviewerUsername,
      skipTransition: skipSet.has('transition_story_review'),
      skipComment: skipSet.has('comment_story_64'),
      skipAssign: skipSet.has('assign_story_qa'),
      deps,
      steps,
      warnings,
    })

    if (handoffRes.mutated) {
      deps.invalidateActivityCache()
    }

    const anyFailed = steps.some((s) => s.status === 'failed')
    const anyDone = steps.some((s) => s.status === 'done')

    return {
      ok: !anyFailed,
      partialSuccess: anyFailed && anyDone,
      actionKind: 'handoff_qc',
      issueKey: storyKey,
      parentKey: ctx.parent?.key ?? null,
      steps,
      warnings,
      commentRedactedCount,
    }
  })
}

export type CreateGitLabMrActionResult = {
  ok: boolean
  created: boolean
  repoId: string
  projectId: string
  targetKind: 'develop' | 'staging'
  mr: GitLabMergeRequestInspection
  redactedCount: number
  preStagingGate: PreStagingGateResult | null
  warnings: string[]
}

export async function createGitLabMrAction(
  input: {
    issueKey: string
    repoId: string
    targetKind: 'develop' | 'staging'
    sourceBranch?: string
    targetBranch?: string
    isDraft?: boolean
    titleOverride?: string
    descriptionOverride?: string
    pushBranch?: boolean
    folderKey?: string
    impactNote?: string
  },
  depsOverride?: Partial<WorkflowActionsDeps>,
): Promise<CreateGitLabMrActionResult> {
  const deps = { ...defaultWorkflowActionsDeps(), ...depsOverride }
  const issueKey = normalizeIssueKey(input.issueKey)
  const policy = deps.readWorkflowPolicy()
  const configRepos = getConfig().repos
  const repo = configRepos.find((r) => r.id === input.repoId.trim())
  if (!repo) {
    throw new ApiError(400, `Repo "${input.repoId}" không tồn tại trong workspace.config.json`)
  }

  const runtime = deps.resolveGitLabRuntimeConfig()
  if (!runtime.configured) {
    throw new ApiError(400, 'Chưa cấu hình GITLAB_BASE_URL và GITLAB_PAT trong Cài đặt.')
  }

  const ctx = await deps.getTaskContext(issueKey)
  const folderKey = (input.folderKey?.trim() || ctx.folderKey || issueKey).toUpperCase()
  const isStaging = input.targetKind === 'staging'
  const targetBranch =
    input.targetBranch?.trim() || (isStaging ? policy.branches.staging : policy.branches.develop)

  let sourceBranch = input.sourceBranch?.trim() || ''
  if (!sourceBranch && repo.path) {
    const opState = await detectGitOperationState(repo.path).catch(() => null)
    sourceBranch = opState?.currentBranch && opState.currentBranch !== 'HEAD' ? opState.currentBranch : ''
  }
  if (!sourceBranch) sourceBranch = ctx.suggestedBranch

  const conflictSuffix = policy.branches.conflictSuffix.toLowerCase()
  if (isStaging && sourceBranch.toLowerCase().endsWith(conflictSuffix)) {
    throw new ApiError(
      400,
      `Cấm tạo MR lên ${policy.branches.staging} từ nhánh xử lý conflict "${sourceBranch}". Hãy dùng nhánh task gốc hoặc tách nhánh sạch ${policy.branches.cleanRebuildSuffix}.`,
    )
  }

  let preStagingGate: PreStagingGateResult | null = null
  const warnings: string[] = []
  if (isStaging) {
    preStagingGate = await deps.evaluatePreStagingGate(repo.path, {
      branchName: sourceBranch,
      expectedIssueKey: issueKey,
      policy,
    })
    if (preStagingGate.blocked) {
      const reasons = preStagingGate.checks
        .filter((c) => c.severity === 'fail' && c.blocking)
        .map((c) => c.message)
      throw new ApiError(400, `Pre-Staging Gatekeeper chặn tạo MR Staging: ${reasons.join(' · ')}`, preStagingGate)
    }
    for (const warn of preStagingGate.checks.filter((c) => c.severity === 'warn')) {
      warnings.push(warn.message)
    }
  }

  if (input.pushBranch !== false) {
    const pushRes = await deps.pushGitBranch(repo.path, sourceBranch)
    if (!pushRes.pushed) {
      warnings.push(pushRes.message)
    }
  }

  const project = await deps.resolveGitLabProjectId(repo.path, { repoId: repo.id })
  const verification = deps.readVerificationReport(folderKey)
  const manifest = await deps
    .buildHydratedManifestDraft({
      issueKey: ctx.parent?.key && ctx.issue.subtask ? ctx.parent.key : issueKey,
      parentKey: ctx.parent?.key ?? null,
      folderKey,
      verificationExists: verification.exists && verification.status === 'PASS',
    })
    .catch(() => null)

  const runtimeSecrets = deps.collectRuntimeSecretsList()
  const templateBuilt = buildEnterpriseMrPayload({
    issueKey,
    parentKey: ctx.parent?.key ?? null,
    summary: ctx.issue.summary,
    jiraUrl: ctx.issue.url,
    sourceBranch,
    targetBranch,
    isStagingTarget: isStaging,
    isDraft: input.isDraft ?? false,
    mrTitleFormat: policy.mrTitleFormat ?? 'bracket',
    dependsOnIssueKey: manifest?.dependsOnIssueKey ?? null,
    repoName: repo.name,
    manifest,
    verification,
    impactNote: input.impactNote,
    runtimeSecrets,
  })

  const finalTitle = input.titleOverride?.trim()
    ? redactText(input.titleOverride.trim(), { runtimeSecrets, includeEmailsAndPaths: false }).trim()
    : templateBuilt.title
  const finalDescription = input.descriptionOverride?.trim()
    ? redactText(input.descriptionOverride.trim(), { runtimeSecrets, includeEmailsAndPaths: false }).trim()
    : templateBuilt.description

  const createdRes = await deps.createMergeRequest(project.projectId, {
    sourceBranch,
    targetBranch,
    title: finalTitle,
    description: finalDescription,
    isDraft: input.isDraft,
  })
  const inspection = await deps.getMergeRequestInspection(project.projectId, createdRes.mr.iid)

  return {
    ok: true,
    created: createdRes.created,
    repoId: repo.id,
    projectId: project.projectId,
    targetKind: input.targetKind,
    mr: inspection,
    redactedCount: templateBuilt.redactedCount,
    preStagingGate,
    warnings,
  }
}

export async function revertGitLabMrAction(
  input: { repoId: string; mrIid: number; targetBranch?: string },
  depsOverride?: Partial<WorkflowActionsDeps>,
): Promise<GitLabRevertResult> {
  const deps = { ...defaultWorkflowActionsDeps(), ...depsOverride }
  const policy = deps.readWorkflowPolicy()
  const repo = getConfig().repos.find((r) => r.id === input.repoId.trim())
  if (!repo) {
    throw new ApiError(400, `Repo "${input.repoId}" không tồn tại trong workspace.config.json`)
  }
  const project = await deps.resolveGitLabProjectId(repo.path, { repoId: repo.id })
  const targetBranch = input.targetBranch?.trim() || policy.branches.staging
  return deps.revertMergeRequest(project.projectId, input.mrIid, targetBranch)
}

export type CreateDualMrsResult = {
  ok: boolean
  issueKey: string
  repoId: string
  projectId: string
  devBranch: string
  sourceBranch: string
  devMr: GitLabMergeRequestInspection
  stagingMr: GitLabMergeRequestInspection
  jiraCommented: boolean
  redactedCount: number
  warnings: string[]
}

/**
 * Mục 3 quy trình Diverged Develop:
 * 1. Đồng bộ (cherry-pick) nhánh `-dev` từ nhánh gốc (nếu `syncDevBranch !== false`).
 * 2. Push nhánh gốc + nhánh `-dev`.
 * 3. Mở song song MR `-dev -> develop` và MR `nhánh gốc -> staging` ở dạng `Draft: ...`.
 * 4. Lưu vào `release-manifests.json` và comment cặp link MR lên Jira (bọc `withActiveSubmission` + `recordLocalMutation`).
 */
export async function createDualMrsAction(
  input: {
    issueKey: string
    repoId: string
    sourceBranch?: string
    devBranch?: string
    baseRef?: string
    commitShas?: string[]
    syncDevBranch?: boolean
    pushBranches?: boolean
    commentOnJira?: boolean
    repoRole?: string
    dependsOnIssueKey?: string | null
    folderKey?: string
    impactNote?: string
  },
  depsOverride?: Partial<WorkflowActionsDeps>,
): Promise<CreateDualMrsResult> {
  const deps = { ...defaultWorkflowActionsDeps(), ...depsOverride }
  const issueKey = normalizeIssueKey(input.issueKey)
  const policy = deps.readWorkflowPolicy()
  const repo = getConfig().repos.find((r) => r.id === input.repoId.trim())
  if (!repo) {
    throw new ApiError(400, `Repo "${input.repoId}" không tồn tại trong workspace.config.json`)
  }

  const runtime = deps.resolveGitLabRuntimeConfig()
  if (!runtime.configured) {
    throw new ApiError(400, 'Chưa cấu hình GITLAB_BASE_URL và GITLAB_PAT trong Cài đặt.')
  }

  const ctx = await deps.getTaskContext(issueKey)
  const folderKey = (input.folderKey?.trim() || ctx.folderKey || issueKey).toUpperCase()
  const devSuffix = policy.branches.devBranchSuffix || '-dev'
  const warnings: string[] = []

  let sourceBranch = input.sourceBranch?.trim() || ''
  if (!sourceBranch && repo.path) {
    const opState = await detectGitOperationState(repo.path).catch(() => null)
    sourceBranch = opState?.currentBranch && opState.currentBranch !== 'HEAD' ? opState.currentBranch : ''
  }
  if (!sourceBranch) sourceBranch = ctx.suggestedBranch
  if (sourceBranch.endsWith(devSuffix)) {
    sourceBranch = sourceBranch.slice(0, -devSuffix.length)
  }
  let devBranch = input.devBranch?.trim() || `${sourceBranch}${devSuffix}`

  if (input.syncDevBranch !== false && repo.path) {
    const syncRes = await deps.syncCherryPickDevBranch({
      repoPath: repo.path,
      sourceBranch,
      baseRef: input.baseRef,
      commitShas: input.commitShas,
      devSuffix,
      fetch: false,
      policy,
    })
    if (syncRes.status === 'conflict') {
      throw new ApiError(
        409,
        `Cherry-pick sang ${syncRes.devBranch} gặp conflict (${syncRes.conflictedFiles.join(', ') || 'kiểm tra IDE'}).`,
        syncRes,
      )
    }
    if (syncRes.status === 'dirty' || syncRes.status === 'in_progress' || syncRes.status === 'error') {
      throw new ApiError(400, syncRes.log.join(' · ') || 'Không thể đồng bộ nhánh -dev', syncRes)
    }
    devBranch = syncRes.devBranch
  }

  if (input.pushBranches !== false) {
    const pushOrig = await deps.pushGitBranch(repo.path, sourceBranch)
    if (!pushOrig.pushed) warnings.push(pushOrig.message)
    const pushDev = await deps.pushGitBranch(repo.path, devBranch)
    if (!pushDev.pushed) warnings.push(pushDev.message)
  }

  const project = await deps.resolveGitLabProjectId(repo.path, { repoId: repo.id })
  const verification = deps.readVerificationReport(folderKey)
  const manifestKey = ctx.parent?.key && ctx.issue.subtask ? ctx.parent.key : issueKey
  const manifest = await deps
    .buildHydratedManifestDraft({
      issueKey: manifestKey,
      parentKey: ctx.parent?.key ?? null,
      folderKey,
      verificationExists: verification.exists && verification.status === 'PASS',
    })
    .catch(() => null)

  const dependsOnIssueKey = input.dependsOnIssueKey?.trim().toUpperCase() || manifest?.dependsOnIssueKey || null
  const runtimeSecrets = deps.collectRuntimeSecretsList()

  const devPayload = buildEnterpriseMrPayload({
    issueKey,
    parentKey: ctx.parent?.key ?? null,
    summary: ctx.issue.summary,
    jiraUrl: ctx.issue.url,
    sourceBranch: devBranch,
    targetBranch: policy.branches.develop,
    isStagingTarget: false,
    isDraft: false,
    mrTitleFormat: policy.mrTitleFormat ?? 'dash',
    dependsOnIssueKey,
    repoName: repo.name,
    manifest,
    verification,
    impactNote: input.impactNote,
    runtimeSecrets,
  })
  const stagingPayload = buildEnterpriseMrPayload({
    issueKey,
    parentKey: ctx.parent?.key ?? null,
    summary: ctx.issue.summary,
    jiraUrl: ctx.issue.url,
    sourceBranch,
    targetBranch: policy.branches.staging,
    isStagingTarget: true,
    isDraft: true,
    mrTitleFormat: policy.mrTitleFormat ?? 'dash',
    dependsOnIssueKey,
    repoName: repo.name,
    manifest,
    verification,
    impactNote: input.impactNote,
    runtimeSecrets,
  })

  const [devCreated, stagingCreated] = await Promise.all([
    deps.createMergeRequest(project.projectId, {
      sourceBranch: devBranch,
      targetBranch: policy.branches.develop,
      title: devPayload.title,
      description: devPayload.description,
      isDraft: false,
    }),
    deps.createMergeRequest(project.projectId, {
      sourceBranch,
      targetBranch: policy.branches.staging,
      title: stagingPayload.title,
      description: stagingPayload.description,
      isDraft: true,
    }),
  ])

  const [devMr, stagingMr] = await Promise.all([
    deps.getMergeRequestInspection(project.projectId, devCreated.mr.iid),
    deps.getMergeRequestInspection(project.projectId, stagingCreated.mr.iid),
  ])

  await deps
    .saveManifestMrLinks(manifestKey, {
      folderKey,
      dependsOnIssueKey,
      devMr: {
        iid: devMr.iid,
        webUrl: devMr.webUrl,
        sourceBranch: devBranch,
        targetBranch: policy.branches.develop,
        repoId: repo.id,
      },
      stagingMr: {
        iid: stagingMr.iid,
        webUrl: stagingMr.webUrl,
        sourceBranch,
        targetBranch: policy.branches.staging,
        isDraft: Boolean(stagingMr.draft),
        repoId: repo.id,
      },
    })
    .catch(() => null)

  let jiraCommented = false
  let commentRedacted = 0
  if (input.commentOnJira !== false) {
    const builtComment = buildDualMrsJiraComment({
      issueKey,
      repoName: repo.name,
      repoRole: input.repoRole,
      devMrUrl: devMr.webUrl,
      stagingMrUrl: stagingMr.webUrl,
      stagingIsDraft: Boolean(stagingMr.draft),
      dependsOnIssueKey,
      runtimeSecrets,
    })
    commentRedacted = builtComment.redactedCount
    await deps.withActiveSubmission(async () => {
      await deps.addComment(issueKey, builtComment.comment)
      deps.recordLocalMutation(issueKey, { commentsAdded: 1 })
      deps.invalidateActivityCache()
    })
    jiraCommented = true
  }

  return {
    ok: true,
    issueKey,
    repoId: repo.id,
    projectId: project.projectId,
    devBranch,
    sourceBranch,
    devMr,
    stagingMr,
    jiraCommented,
    redactedCount: devPayload.redactedCount + stagingPayload.redactedCount + commentRedacted,
    warnings,
  }
}

export type UndraftStagingMrResult = {
  ok: boolean
  issueKey: string
  repoId: string
  mr: GitLabMergeRequestSummary
  audit: PreUndraftAuditResult
}

/**
 * Mục 4 quy trình Diverged Develop:
 * Chỉ mở khóa Bỏ Draft (`PUT /merge_requests/:iid`) khi:
 * 1. Jira đang ở trạng thái Ready Staging (theo `policy.jiraStatuses.story.readyForStaging`).
 * 2. Pre-Undraft Audit (4a/4b/4c) đạt (`readyToUndraft === true`).
 */
export async function undraftStagingMrAction(
  input: {
    issueKey: string
    repoId: string
    mrIid: number
    sourceBranch?: string
    currentTitle?: string
    repoStack?: string | null
  },
  depsOverride?: Partial<WorkflowActionsDeps>,
): Promise<UndraftStagingMrResult> {
  const deps = { ...defaultWorkflowActionsDeps(), ...depsOverride }
  const issueKey = normalizeIssueKey(input.issueKey)
  const policy = deps.readWorkflowPolicy()
  const repo = getConfig().repos.find((r) => r.id === input.repoId.trim())
  if (!repo) {
    throw new ApiError(400, `Repo "${input.repoId}" không tồn tại trong workspace.config.json`)
  }

  const ctx = await deps.getTaskContext(issueKey)
  const readyStagingStatus = policy.jiraStatuses.story.readyForStaging || 'Ready for Staging'
  const currentIssueReady = matchesWorkflowStatus(ctx.issue.status, readyStagingStatus)
  let parentReady = false
  if (!currentIssueReady && ctx.parent?.key && ctx.parent.key !== issueKey) {
    const parentCtx = await deps.getTaskContext(ctx.parent.key).catch(() => null)
    if (parentCtx && matchesWorkflowStatus(parentCtx.issue.status, readyStagingStatus)) {
      parentReady = true
    }
  }
  if (!currentIssueReady && !parentReady) {
    throw new ApiError(
      400,
      `Chỉ được Bỏ Draft khi Jira đang ở trạng thái "${readyStagingStatus}" (hiện tại: "${ctx.issue.status}").`,
    )
  }

  const audit = await deps.evaluatePreUndraftAudit(repo.path, {
    branchName: input.sourceBranch,
    expectedIssueKey: issueKey,
    repoStack: input.repoStack,
    policy,
  })
  if (!audit.readyToUndraft) {
    throw new ApiError(
      400,
      `Pre-Undraft Audit Mục 4 chưa đạt: ${audit.blockingReasons.join(' · ')}`,
      audit,
    )
  }

  const project = await deps.resolveGitLabProjectId(repo.path, { repoId: repo.id })
  const updatedMr = await deps.undraftMergeRequest(project.projectId, input.mrIid, input.currentTitle)

  const manifestKey = ctx.parent?.key && ctx.issue.subtask ? ctx.parent.key : issueKey
  const existingManifest = deps.getStoredManifest(manifestKey)
  if (existingManifest?.stagingMr) {
    await deps
      .saveManifestMrLinks(manifestKey, {
        folderKey: existingManifest.folderKey,
        stagingMr: {
          ...existingManifest.stagingMr,
          isDraft: Boolean(updatedMr.draft),
        },
      })
      .catch(() => null)
  }

  return {
    ok: true,
    issueKey,
    repoId: repo.id,
    mr: updatedMr,
    audit,
  }
}

export type ReplaceStagingMrResult = {
  ok: boolean
  issueKey: string
  repoId: string
  newMr: GitLabMergeRequestInspection
  closedOldMr: GitLabMergeRequestSummary | null
  jiraCommented: boolean
  warnings: string[]
}

/**
 * Mục 3 quy trình Diverged Develop:
 * Khi dùng nhánh `-staging` để gỡ conflict với `origin/staging`, mở MR Draft mới từ `-staging`,
 * đóng MR cũ (`state_event: 'close'`) và cập nhật link mới trên ticket Jira.
 */
export async function replaceStagingMrWithConflictBranchAction(
  input: {
    issueKey: string
    repoId: string
    stagingConflictBranch: string
    oldMrIid?: number
    pushBranch?: boolean
    commentOnJira?: boolean
    repoRole?: string
    folderKey?: string
  },
  depsOverride?: Partial<WorkflowActionsDeps>,
): Promise<ReplaceStagingMrResult> {
  const deps = { ...defaultWorkflowActionsDeps(), ...depsOverride }
  const issueKey = normalizeIssueKey(input.issueKey)
  const policy = deps.readWorkflowPolicy()
  const repo = getConfig().repos.find((r) => r.id === input.repoId.trim())
  if (!repo) {
    throw new ApiError(400, `Repo "${input.repoId}" không tồn tại trong workspace.config.json`)
  }

  const warnings: string[] = []
  if (input.pushBranch !== false) {
    const pushRes = await deps.pushGitBranch(repo.path, input.stagingConflictBranch)
    if (!pushRes.pushed) warnings.push(pushRes.message)
  }

  const ctx = await deps.getTaskContext(issueKey)
  const folderKey = (input.folderKey?.trim() || ctx.folderKey || issueKey).toUpperCase()
  const manifestKey = ctx.parent?.key && ctx.issue.subtask ? ctx.parent.key : issueKey
  const project = await deps.resolveGitLabProjectId(repo.path, { repoId: repo.id })
  const verification = deps.readVerificationReport(folderKey)
  const manifest = await deps
    .buildHydratedManifestDraft({
      issueKey: manifestKey,
      parentKey: ctx.parent?.key ?? null,
      folderKey,
      verificationExists: verification.exists && verification.status === 'PASS',
    })
    .catch(() => null)
  const runtimeSecrets = deps.collectRuntimeSecretsList()

  const payload = buildEnterpriseMrPayload({
    issueKey,
    parentKey: ctx.parent?.key ?? null,
    summary: ctx.issue.summary,
    jiraUrl: ctx.issue.url,
    sourceBranch: input.stagingConflictBranch,
    targetBranch: policy.branches.staging,
    isStagingTarget: true,
    isDraft: true,
    mrTitleFormat: policy.mrTitleFormat ?? 'dash',
    dependsOnIssueKey: manifest?.dependsOnIssueKey ?? null,
    repoName: repo.name,
    manifest,
    verification,
    runtimeSecrets,
  })

  const created = await deps.createMergeRequest(project.projectId, {
    sourceBranch: input.stagingConflictBranch,
    targetBranch: policy.branches.staging,
    title: payload.title,
    description: payload.description,
    isDraft: true,
  })
  const newMr = await deps.getMergeRequestInspection(project.projectId, created.mr.iid)

  let closedOldMr: GitLabMergeRequestSummary | null = null
  if (typeof input.oldMrIid === 'number' && input.oldMrIid > 0 && input.oldMrIid !== newMr.iid) {
    closedOldMr = await deps.closeMergeRequest(project.projectId, input.oldMrIid).catch((err) => {
      warnings.push(`Không thể đóng MR cũ !${input.oldMrIid}: ${err instanceof Error ? err.message : 'unknown'}`)
      return null
    })
  }

  await deps
    .saveManifestMrLinks(manifestKey, {
      folderKey,
      stagingMr: {
        iid: newMr.iid,
        webUrl: newMr.webUrl,
        sourceBranch: input.stagingConflictBranch,
        targetBranch: policy.branches.staging,
        isDraft: Boolean(newMr.draft),
        repoId: repo.id,
      },
    })
    .catch(() => null)

  let jiraCommented = false
  if (input.commentOnJira !== false) {
    const builtComment = buildDualMrsJiraComment({
      issueKey,
      repoName: repo.name,
      repoRole: input.repoRole,
      stagingMrUrl: newMr.webUrl,
      stagingIsDraft: Boolean(newMr.draft),
      replacedOldMrUrl: closedOldMr?.webUrl ?? null,
      dependsOnIssueKey: manifest?.dependsOnIssueKey ?? null,
      runtimeSecrets,
    })
    await deps.withActiveSubmission(async () => {
      await deps.addComment(issueKey, builtComment.comment)
      deps.recordLocalMutation(issueKey, { commentsAdded: 1 })
      deps.invalidateActivityCache()
    })
    jiraCommented = true
  }

  return {
    ok: true,
    issueKey,
    repoId: repo.id,
    newMr,
    closedOldMr,
    jiraCommented,
    warnings,
  }
}

export async function promoteToStagingAction(
  input: {
    issueKey: string
    tagName: string
    repoIds?: string[]
    mrUrls?: string[]
    notes?: string
    commentOverride?: string
    folderKey?: string
    skipStepIds?: string[]
  },
  depsOverride?: Partial<WorkflowActionsDeps>,
): Promise<WorkflowActionExecutionResult & { qcTag: string }> {
  const deps = { ...defaultWorkflowActionsDeps(), ...depsOverride }
  const storyKey = normalizeIssueKey(input.issueKey)
  const policy = deps.readWorkflowPolicy()
  const tagName = input.tagName.trim()
  if (!isValidQcTag(tagName, policy)) {
    throw new ApiError(400, `QC tag "${tagName}" không khớp pattern ${policy.tags.qcPattern}`)
  }

  const skipSet = new Set(input.skipStepIds ?? [])
  const steps: WorkflowExecutionStepResult[] = []
  const warnings: string[] = []

  return withActiveSubmission(async () => {
    const ctx = await deps.getTaskContext(storyKey)
    const folderKey = (input.folderKey?.trim() || ctx.folderKey || storyKey).toUpperCase()
    const targetStatus = getTargetStatusForPhase('story', 'onStaging', policy)
    const stagingBranch = policy.branches.staging
    let jiraMutated = false

    // Step 1: Create QC tag (GitLab API if configured, else local git tag) + persist to release-manifests.json
    if (skipSet.has('create_qc_tag')) {
      steps.push({
        id: 'create_qc_tag',
        label: `Gắn Tag ${tagName}`,
        issueKey: storyKey,
        status: 'skipped',
        detail: 'Đã thực hiện ở lượt trước.',
        retryable: false,
      })
    } else {
      try {
        const configRepos = getConfig().repos
        const filterSet = input.repoIds?.length ? new Set(input.repoIds.map((r) => r.trim())) : null
        const targetRepos = filterSet ? configRepos.filter((r) => filterSet.has(r.id)) : configRepos
        const glRuntime = deps.resolveGitLabRuntimeConfig()

        if (glRuntime.configured && targetRepos.length > 0) {
          for (const repo of targetRepos) {
            const proj = await deps.resolveGitLabProjectId(repo.path, { repoId: repo.id })
            await deps.createRepositoryTag(proj.projectId, {
              tagName,
              ref: stagingBranch,
              message: `Staging release tag ${tagName} (${storyKey})`,
            })
          }
        } else if (targetRepos.length > 0) {
          for (const repo of targetRepos) {
            const localRes = await deps.createLocalGitTag(repo.path, {
              tagName,
              ref: stagingBranch,
              message: `Staging release tag ${tagName} (${storyKey})`,
              push: true,
            })
            if (!localRes.created && !localRes.alreadyExisted) {
              throw new Error(localRes.message)
            }
          }
        }

        await deps.saveManifestQcTag(storyKey, tagName, { folderKey })
        steps.push({
          id: 'create_qc_tag',
          label: `Gắn Tag ${tagName} & lưu Manifest`,
          issueKey: storyKey,
          status: 'done',
          detail: glRuntime.configured
            ? `Đã gắn tag ${tagName} trên GitLab nhánh ${stagingBranch}.`
            : `Đã gắn tag ${tagName} ở local Git.`,
          retryable: false,
        })
      } catch (error) {
        steps.push({
          id: 'create_qc_tag',
          label: `Gắn Tag ${tagName}`,
          issueKey: storyKey,
          status: 'failed',
          error: error instanceof Error ? error.message : 'Tạo tag QC thất bại',
          retryable: true,
        })
      }
    }

    // Step 2: Transition User Story -> On Staging
    if (skipSet.has('transition_story_on_staging') || matchesWorkflowStatus(ctx.issue.status, targetStatus)) {
      steps.push({
        id: 'transition_story_on_staging',
        label: `Chuyển ${storyKey} sang "${targetStatus}"`,
        issueKey: storyKey,
        status: 'skipped',
        detail: skipSet.has('transition_story_on_staging')
          ? 'Đã thực hiện ở lượt trước.'
          : `${storyKey} đã ở "${ctx.issue.status}".`,
        retryable: false,
      })
    } else {
      try {
        const transitions = await deps.getTransitions(storyKey)
        const matched = resolveTargetTransition(transitions, targetStatus)
        if (!matched) {
          throw new Error(`Không tìm thấy transition "${targetStatus}" trên ${storyKey}.`)
        }
        await deps.transitionIssue(storyKey, matched.id)
        deps.recordLocalMutation(storyKey, { status: matched.toName || targetStatus })
        jiraMutated = true
        steps.push({
          id: 'transition_story_on_staging',
          label: `Chuyển ${storyKey} sang "${matched.toName || targetStatus}"`,
          issueKey: storyKey,
          status: 'done',
          detail: `${ctx.issue.status} -> ${matched.toName || targetStatus}`,
          retryable: false,
        })
      } catch (error) {
        steps.push({
          id: 'transition_story_on_staging',
          label: `Chuyển ${storyKey} sang "${targetStatus}"`,
          issueKey: storyKey,
          status: 'failed',
          error: error instanceof Error ? error.message : 'Chuyển trạng thái On Staging thất bại',
          retryable: true,
        })
      }
    }

    // Step 3: Post Jira Comment Tag (filtered 100% through secret-guard.ts)
    let commentRedactedCount = 0
    if (skipSet.has('comment_story_qc_tag')) {
      steps.push({
        id: 'comment_story_qc_tag',
        label: `Comment Tag QC lên ${storyKey}`,
        issueKey: storyKey,
        status: 'skipped',
        detail: 'Đã thực hiện ở lượt trước.',
        retryable: false,
      })
    } else {
      try {
        const built = buildQcTagJiraComment({
          issueKey: storyKey,
          tagName,
          stagingStatusName: targetStatus,
          mrUrls: input.mrUrls,
          notes: input.notes,
          runtimeSecrets: deps.collectRuntimeSecretsList(),
        })
        commentRedactedCount = built.redactedCount
        const safeComment = input.commentOverride?.trim()
          ? redactText(input.commentOverride.trim(), {
              runtimeSecrets: deps.collectRuntimeSecretsList(),
              includeEmailsAndPaths: false,
            }).trim()
          : built.comment

        await deps.addComment(storyKey, safeComment)
        deps.recordLocalMutation(storyKey, { commentsAdded: 1 })
        jiraMutated = true
        steps.push({
          id: 'comment_story_qc_tag',
          label: `Đăng Comment Tag ${tagName} lên ${storyKey}`,
          issueKey: storyKey,
          status: 'done',
          detail: 'Đã lọc Secret Guard và đăng lên Jira.',
          retryable: false,
        })
      } catch (error) {
        steps.push({
          id: 'comment_story_qc_tag',
          label: `Đăng Comment Tag ${tagName} lên ${storyKey}`,
          issueKey: storyKey,
          status: 'failed',
          error: error instanceof Error ? error.message : 'Gửi comment tag QC thất bại',
          retryable: true,
        })
      }
    }

    if (jiraMutated) {
      deps.invalidateActivityCache()
    }

    const anyFailed = steps.some((s) => s.status === 'failed')
    const anyDone = steps.some((s) => s.status === 'done')

    return {
      ok: !anyFailed,
      partialSuccess: anyFailed && anyDone,
      actionKind: 'promote_staging',
      issueKey: storyKey,
      parentKey: ctx.parent?.key ?? null,
      qcTag: tagName,
      steps,
      warnings,
      commentRedactedCount,
    }
  })
}
