import fs from 'node:fs'
import path from 'node:path'
import { getConfig, normalizeIssueKey } from '../config'
import { buildBranchSlug } from '../utils/slugify'
import {
  isPastStagingCutoff,
  type CutoffEvaluation,
  type WorkflowPolicy,
} from '../utils/workflow-policy'
import {
  auditBranchContamination,
  detectGitOperationState,
  evaluatePreStagingGate,
  scanRepoTags,
  type BranchContaminationAudit,
  type InProgressGitOperation,
  type PreStagingGateResult,
  type RepoTagScanResult,
} from './git-guard.service'
import {
  findLatestMergeRequest,
  getMergeRequestInspection,
  resolveGitLabProjectId,
  resolveGitLabRuntimeConfig,
  type GitLabMergeRequestInspection,
} from '../connectors/gitlab.connector'
import {
  buildHydratedManifestDraft,
  getStoredManifest,
  type ReleaseManifestRecord,
} from './release-manifest.service'
import {
  readVerificationReport,
  type VerificationReportSummary,
} from './taskpack.service'
import { readWorkflowPolicy } from './workflow-policy.service'
import {
  classifyWorkflowEntity,
  detectReopenCycle,
  evaluateSubtaskCompletionGate,
  matchesWorkflowStatus,
  type ParentSubtaskGate,
  type ReopenDetectionResult,
  type WorkflowEntityKind,
} from '../utils/jira-workflow-machine'
import { getTaskContext, type TaskContext } from './jira.service'
import { getLiveActiveHotfixes } from './jira-sync.service'
import { resolveEffectiveStgFreeze, type LiveHotfixTicket } from '../utils/hotfix-rules'

export type WorkflowStepId =
  | 'branch'
  | 'code'
  | 'develop'
  | 'manifest'
  | 'staging'
  | 'qa'
  | 'release'

export type WorkflowStepStatus = 'done' | 'current' | 'pending' | 'blocked'

export type WorkflowStepItem = {
  id: WorkflowStepId
  label: string
  status: WorkflowStepStatus
  detail?: string
}

export type PreflightChipSeverity = 'pass' | 'warn' | 'fail'

export type PreflightChipAction =
  | 'create_guarded_branch'
  | 'create_conflict_branch'
  | 'rebuild_v2'
  | 'abort_git_op'
  | 'review_manifest'
  | 'audit_staging'
  | 'scan_tags'
  | 'open_settings'
  | 'start_task'
  | 'complete_subtask'
  | 'complete_subtask_and_handoff_us'
  | 'handoff_qc'
  | 'create_dev_mr'
  | 'create_stg_mr'
  | 'create_dual_mrs'
  | 'undraft_staging_mr'
  | 'replace_staging_mr'
  | 'check_dependency'
  | 'sync_dev_branch'
  | 'create_staging_conflict_branch'
  | 'promote_staging'
  | 'open_gitlab_mr'
  | 'configure_gitlab'

export type PreflightChip = {
  id: string
  label: string
  severity: PreflightChipSeverity
  message: string
  action?: PreflightChipAction
  actionLabel?: string
}

export type NextBestActionKind = PreflightChipAction | 'copy_kickoff_hint'

export type NextBestActionTone = 'primary' | 'warning' | 'danger' | 'success' | 'neutral'

export type NextBestAction = {
  id: string
  kind: NextBestActionKind
  label: string
  description: string
  tone: NextBestActionTone
  disabled?: boolean
}

export type RepoWorkflowSnapshot = {
  repoId: string
  repoName: string
  repoPath: string
  exists: boolean
  expectedBranch: string
  isHotfix: boolean
  currentBranch: string | null
  branchExistsForIssue: boolean
  dirty: boolean
  dirtyFilesCount: number
  inProgress: InProgressGitOperation
  conflictedFiles: string[]
  contamination: BranchContaminationAudit | null
  tagScan: RepoTagScanResult
}

export type TaskWorkflowState = {
  enabled: boolean
  issueKey: string
  folderKey: string
  entityKind: WorkflowEntityKind
  currentStatus: string | null
  parentKey: string | null
  isHotfix: boolean
  policySummary: {
    profileName: string
    developBranch: string
    stagingBranch: string
    productionBranch: string
    defaultFeaturePrefix: string
    defaultBugfixPrefix: string
  }
  steps: WorkflowStepItem[]
  chips: PreflightChip[]
  nextBestAction: NextBestAction | null
  secondaryActions: NextBestAction[]
  cutoff: CutoffEvaluation
  repos: RepoWorkflowSnapshot[]
  verification: {
    exists: boolean
    status: string | null
    checkedCount: number
    totalChecks: number
  }
  manifest: ReleaseManifestRecord | null
  parentSubtaskGate: ParentSubtaskGate | null
  reopen: ReopenDetectionResult
  gitlab: {
    configured: boolean
    baseUrl: string | null
    developMr: GitLabMergeRequestInspection | null
    stagingMr: GitLabMergeRequestInspection | null
    preStagingGate: PreStagingGateResult | null
    warnings: string[]
  }
  evaluatedAt: string
}

export type ResolveTaskWorkflowInput = {
  issueKey: string
  folderKey: string
  summary?: string
  issueType?: string
  isSubtask?: boolean
  currentStatus?: string | null
  statusCategory?: string | null
  parentKey?: string | null
  labels?: readonly string[]
  jiraUpdatedAt?: string | null
  policy: WorkflowPolicy
  repos: RepoWorkflowSnapshot[]
  verification: Pick<VerificationReportSummary, 'exists' | 'status' | 'checkedCount' | 'totalChecks'> & {
    updatedAt?: string | null
  }
  manifest: ReleaseManifestRecord | null
  parentSubtaskGate?: ParentSubtaskGate | null
  gitlab?: {
    configured: boolean
    baseUrl?: string | null
    developMr?: GitLabMergeRequestInspection | null
    stagingMr?: GitLabMergeRequestInspection | null
    preStagingGate?: PreStagingGateResult | null
    warnings?: string[]
  }
  liveHotfixes?: readonly LiveHotfixTicket[]
  now?: Date
}

