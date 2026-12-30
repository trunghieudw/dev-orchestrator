import type { WorkflowPolicy } from './workflow-policy'

export type WorkflowEntityKind = 'subtask' | 'story'

export type SubtaskStageKey = 'todo' | 'inProgress' | 'done'
export type StoryStageKey = 'inProgress' | 'inReview' | 'onStaging' | 'readyForProd' | 'done'

export type JiraTransitionLike = {
  id: string
  name: string
  toName: string | null
  toCategory?: 'todo' | 'inprogress' | 'done' | 'unknown'
}

export type SubtaskSummaryLike = {
  key: string
  summary?: string
  status: string
  statusCategory?: string | null
}

export type ParentSubtaskGate = {
  parentKey: string
  totalSubtasks: number
  doneCount: number
  remainingSubtasks: Array<{ key: string; summary: string; status: string }>
  allSubtasksDone: boolean
  isLastOpenSubtask: boolean
  canHandoffParentAfterComplete: boolean
}

export type ReopenDetectionResult = {
  reopenDetected: boolean
  reason: string | null
  verificationNeedsRefresh: boolean
}

const SUBTASK_TYPE_RE = /sub-?task|subtask/i
const CANCELLED_STATUS_RE = /\b(cancel(?:led|ed)?|rejected|obsolete|duplicate|won'?t\s*do)\b/i
const REOPEN_STATUS_RE = /\bre-?open(?:ed)?\b|\brejected\b/i

export function normalizeStatusText(raw: string | null | undefined): string {
  return String(raw ?? '')
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

export function classifyWorkflowEntity(
  issueType?: string | null,
  isSubtaskFlag?: boolean,
): WorkflowEntityKind {
  if (isSubtaskFlag) return 'subtask'
  if (SUBTASK_TYPE_RE.test((issueType ?? '').trim())) return 'subtask'
  return 'story'
}

export function matchesWorkflowStatus(
  actualStatus: string | null | undefined,
  targetStatus: string,
): boolean {
  const actual = normalizeStatusText(actualStatus)
  const target = normalizeStatusText(targetStatus)
  if (!actual || !target) return false
  return actual === target
}

export function isCancelledOrClosedStatus(
  statusName?: string | null,
  statusCategory?: string | null,
): boolean {
  const norm = normalizeStatusText(statusName)
  if (CANCELLED_STATUS_RE.test(norm)) return true
  return (statusCategory ?? '').trim().toLowerCase() === 'done'
}

export function isSubtaskDoneForGate(
  statusName: string | null | undefined,
  statusCategory: string | null | undefined,
  policy: WorkflowPolicy,
): boolean {
  if (matchesWorkflowStatus(statusName, policy.jiraStatuses.subtask.done)) return true
  return isCancelledOrClosedStatus(statusName, statusCategory)
}

export function getTargetStatusForPhase(
  entityKind: WorkflowEntityKind,
  phase: 'inProgress' | 'done' | 'inReview' | 'onStaging' | 'readyForProd',
  policy: WorkflowPolicy,
): string {
  if (entityKind === 'subtask') {
    if (phase === 'inProgress') return policy.jiraStatuses.subtask.inProgress
    // Sub-task kết thúc tại `done`, không bao giờ chuyển sang inReview/onStaging/readyForProd.
    return policy.jiraStatuses.subtask.done
  }

  switch (phase) {
    case 'inProgress':
      return policy.jiraStatuses.story.inProgress
    case 'inReview':
      return policy.jiraStatuses.story.inReview
    case 'onStaging':
      return policy.jiraStatuses.story.onStaging
    case 'readyForProd':
      return policy.jiraStatuses.story.readyForProd
    case 'done':
      return policy.jiraStatuses.story.done
  }
}

export function getDualStageOrder(
  entityKind: WorkflowEntityKind,
  policy: WorkflowPolicy,
): Array<{ key: string; statusName: string }> {
  if (entityKind === 'subtask') {
    return [
      { key: 'todo', statusName: policy.jiraStatuses.subtask.todo },
      { key: 'inProgress', statusName: policy.jiraStatuses.subtask.inProgress },
      { key: 'done', statusName: policy.jiraStatuses.subtask.done },
    ]
  }
  return [
    { key: 'inProgress', statusName: policy.jiraStatuses.story.inProgress },
    { key: 'inReview', statusName: policy.jiraStatuses.story.inReview },
    { key: 'onStaging', statusName: policy.jiraStatuses.story.onStaging },
    { key: 'readyForProd', statusName: policy.jiraStatuses.story.readyForProd },
    { key: 'done', statusName: policy.jiraStatuses.story.done },
  ]
}

export function resolveTargetTransition<T extends JiraTransitionLike>(
  availableTransitions: readonly T[],
  targetStatusName: string,
  options?: { fallbackCategory?: 'todo' | 'inprogress' | 'done' },
): T | null {
  const normTarget = normalizeStatusText(targetStatusName)
  if (!normTarget) return null

  // 1. Khớp chính xác toName trước (chuẩn Jira DC transition.to.name)
  const exactTo = availableTransitions.find(
    (t) => normalizeStatusText(t.toName) === normTarget,
  )
  if (exactTo) return exactTo

  // 2. Khớp chính xác tên transition
  const exactName = availableTransitions.find(
    (t) => normalizeStatusText(t.name) === normTarget,
  )
  if (exactName) return exactName

  // 3. Khớp gần đúng khi tên transition chứa tên trạng thái đích
  const partialMatch = availableTransitions.find((t) => {
    const to = normalizeStatusText(t.toName)
    const nm = normalizeStatusText(t.name)
    return Boolean(
      (to && (to.includes(normTarget) || normTarget.includes(to))) ||
        (nm && (nm.includes(normTarget) || normTarget.includes(nm))),
    )
  })
  if (partialMatch) return partialMatch

  // 4. Fallback theo statusCategory nếu caller cho phép rõ ràng
  if (options?.fallbackCategory) {
    return availableTransitions.find((t) => t.toCategory === options.fallbackCategory) ?? null
  }

  return null
}

export function evaluateSubtaskCompletionGate(input: {
  parentKey: string
  subtasks: readonly SubtaskSummaryLike[]
  currentIssueKey?: string | null
  policy: WorkflowPolicy
}): ParentSubtaskGate {
  const parentKey = input.parentKey.trim().toUpperCase()
  const currentKey = input.currentIssueKey?.trim().toUpperCase() || ''
  const totalSubtasks = input.subtasks.length

  const remainingSubtasks: Array<{ key: string; summary: string; status: string }> = []
  let doneCount = 0

  for (const sub of input.subtasks) {
    if (isSubtaskDoneForGate(sub.status, sub.statusCategory, input.policy)) {
      doneCount += 1
    } else {
      remainingSubtasks.push({
        key: sub.key.trim().toUpperCase(),
        summary: (sub.summary ?? '').trim(),
        status: sub.status.trim(),
      })
    }
  }

  const allSubtasksDone = remainingSubtasks.length === 0
  const remainingOthers = currentKey
    ? remainingSubtasks.filter((s) => s.key !== currentKey)
    : remainingSubtasks
  const isLastOpenSubtask = Boolean(
    currentKey && remainingSubtasks.length === 1 && remainingSubtasks[0]?.key === currentKey,
  )
  const canHandoffParentAfterComplete = totalSubtasks > 0 && remainingOthers.length === 0

  return {
    parentKey,
    totalSubtasks,
    doneCount,
    remainingSubtasks,
    allSubtasksDone,
    isLastOpenSubtask,
    canHandoffParentAfterComplete,
  }
}

export function detectReopenCycle(input: {
  currentStatus?: string | null
  statusCategory?: string | null
  entityKind: WorkflowEntityKind
  policy: WorkflowPolicy
  manifestApprovedAt?: string | null
  handedOffAt?: string | null
  verificationExists: boolean
  verificationStatus?: string | null
  verificationUpdatedAt?: string | null
  jiraUpdatedAt?: string | null
  labels?: readonly string[]
}): ReopenDetectionResult {
  const statusNorm = normalizeStatusText(input.currentStatus)
  const labelsHasReopen = (input.labels ?? []).some((lbl) => REOPEN_STATUS_RE.test(lbl))
  const explicitReopenStatus = REOPEN_STATUS_RE.test(statusNorm) || labelsHasReopen

  const isInReviewOrLater =
    matchesWorkflowStatus(input.currentStatus, input.policy.jiraStatuses.story.inReview) ||
    matchesWorkflowStatus(input.currentStatus, input.policy.jiraStatuses.story.onStaging) ||
    matchesWorkflowStatus(input.currentStatus, input.policy.jiraStatuses.story.readyForProd) ||
    matchesWorkflowStatus(input.currentStatus, input.policy.jiraStatuses.story.done) ||
    matchesWorkflowStatus(input.currentStatus, input.policy.jiraStatuses.subtask.done) ||
    (input.statusCategory ?? '').toLowerCase() === 'done'

  const backToDevAfterHandoff = Boolean(input.handedOffAt && statusNorm && !isInReviewOrLater)

  if (!explicitReopenStatus && !backToDevAfterHandoff) {
    return {
      reopenDetected: false,
      reason: null,
      verificationNeedsRefresh: false,
    }
  }

  const verificationPassed = input.verificationExists && input.verificationStatus === 'PASS'
  const jiraMs = input.jiraUpdatedAt ? Date.parse(input.jiraUpdatedAt) : NaN
  const verifyMs = input.verificationUpdatedAt ? Date.parse(input.verificationUpdatedAt) : NaN
  const handedOffMs = input.handedOffAt ? Date.parse(input.handedOffAt) : NaN

  let verificationNeedsRefresh = !verificationPassed
  if (
    !verificationNeedsRefresh &&
    Number.isFinite(verifyMs) &&
    ((Number.isFinite(jiraMs) && jiraMs > verifyMs) ||
      (Number.isFinite(handedOffMs) && handedOffMs > verifyMs))
  ) {
    verificationNeedsRefresh = true
  }

  return {
    reopenDetected: true,
    reason: explicitReopenStatus
      ? `Phát hiện trạng thái/nhãn Re-Open (${input.currentStatus ?? 'reopened'})`
      : `Task đã quay lại "${input.currentStatus}" sau khi đã bàn giao QC trước đó`,
    verificationNeedsRefresh,
  }
}