function isHotfixIssue(issueType: string | undefined, policy: WorkflowPolicy): boolean {
  const target = policy.jiraStatuses.hotfixIssueType.trim().toLowerCase()
  const actual = (issueType ?? '').trim().toLowerCase()
  return Boolean(target && actual && (actual === target || actual.includes('hotfix')))
}

/**
 * Pure deterministic WorkflowStateResolver (DO-069).
 * Frontend renders strictly from this contract without duplicating business policy logic.
 */
export function resolveTaskWorkflowState(input: ResolveTaskWorkflowInput): TaskWorkflowState {
  const { issueKey, folderKey, policy, repos, verification, manifest } = input
  const now = input.now ?? new Date()
  const hotfix = isHotfixIssue(input.issueType, policy)
  const entityKind = classifyWorkflowEntity(input.issueType, input.isSubtask)
  const parentSubtaskGate = input.parentSubtaskGate ?? null
  const reopen = detectReopenCycle({
    currentStatus: input.currentStatus,
    statusCategory: input.statusCategory,
    entityKind,
    policy,
    manifestApprovedAt: manifest?.approvedAt ?? null,
    verificationExists: verification.exists,
    verificationStatus: verification.status,
    verificationUpdatedAt: verification.updatedAt ?? null,
    jiraUpdatedAt: input.jiraUpdatedAt ?? null,
    labels: input.labels,
  })
  const cutoff = isPastStagingCutoff(policy, now)
  const gitlabSummary: TaskWorkflowState['gitlab'] = {
    configured: Boolean(input.gitlab?.configured),
    baseUrl: input.gitlab?.baseUrl ?? null,
    developMr: input.gitlab?.developMr ?? null,
    stagingMr: input.gitlab?.stagingMr ?? null,
    preStagingGate: input.gitlab?.preStagingGate ?? null,
    warnings: input.gitlab?.warnings ?? [],
  }

  const policySummary = {
    profileName: policy.profileName,
    developBranch: policy.branches.develop,
    stagingBranch: policy.branches.staging,
    productionBranch: policy.branches.production,
    defaultFeaturePrefix: policy.branches.defaultFeaturePrefix,
    defaultBugfixPrefix: policy.branches.defaultBugfixPrefix,
  }

  if (!policy.enabled) {
    return {
      enabled: false,
      issueKey,
      folderKey,
      entityKind,
      currentStatus: input.currentStatus ?? null,
      parentKey: input.parentKey ?? null,
      isHotfix: hotfix,
      policySummary,
      steps: [],
      chips: [],
      nextBestAction: null,
      secondaryActions: [],
      cutoff,
      repos,
      verification: {
        exists: verification.exists,
        status: verification.status,
        checkedCount: verification.checkedCount,
        totalChecks: verification.totalChecks,
      },
      manifest,
      parentSubtaskGate,
      reopen,
      gitlab: gitlabSummary,
      evaluatedAt: now.toISOString(),
    }
  }

  const existingRepos = repos.filter((r) => r.exists)
  const conflictRepo = existingRepos.find((r) => r.inProgress !== null)
  const contaminatedRepo = existingRepos.find((r) => r.contamination && !r.contamination.clean)
  const branchReadyCount = existingRepos.filter((r) => r.branchExistsForIssue).length
  const anyBranchCreated = branchReadyCount > 0
  const allBranchesCreated = existingRepos.length > 0 && branchReadyCount === existingRepos.length
  const dirtyRepo = existingRepos.find((r) => r.dirty)

  const verificationPassed = verification.exists && verification.status === 'PASS'
  const manifestApproved = Boolean(manifest?.approvedByUser)
  const migrationNeedsRollback = Boolean(
    policy.approvals.requireRollbackForMigration &&
      manifest?.migration.hasMigration &&
      !manifest.rollbackPlan.trim() &&
      !manifest.migration.rollbackSteps.trim(),
  )
  const qcTagFound = existingRepos.map((r) => r.tagScan.latestQcTag).find(Boolean) ?? null
  const prodTagFound = existingRepos.map((r) => r.tagScan.previousStableProdTag).find(Boolean) ?? null

  // 1. Evaluate Silent Guardrail Chips
  const chips: PreflightChip[] = []

  if (conflictRepo) {
    chips.push({
      id: 'git_in_progress',
      label: `Git ${conflictRepo.inProgress} conflict`,
      severity: 'fail',
      message: `${conflictRepo.repoName}: đang dừng ${conflictRepo.inProgress} (${conflictRepo.conflictedFiles.length} file conflict). Xử lý trong IDE hoặc Abort.`,
      action: 'abort_git_op',
      actionLabel: `Abort ${conflictRepo.inProgress}`,
    })
  } else {
    chips.push({
      id: 'git_in_progress',
      label: 'Không conflict dở',
      severity: 'pass',
      message: 'Các repo đều không có merge/cherry-pick dở dang.',
    })
  }

  if (contaminatedRepo) {
    chips.push({
      id: 'branch_hygiene',
      label: 'Nhánh nhiễm develop',
      severity: 'fail',
      message: `${contaminatedRepo.repoName}: nhánh "${contaminatedRepo.currentBranch ?? contaminatedRepo.expectedBranch}" chứa ${contaminatedRepo.contamination?.suspiciousCommits.length ?? 0} commit từ ${policy.branches.develop}.`,
      action: 'rebuild_v2',
      actionLabel: `Tách nhánh ${policy.branches.cleanRebuildSuffix}`,
    })
  } else if (anyBranchCreated) {
    chips.push({
      id: 'branch_hygiene',
      label: `Nhánh sạch từ ${hotfix ? prodTagFound ?? 'Prod tag' : policy.branches.staging}`,
      severity: 'pass',
      message: `Nhánh task không nhiễm commit từ ${policy.branches.develop}.`,
    })
  } else {
    chips.push({
      id: 'branch_hygiene',
      label: 'Chưa tạo nhánh task',
      severity: 'warn',
      message: hotfix
        ? `Chưa tạo nhánh ${policy.branches.allowedPrefixes.includes('hotfix') ? 'hotfix' : policy.branches.defaultBugfixPrefix} từ Prod tag.`
        : `Chưa tạo nhánh chuẩn từ ${policy.branches.staging}.`,
      action: 'create_guarded_branch',
      actionLabel: 'Tạo nhánh chuẩn',
    })
  }

  if (dirtyRepo) {
    chips.push({
      id: 'working_tree',
      label: `${dirtyRepo.repoName} còn file chưa commit`,
      severity: 'warn',
      message: `${dirtyRepo.dirtyFilesCount} file đang thay đổi chưa commit trên ${dirtyRepo.repoName}.`,
    })
  }

  if (verificationPassed) {
    chips.push({
      id: 'verification',
      label: 'Verification PASS',
      severity: 'pass',
      message: `verification-report.md đạt PASS (${verification.checkedCount}/${verification.totalChecks}).`,
    })
  } else {
    chips.push({
      id: 'verification',
      label: verification.exists ? `Verification ${verification.status ?? 'PENDING'}` : 'Chưa có Verification Report',
      severity: verification.status === 'BLOCKED' ? 'fail' : 'warn',
      message: verification.exists
        ? `Báo cáo kiểm chứng hiện đang ở trạng thái ${verification.status ?? 'UNKNOWN'}.`
        : 'Chưa thấy .ai/tasks/<folderKey>/verification-report.md.',
    })
  }

  if (migrationNeedsRollback) {
    chips.push({
      id: 'manifest_migration',
      label: 'Thiếu Rollback Plan cho Migration',
      severity: 'fail',
      message: 'Phát hiện thay đổi Migration/SQL nhưng chưa có Rollback Plan theo Policy.',
      action: 'review_manifest',
      actionLabel: 'Bổ sung Rollback',
    })
  } else if (manifestApproved) {
    chips.push({
      id: 'manifest_status',
      label: 'Manifest đã duyệt',
      severity: 'pass',
      message: 'Deployment Manifest đã được xác nhận và xuất an toàn.',
      action: 'review_manifest',
      actionLabel: 'Xem lại',
    })
  } else {
    chips.push({
      id: 'manifest_status',
      label: manifest?.aiDraftUsed ? 'AI Manifest Draft sẵn sàng' : 'Chưa duyệt Manifest',
      severity: 'warn',
      message: manifest?.aiDraftUsed
        ? 'AI đã tạo nháp deployment-manifest.draft.json — mở Review để xác nhận.'
        : 'Cần xác nhận Deployment & Rollback Manifest trước khi lên Staging.',
      action: 'review_manifest',
      actionLabel: 'Duyệt Manifest',
    })
  }

  if (cutoff.isPastCutoff) {
    chips.push({
      id: 'staging_cutoff',
      label: cutoff.shouldBlock ? 'Quá Cutoff Staging (Chặn)' : 'Quá mốc Cutoff Staging',
      severity: cutoff.shouldBlock ? 'fail' : 'warn',
      message: cutoff.reason ?? `Đã qua mốc cutoff ${cutoff.cutoffTimeLabel}`,
    })
  }

  chips.push({
    id: 'tag_baseline',
    label: qcTagFound || prodTagFound ? `Tags: ${qcTagFound ?? '—'} · ${prodTagFound ?? '—'}` : 'Chưa thấy QC/Prod tag',
    severity: prodTagFound ? 'pass' : 'warn',
    message: `QC tag mới nhất: ${qcTagFound ?? 'chưa có'} · Prod tag gần nhất: ${prodTagFound ?? 'chưa có'}.`,
    action: 'scan_tags',
    actionLabel: 'Quét Tag',
  })

  if (parentSubtaskGate) {
    if (parentSubtaskGate.allSubtasksDone) {
      chips.push({
        id: 'subtask_gate',
        label: `Sub-task ${parentSubtaskGate.doneCount}/${parentSubtaskGate.totalSubtasks}`,
        severity: 'pass',
        message: `100% Sub-task của ${parentSubtaskGate.parentKey} đã Done.`,
      })
    } else if (entityKind === 'subtask' && parentSubtaskGate.canHandoffParentAfterComplete) {
      chips.push({
        id: 'subtask_gate',
        label: `Sub-task cuối (${parentSubtaskGate.doneCount}/${parentSubtaskGate.totalSubtasks})`,
        severity: 'pass',
        message: `Đóng ${issueKey} sẽ hoàn tất 100% Sub-task của ${parentSubtaskGate.parentKey} để gộp bàn giao QC.`,
        action: 'complete_subtask_and_handoff_us',
        actionLabel: 'Gộp bàn giao 6.4',
      })
    } else {
      const remainingList = parentSubtaskGate.remainingSubtasks.map((s) => s.key).join(', ')
      chips.push({
        id: 'subtask_gate',
        label: `Còn ${parentSubtaskGate.remainingSubtasks.length} sub-task chưa Done`,
        severity: entityKind === 'story' ? 'fail' : 'warn',
        message: `${parentSubtaskGate.parentKey} còn Sub-task mở: ${remainingList}`,
      })
    }
  }

  if (reopen.reopenDetected) {
    chips.push({
      id: 'reopen_verify_required',
      label: reopen.verificationNeedsRefresh ? 'Re-Open — Cần verify lại' : 'Re-Open (Đã verify)',
      severity: reopen.verificationNeedsRefresh ? 'fail' : 'pass',
      message:
        reopen.verificationNeedsRefresh
          ? `${reopen.reason ?? 'Task vừa Re-Open'} — yêu cầu verification-report.md đạt PASS mới trước khi bàn giao.`
          : 'Task từng Re-Open nhưng đã cập nhật verification-report.md đạt PASS.',
    })
  }

  const isTodoStatus = Boolean(
    input.currentStatus &&
      (matchesWorkflowStatus(input.currentStatus, policy.jiraStatuses.subtask.todo) ||
        (input.statusCategory ?? '').toLowerCase() === 'new'),
  )
  const isStoryInReview = Boolean(
    input.currentStatus && matchesWorkflowStatus(input.currentStatus, policy.jiraStatuses.story.inReview),
  )
  const isStoryOnStaging = Boolean(
    input.currentStatus && matchesWorkflowStatus(input.currentStatus, policy.jiraStatuses.story.onStaging),
  )

  const effectiveFreeze = resolveEffectiveStgFreeze(policy, input.liveHotfixes ?? [])
  if (effectiveFreeze.active) {
    chips.push({
      id: 'stg_freeze',
      label:
        effectiveFreeze.source === 'jira_live_sync'
          ? `STG Freeze (${effectiveFreeze.activeHotfixKeys.join(', ')})`
          : 'STG Freeze',
      severity: 'fail',
      message: effectiveFreeze.reason || 'Môi trường Staging đang tạm đóng băng.',
    })
  }

  if (gitlabSummary.configured) {
    const activeMr = gitlabSummary.stagingMr || gitlabSummary.developMr
    if (activeMr) {
      const pipeLabel = activeMr.pipeline?.status === 'success' ? 'Pipeline PASS' : activeMr.pipeline ? `Pipeline ${activeMr.pipeline.status}` : 'No Pipeline'
      const discPart = activeMr.unresolvedDiscussionsCount > 0 ? ` · ${activeMr.unresolvedDiscussionsCount} thảo luận mở` : ''
      const approvePart = ` · ${activeMr.approvalsCount}/${activeMr.approvalsRequired} Approve`
      const hasIssues =
        activeMr.hasConflicts ||
        activeMr.unresolvedDiscussionsCount > 0 ||
        (activeMr.pipeline && activeMr.pipeline.status === 'failed')
      chips.push({
        id: 'gitlab_mr_status',
        label: `MR !${activeMr.iid} (${activeMr.state}) · ${pipeLabel}${approvePart}${discPart}`,
        severity: hasIssues ? 'warn' : 'pass',
        message: `${activeMr.title} (${activeMr.sourceBranch} -> ${activeMr.targetBranch})`,
        action: activeMr.targetBranch === policy.branches.staging ? 'create_stg_mr' : 'create_dev_mr',
        actionLabel: 'Xem MR',
      })
    }
  } else if (input.gitlab !== undefined) {
    chips.push({
      id: 'gitlab_optional_hint',
      label: 'Chưa kết nối GitLab (tùy chọn)',
      severity: 'warn',
      message: 'Kết nối GitLab trong Cài đặt để tạo MR tự động 1-click.',
      action: 'configure_gitlab',
      actionLabel: 'Cài đặt GitLab',
    })
  }

  // 2. Single Next Best Action (Zero-Typing Priority Order)
  const isDivergedFlow = policy.workflowMode === 'diverged_dev_draft'
  const isStoryReadyForStaging = matchesWorkflowStatus(
    input.currentStatus,
    policy.jiraStatuses.story.readyForStaging || 'Ready for Staging',
  )
  let nextBestAction: NextBestAction
  if (conflictRepo) {
    nextBestAction = {
      id: 'resolve_or_abort_git',
      kind: 'abort_git_op',
      label: `Xử lý / Abort ${conflictRepo.inProgress}`,
      description: `${conflictRepo.repoName} đang dừng ở conflict (${conflictRepo.conflictedFiles.length} file). Giải quyết trong IDE hoặc bấm Abort để quay về sạch.`,
      tone: 'danger',
    }
  } else if (contaminatedRepo || gitlabSummary.preStagingGate?.recommendedAction === 'rebuild_v2') {
    const targetRepo = contaminatedRepo ?? existingRepos[0]
    nextBestAction = {
      id: 'rebuild_clean_v2',
      kind: 'rebuild_v2',
      label: `Dựng lại nhánh sạch (${policy.branches.cleanRebuildSuffix})`,
      description: `Nhánh "${targetRepo?.currentBranch ?? targetRepo?.expectedBranch ?? ''}" bị nhiễm ${policy.branches.develop}. Cherry-pick commit riêng sang nhánh ${policy.branches.cleanRebuildSuffix}.`,
      tone: 'warning',
    }
  } else if (!allBranchesCreated && existingRepos.length > 0 && isTodoStatus) {
    nextBestAction = {
      id: 'start_task_action',
      kind: 'start_task',
      label: 'Bắt đầu task & Tạo nhánh sạch',
      description: `Chuyển Jira sang In Progress và tạo nhánh sạch từ ${hotfix ? prodTagFound ?? 'Prod tag' : policy.branches.staging}.`,
      tone: 'primary',
    }
  } else if (!allBranchesCreated && existingRepos.length > 0) {
    nextBestAction = {
      id: 'create_guarded_branch',
      kind: 'create_guarded_branch',
      label: hotfix ? 'Tạo nhánh Hotfix từ Prod tag' : `Tạo nhánh sạch từ ${policy.branches.staging}`,
      description: hotfix
        ? `Fetch tags và tách nhánh hotfix sạch từ tag Prod (${prodTagFound ?? 'mới nhất'}).`
        : `Fetch tags và tách nhánh chuẩn trực tiếp từ ${policy.branches.staging}.`,
      tone: 'primary',
    }
  } else if (!manifestApproved) {
    nextBestAction = {
      id: 'review_approve_manifest',
      kind: 'review_manifest',
      label: manifest?.aiDraftUsed ? 'Duyệt AI Manifest Draft' : 'Rà & Duyệt Manifest',
      description: manifest?.aiDraftUsed
        ? '70% từ Git thực tế + 30% AI draft đã điền sẵn — kiểm tra và bấm Duyệt 1-click.'
        : 'Kiểm tra danh sách service, migration và rollback plan trước khi đẩy Staging.',
      tone: migrationNeedsRollback ? 'warning' : 'primary',
    }
  } else if (reopen.reopenDetected && reopen.verificationNeedsRefresh) {
    nextBestAction = {
      id: 'reverify_after_reopen',
      kind: 'copy_kickoff_hint',
      label: 'Verify lại sau Re-Open',
      description: 'Cập nhật verification-report.md đạt PASS mới trước khi bàn giao QC lại.',
      tone: 'warning',
    }
  } else if (dirtyRepo || !verificationPassed) {
    nextBestAction = {
      id: 'complete_code_verify',
      kind: 'copy_kickoff_hint',
      label: 'Hoàn tất Code & Verification Report',
      description: 'Đảm bảo code sạch working tree và chạy verification-report.md đạt PASS.',
      tone: 'neutral',
    }
  } else if (entityKind === 'story' && gitlabSummary.stagingMr?.state === 'merged' && !manifest?.qcTag) {
    nextBestAction = {
      id: 'promote_staging_tag',
      kind: 'promote_staging',
      label: 'Gắn Tag QC & Chuyển On Staging',
      description: `MR Staging !${gitlabSummary.stagingMr.iid} đã merge — tạo tag qc-v* và cập nhật Jira sang ${policy.jiraStatuses.story.onStaging}.`,
      tone: 'success',
    }
  } else if (entityKind === 'story' && isStoryOnStaging && !manifest?.qcTag) {
    nextBestAction = {
      id: 'promote_staging_tag_direct',
      kind: 'promote_staging',
      label: 'Gắn Tag QC & Comment Staging',
      description: `Tạo tag qc-v* cho ${issueKey} và lưu vào Manifest.`,
      tone: 'success',
    }
  } else if (
    isDivergedFlow &&
    gitlabSummary.configured &&
    gitlabSummary.stagingMr?.state === 'opened' &&
    gitlabSummary.stagingMr.draft &&
    isStoryReadyForStaging
  ) {
    nextBestAction = {
      id: 'undraft_staging_mr',
      kind: 'undraft_staging_mr',
      label: 'Bỏ Draft MR Staging (Mục 4)',
      description: `Ticket đã đạt ${policy.jiraStatuses.story.readyForStaging || 'Ready for Staging'} — chạy Pre-Undraft Audit (4a/4b/4c) và bỏ Draft trên GitLab.`,
      tone: 'success',
    }
  } else if (
    isDivergedFlow &&
    gitlabSummary.configured &&
    (!gitlabSummary.developMr || !gitlabSummary.stagingMr || gitlabSummary.stagingMr.state === 'closed') &&
    allBranchesCreated &&
    manifestApproved
  ) {
    nextBestAction = {
      id: 'create_dual_mrs',
      kind: 'create_dual_mrs',
      label: `Mở 2 MR (${policy.branches.devBranchSuffix || '-dev'} + Draft STG)`,
      description: `Cherry-pick sang ${policy.branches.devBranchSuffix || '-dev'}, mở MR develop + Draft MR staging và comment Jira.`,
      tone: 'primary',
    }
  } else if (
    entityKind === 'story' &&
    isStoryInReview &&
    gitlabSummary.configured &&
    (!gitlabSummary.stagingMr || gitlabSummary.stagingMr.state === 'closed')
  ) {
    nextBestAction = effectiveFreeze.active || gitlabSummary.preStagingGate?.stgFreezeActive
      ? {
          id: 'stg_freeze_blocked',
          kind: 'create_stg_mr',
          label: 'STG Freeze — Tạm khóa Staging',
          description: effectiveFreeze.reason || 'Đang bật STG Freeze — không thể tạo MR lên Staging.',
          tone: 'danger',
          disabled: true,
        }
      : {
          id: 'create_staging_mr',
          kind: 'create_stg_mr',
          label: 'Tạo MR Staging (5.6)',
          description: `Kiểm tra Pre-Staging Gatekeeper và tạo Merge Request lên ${policy.branches.staging}.`,
          tone: 'primary',
        }
  } else if (
    entityKind === 'subtask' &&
    gitlabSummary.configured &&
    !gitlabSummary.developMr
  ) {
    nextBestAction = {
      id: 'create_develop_mr',
      kind: 'create_dev_mr',
      label: 'Tạo MR Develop (5.6)',
      description: `Sinh tự động MR chuẩn Mục 5.6 lên nhánh ${policy.branches.develop}.`,
      tone: 'primary',
    }
  } else if (entityKind === 'subtask' && parentSubtaskGate?.canHandoffParentAfterComplete) {
    nextBestAction = {
      id: 'complete_subtask_and_handoff_us',
      kind: 'complete_subtask_and_handoff_us',
      label: 'Hoàn tất Sub-task & Bàn giao QC (6.4)',
      description: `Sub-task cuối cùng của ${parentSubtaskGate.parentKey}: gộp đóng Sub-task + chuyển US sang ${policy.jiraStatuses.story.inReview} + Comment 6.4.`,
      tone: 'success',
    }
  } else if (entityKind === 'subtask' && parentSubtaskGate) {
    nextBestAction = {
      id: 'complete_subtask',
      kind: 'complete_subtask',
      label: 'Hoàn tất Sub-task (Done)',
      description: `Chuyển ${issueKey} sang ${policy.jiraStatuses.subtask.done} (US cha vẫn còn Sub-task mở).`,
      tone: 'primary',
    }
  } else if (entityKind === 'story' && parentSubtaskGate && !parentSubtaskGate.allSubtasksDone) {
    nextBestAction = {
      id: 'blocked_handoff_qc',
      kind: 'handoff_qc',
      label: `Chờ ${parentSubtaskGate.remainingSubtasks.length} Sub-task Done`,
      description: `Cần hoàn tất các Sub-task trước khi bàn giao QC: ${parentSubtaskGate.remainingSubtasks.map((s) => s.key).join(', ')}.`,
      tone: 'warning',
    }
  } else if (entityKind === 'story' && (parentSubtaskGate?.allSubtasksDone || input.currentStatus)) {
    nextBestAction = {
      id: 'handoff_qc',
      kind: 'handoff_qc',
      label: 'Bàn giao QC (In Review + Comment 6.4)',
      description: `Chuyển ${issueKey} sang ${policy.jiraStatuses.story.inReview} và bắn Comment 6.4 đã lọc Secret Guard.`,
      tone: 'success',
    }
  } else {
    nextBestAction = {
      id: 'audit_staging_ready',
      kind: 'audit_staging',
      label: 'Rà Commit & Sẵn sàng Staging',
      description: 'Nhánh sạch + Manifest đã duyệt + Verification PASS — kiểm tra dải commit trước khi tạo MR Staging.',
      tone: 'success',
    }
  }

  // Secondary actions always reachable in ActionReviewDrawer
  const secondaryActions: NextBestAction[] = [
    ...(isDivergedFlow
      ? [
          {
            id: 'secondary_check_dependency',
            kind: 'check_dependency' as const,
            label: 'Kiểm phụ thuộc (STG vs DEV)',
            description: `Chạy git diff ${policy.branches.staging}..${policy.branches.develop} trước khi tách nhánh.`,
            tone: 'neutral' as const,
          },
          {
            id: 'secondary_sync_dev_branch',
            kind: 'sync_dev_branch' as const,
            label: `Đồng bộ nhánh (${policy.branches.devBranchSuffix || '-dev'})`,
            description: `Tạo hoặc cherry-pick commit mới từ nhánh gốc sang ${policy.branches.devBranchSuffix || '-dev'}.`,
            tone: 'neutral' as const,
          },
          {
            id: 'secondary_create_dual_mrs',
            kind: 'create_dual_mrs' as const,
            label: 'Mở 2 MR (develop + Draft staging)',
            description: 'Tạo đồng thời MR -dev -> develop và Draft MR -> staging + comment Jira.',
            tone: 'neutral' as const,
          },
          {
            id: 'secondary_staging_conflict_branch',
            kind: 'create_staging_conflict_branch' as const,
            label: `Tạo nhánh gỡ conflict (${policy.branches.stagingConflictSuffix || '-staging'})`,
            description: `Tách nhánh ${policy.branches.stagingConflictSuffix || '-staging'} từ nhánh gốc, merge ${policy.branches.staging} và thay thế Draft MR.`,
            tone: 'neutral' as const,
          },
          {
            id: 'secondary_undraft_staging_mr',
            kind: 'undraft_staging_mr' as const,
            label: 'Pre-Undraft Audit & Bỏ Draft MR',
            description: 'Kiểm tra mục 4a/4b/4c trước khi bỏ Draft MR Staging.',
            tone: 'neutral' as const,
          },
        ]
      : []),
    {
      id: 'secondary_review_manifest',
      kind: 'review_manifest',
      label: 'Xem / Chỉnh Manifest',
      description: 'Mở Deployment & Rollback Manifest để xem hoặc cập nhật.',
      tone: 'neutral',
    },
    {
      id: 'secondary_conflict_branch',
      kind: 'create_conflict_branch',
      label: `Xử lý Conflict (${policy.branches.conflictSuffix})`,
      description: `Tạo nhánh phụ hậu tố ${policy.branches.conflictSuffix} để merge ${policy.branches.develop} an toàn, giữ nhánh gốc sạch.`,
      tone: 'neutral',
    },
    {
      id: 'secondary_rebuild_v2',
      kind: 'rebuild_v2',
      label: `Dựng nhánh sạch (${policy.branches.cleanRebuildSuffix})`,
      description: `Tách nhánh ${policy.branches.cleanRebuildSuffix} từ ${policy.branches.staging} và cherry-pick commit của task.`,
      tone: 'neutral',
    },
    {
      id: 'secondary_audit_staging',
      kind: 'audit_staging',
      label: 'Audit dải commit Staging',
      description: `Kiểm tra commit từ ${policy.branches.staging}..HEAD trước khi đẩy Staging.`,
      tone: 'neutral',
    },
  ]

  // 3. Build Read-Only 7-Step Compact Bar
  const branchBlocked = Boolean(conflictRepo || contaminatedRepo)
  const branchStepStatus: WorkflowStepStatus = branchBlocked
    ? 'blocked'
    : allBranchesCreated
      ? 'done'
      : anyBranchCreated
        ? 'current'
        : 'current'

  const codeStepStatus: WorkflowStepStatus = !anyBranchCreated
    ? 'pending'
    : verificationPassed && !dirtyRepo
      ? 'done'
      : 'current'

  const developStepStatus: WorkflowStepStatus = !allBranchesCreated
    ? 'pending'
    : branchBlocked
      ? 'blocked'
      : verificationPassed
        ? 'current'
        : 'pending'

  const manifestStepStatus: WorkflowStepStatus = migrationNeedsRollback
    ? 'blocked'
    : manifestApproved
      ? 'done'
      : anyBranchCreated
        ? 'current'
        : 'pending'

  const stagingStepStatus: WorkflowStepStatus = cutoff.shouldBlock
    ? 'blocked'
    : manifestApproved && verificationPassed && !contaminatedRepo && !conflictRepo
      ? 'current'
      : 'pending'

  const steps: WorkflowStepItem[] = [
    {
      id: 'branch',
      label: 'Nhánh',
      status: branchStepStatus,
      detail: hotfix ? prodTagFound ?? 'Hotfix' : policy.branches.staging,
    },
    {
      id: 'code',
      label: 'Code & Verify',
      status: codeStepStatus,
      detail: verificationPassed ? 'PASS' : verification.status ?? undefined,
    },
    {
      id: 'develop',
      label: 'Develop',
      status: developStepStatus,
    },
    {
      id: 'manifest',
      label: 'Manifest',
      status: manifestStepStatus,
      detail: manifestApproved ? 'Đã duyệt' : manifest?.aiDraftUsed ? 'Có AI Draft' : undefined,
    },
    {
      id: 'staging',
      label: 'Staging',
      status: stagingStepStatus,
    },
    {
      id: 'qa',
      label: 'QC / Tag',
      status: qcTagFound ? 'current' : 'pending',
      detail: qcTagFound ?? undefined,
    },
    {
      id: 'release',
      label: 'Prod',
      status: 'pending',
      detail: prodTagFound ?? undefined,
    },
  ]

  return {
    enabled: true,
    issueKey,
    folderKey,
    entityKind,
    currentStatus: input.currentStatus ?? null,
    parentKey: input.parentKey ?? null,
    isHotfix: hotfix,
    policySummary,
    steps,
    chips,
    nextBestAction,
    secondaryActions,
    cutoff,
    repos,
    verification: {
      exists: verification.exists,
      status: verification.status,
      checkedCount: verification.checkedCount,
      totalChecks: verification.totalChecks,
    },
    manifest,
    parentSubtaskGate,
    reopen,
    gitlab: gitlabSummary,
    evaluatedAt: now.toISOString(),
  }
}

export async function getTaskWorkflowState(
  issueKeyRaw: string,
  options?: {
    folderKey?: string
    summary?: string
    issueType?: string
    repoIds?: string[]
    tasksRootOverride?: string
    manifestsFileOverride?: string
    policyFileOverride?: string
    contextOverride?: TaskContext | null
  },
): Promise<TaskWorkflowState> {
  const issueKey = normalizeIssueKey(issueKeyRaw)
  const policy = readWorkflowPolicy(options?.policyFileOverride)

  // Đọc thêm ngữ cảnh Jira (status, subtask/story, parentKey, gate 100% Sub-task Done) khi Policy bật.
  let jiraCtx: TaskContext | null = options?.contextOverride ?? null
  let parentSubtaskGate: ParentSubtaskGate | null = null
  if (policy.enabled && !jiraCtx) {
    try {
      jiraCtx = await getTaskContext(issueKey)
    } catch {
      jiraCtx = null
    }
  }

  const effectiveIssueType = options?.issueType || jiraCtx?.issue.issueType
  const effectiveSummary = options?.summary || jiraCtx?.issue.summary
  const effectiveFolderKey = (options?.folderKey?.trim() || jiraCtx?.folderKey || issueKey).toUpperCase()
  const folderKey = effectiveFolderKey
  const entityKind = classifyWorkflowEntity(effectiveIssueType, jiraCtx?.issue.subtask)

  if (policy.enabled && jiraCtx) {
    if (entityKind === 'story' && (jiraCtx.subtasks?.length ?? 0) > 0) {
      parentSubtaskGate = evaluateSubtaskCompletionGate({
        parentKey: jiraCtx.issue.key,
        subtasks: jiraCtx.subtasks,
        policy,
      })
    } else if (entityKind === 'subtask' && jiraCtx.parent?.key) {
      try {
        const parentCtx = await getTaskContext(jiraCtx.parent.key)
        parentSubtaskGate = evaluateSubtaskCompletionGate({
          parentKey: parentCtx.issue.key,
          subtasks: parentCtx.subtasks ?? [],
          currentIssueKey: issueKey,
          policy,
        })
      } catch {
        parentSubtaskGate = null
      }
    }
  }

  const hotfix = isHotfixIssue(effectiveIssueType, policy)

  const configRepos = getConfig().repos
  const repoIdSet = options?.repoIds?.length ? new Set(options.repoIds.map((id) => id.trim())) : null
  const targetRepos = repoIdSet ? configRepos.filter((r) => repoIdSet.has(r.id)) : configRepos

  const slug = buildBranchSlug(effectiveSummary || 'task', { issueKey })
  const isBug = /\bbug\b|\bdefect\b/i.test(effectiveIssueType ?? '')
  const prefix = hotfix
    ? policy.branches.allowedPrefixes.includes('hotfix')
      ? 'hotfix'
      : policy.branches.defaultBugfixPrefix
    : isBug
      ? policy.branches.defaultBugfixPrefix
      : policy.branches.defaultFeaturePrefix
  const expectedBranch = `${prefix}/${issueKey}-${slug}`

  const repos: RepoWorkflowSnapshot[] = []
  for (const repo of targetRepos) {
    const exists = Boolean(repo.path && fs.existsSync(path.join(repo.path, '.git')))
    if (!exists) {
      repos.push({
        repoId: repo.id,
        repoName: repo.name,
        repoPath: repo.path,
        exists: false,
        expectedBranch,
        isHotfix: hotfix,
        currentBranch: null,
        branchExistsForIssue: false,
        dirty: false,
        dirtyFilesCount: 0,
        inProgress: null,
        conflictedFiles: [],
        contamination: null,
        tagScan: {
          latestQcTag: null,
          previousStableProdTag: null,
          qcTags: [],
          prodTags: [],
          fetched: false,
          warnings: [],
        },
      })
      continue
    }

    const [opState, tagScan] = await Promise.all([
      detectGitOperationState(repo.path),
      scanRepoTags(repo.path, { fetch: false, policy }),
    ])
    const currentMatchesIssue = Boolean(
      opState.currentBranch && opState.currentBranch.toUpperCase().includes(issueKey),
    )
    const auditTarget = currentMatchesIssue && opState.currentBranch ? opState.currentBranch : expectedBranch
    const contamination = await auditBranchContamination(repo.path, auditTarget, policy)
    const branchExistsForIssue = currentMatchesIssue || contamination.branchExists

    repos.push({
      repoId: repo.id,
      repoName: repo.name,
      repoPath: repo.path,
      exists: true,
      expectedBranch,
      isHotfix: hotfix,
      currentBranch: opState.currentBranch,
      branchExistsForIssue,
      dirty: opState.dirty,
      dirtyFilesCount: opState.dirtyFiles.length,
      inProgress: opState.inProgress,
      conflictedFiles: opState.conflictedFiles,
      contamination: branchExistsForIssue ? contamination : null,
      tagScan,
    })
  }

  let verification: Pick<VerificationReportSummary, 'exists' | 'status' | 'checkedCount' | 'totalChecks'> & {
    updatedAt?: string | null
  } = {
    exists: false,
    status: null,
    checkedCount: 0,
    totalChecks: 0,
    updatedAt: null,
  }
  try {
    const report = readVerificationReport(folderKey, { tasksRootOverride: options?.tasksRootOverride })
    verification = {
      exists: report.exists,
      status: report.status,
      checkedCount: report.checkedCount,
      totalChecks: report.totalChecks,
      updatedAt: report.updatedAt,
    }
  } catch {
    // fallback if folderKey invalid or file unavailable
  }

  const manifest = policy.enabled
    ? await buildHydratedManifestDraft({
        issueKey,
        folderKey,
        tasksRootOverride: options?.tasksRootOverride,
        manifestsFileOverride: options?.manifestsFileOverride,
        verificationExists: verification.exists && verification.status === 'PASS',
      })
    : getStoredManifest(issueKey, {
        tasksRootOverride: options?.tasksRootOverride,
        manifestsFileOverride: options?.manifestsFileOverride,
      })

  let gitlabSignal: ResolveTaskWorkflowInput['gitlab']
  if (policy.enabled) {
    const glRuntime = resolveGitLabRuntimeConfig()
    const warnings: string[] = []
    let developMr: GitLabMergeRequestInspection | null = null
    let stagingMr: GitLabMergeRequestInspection | null = null
    let preStagingGate: PreStagingGateResult | null = null

    const primaryRepo = repos.find((r) => r.exists)
    if (primaryRepo) {
      const activeBranch = primaryRepo.currentBranch || primaryRepo.expectedBranch
      preStagingGate = await evaluatePreStagingGate(primaryRepo.repoPath, {
        branchName: activeBranch,
        expectedIssueKey: issueKey,
        policy,
      }).catch(() => null)

      if (glRuntime.configured) {
        try {
          const project = await resolveGitLabProjectId(primaryRepo.repoPath, { repoId: primaryRepo.repoId })
          const [devFound, stgFound] = await Promise.all([
            findLatestMergeRequest(project.projectId, activeBranch, policy.branches.develop).catch(() => null),
            findLatestMergeRequest(project.projectId, activeBranch, policy.branches.staging).catch(() => null),
          ])
          if (devFound) {
            developMr = await getMergeRequestInspection(project.projectId, devFound.iid).catch(() => null)
          }
          if (stgFound) {
            stagingMr = await getMergeRequestInspection(project.projectId, stgFound.iid).catch(() => null)
          }
        } catch (err) {
          warnings.push(err instanceof Error ? err.message : 'Không đọc được trạng thái GitLab MR')
        }
      }
    }

    gitlabSignal = {
      configured: glRuntime.configured,
      baseUrl: glRuntime.baseUrl || null,
      developMr,
      stagingMr,
      preStagingGate,
      warnings,
    }
  }

  return resolveTaskWorkflowState({
    issueKey,
    folderKey,
    summary: effectiveSummary,
    issueType: effectiveIssueType,
    isSubtask: jiraCtx?.issue.subtask,
    currentStatus: jiraCtx?.issue.status ?? null,
    statusCategory: jiraCtx?.issue.statusCategory ?? null,
    parentKey: jiraCtx?.parent?.key ?? null,
    labels: jiraCtx?.issue.labels,
    jiraUpdatedAt: jiraCtx?.issue.updated ?? null,
    policy,
    repos,
    verification,
    manifest,
    parentSubtaskGate,
    gitlab: gitlabSignal,
    liveHotfixes: getLiveActiveHotfixes(),
  })
}
