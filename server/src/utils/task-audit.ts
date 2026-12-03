import type { TaskApiSuite } from './api-test'

export type AuditRange = '7d' | 'sprint' | '30d'
export type CheckState = 'pass' | 'warn' | 'fail' | 'na'

export interface CheckResult {
  state: CheckState
  label: string
  detail: string
}

export interface TaskAuditChecks {
  staging: CheckResult
  logwork: CheckResult
  qa: CheckResult
  apiTest: CheckResult
}

export interface StagingCheckBranch {
  name: string
  isMergedToStaging: boolean
  aheadOfStaging?: number
}

export interface QaCommentInput {
  body: string
  authorName?: string | null
  authorKey?: string | null
  authorEmail?: string | null
  authorDisplayName?: string | null
}

export interface QaUserIdentity {
  name?: string | null
  displayName?: string | null
  emailAddress?: string | null
}

const PROTECTED_BRANCH_RE = /^(staging|main|master|develop)$/i
const DONE_STATUS_RE = /\b(done|resolved|closed)\b|hoàn\s*thành|đã\s*xong/i
const QA_OR_DONE_STATUS_RE =
  /\b(done|resolved|closed|in\s*review|qa|ready\s*for\s*(qa|test)|testing)\b|chờ\s*kiểm|đang\s*kiểm|hoàn\s*thành|đã\s*xong/i
const QA_HANDOFF_BODY_RE =
  /\[qa\s*handoff\]|bàn\s*giao|phạm\s*vi|checklist|kiểm\s*thử|test\s*case|\bqa\b|postman|api\s*test|đã\s*xử\s*lý/i

export function isProtectedBranchName(branchName: string): boolean {
  return PROTECTED_BRANCH_RE.test(branchName.trim())
}

export function isJiraDoneStatus(
  statusName: string | null | undefined,
  statusCategory?: 'todo' | 'inprogress' | 'done' | 'unknown',
): boolean {
  if (statusCategory === 'done') return true
  return DONE_STATUS_RE.test((statusName ?? '').trim())
}

export function isDoneOrQaStatus(
  statusName: string | null | undefined,
  statusCategory?: 'todo' | 'inprogress' | 'done' | 'unknown',
): boolean {
  if (statusCategory === 'done') return true
  return QA_OR_DONE_STATUS_RE.test((statusName ?? '').trim())
}

function formatDurationShort(seconds: number): string {
  const totalMinutes = Math.max(0, Math.round(seconds / 60))
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours > 0 && minutes > 0) return `${hours}h ${minutes}m`
  if (hours > 0) return `${hours}h`
  return `${minutes}m`
}

export function evaluateStagingCheck(input: {
  targetBranch?: string
  stagingCommitCount: number
  localBranches: readonly StagingCheckBranch[]
  localUnmergedCommits?: number
}): CheckResult {
  const target = input.targetBranch || 'origin/staging'
  const unmergedBranches = input.localBranches.filter(
    (branch) => !branch.isMergedToStaging || (branch.aheadOfStaging ?? 0) > 0,
  )
  const mergedBranches = input.localBranches.filter((branch) => branch.isMergedToStaging)
  const unmergedCommits = Math.max(0, input.localUnmergedCommits ?? 0)
  const hasStagingPresence = input.stagingCommitCount > 0 || mergedBranches.length > 0

  if (hasStagingPresence && unmergedBranches.length === 0 && unmergedCommits === 0) {
    const detail =
      input.stagingCommitCount > 0
        ? `${input.stagingCommitCount} commit trên ${target}`
        : `Nhánh local đã merge vào ${target}`
    return {
      state: 'pass',
      label: 'Đã lên Staging',
      detail,
    }
  }

  if (unmergedBranches.length > 0 || unmergedCommits > 0) {
    if (hasStagingPresence) {
      return {
        state: 'warn',
        label: 'Còn commit chưa lên',
        detail: `Có ${input.stagingCommitCount} commit trên ${target}, nhưng còn nhánh/commit local mới hơn chưa merge`,
      }
    }
    const branchNames = unmergedBranches.map((b) => b.name).slice(0, 2).join(', ')
    return {
      state: 'warn',
      label: 'Chưa lên Staging',
      detail: branchNames
        ? `Nhánh local (${branchNames}) chưa merge vào ${target}`
        : `Có ${unmergedCommits} commit local chưa thấy trên ${target}`,
    }
  }

  return {
    state: 'na',
    label: 'Không có commit Git',
    detail: 'Task không phát sinh commit trên các repo cấu hình',
  }
}

export function evaluateLogworkCheck(input: {
  timeSpentSeconds: number
  originalEstimateSeconds?: number | null
}): CheckResult {
  const spent = Math.max(0, Math.floor(input.timeSpentSeconds || 0))
  const est =
    typeof input.originalEstimateSeconds === 'number' && input.originalEstimateSeconds > 0
      ? Math.floor(input.originalEstimateSeconds)
      : null

  if (spent <= 0) {
    return {
      state: 'fail',
      label: 'Chưa logwork',
      detail: 'Chưa ghi nhận thời gian thực hiện trên Jira',
    }
  }

  const spentLabel = formatDurationShort(spent)

  if (spent < 15 * 60) {
    return {
      state: 'warn',
      label: `${spentLabel} (< 15m)`,
      detail: `Thời gian log thấp bất thường (${spentLabel})`,
    }
  }

  if (est) {
    const pct = Math.round((spent / est) * 100)
    const estLabel = formatDurationShort(est)
    if (spent > est) {
      return {
        state: 'warn',
        label: `Vượt est (${pct}%)`,
        detail: `${spentLabel} / ${estLabel} (${pct}%)`,
      }
    }
    return {
      state: 'pass',
      label: `${spentLabel} / ${estLabel}`,
      detail: `${spentLabel} / ${estLabel} (${pct}%)`,
    }
  }

  return {
    state: 'pass',
    label: `Đã log ${spentLabel}`,
    detail: `${spentLabel} (task không đặt estimate)`,
  }
}

function sameIdentity(a: string | null | undefined, b: string | null | undefined): boolean {
  return Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase())
}

function commentIsFromUser(comment: QaCommentInput, user: QaUserIdentity | null | undefined): boolean {
  if (!user) return false
  return (
    sameIdentity(comment.authorName, user.name) ||
    sameIdentity(comment.authorKey, user.name) ||
    sameIdentity(comment.authorEmail, user.emailAddress) ||
    sameIdentity(comment.authorDisplayName, user.displayName)
  )
}

export function evaluateQaCheck(input: {
  statusName: string | null | undefined
  statusCategory?: 'todo' | 'inprogress' | 'done' | 'unknown'
  comments: readonly QaCommentInput[]
  currentUser?: QaUserIdentity | null
}): CheckResult {
  const status = (input.statusName ?? '').trim() || '—'
  if (!isDoneOrQaStatus(status, input.statusCategory)) {
    return {
      state: 'fail',
      label: 'Chưa chuyển QA',
      detail: `Trạng thái hiện tại: ${status}`,
    }
  }

  const nonEmptyComments = input.comments.filter((item) => item.body.trim().length > 0)
  const hasHandoffComment = nonEmptyComments.some(
    (comment) => QA_HANDOFF_BODY_RE.test(comment.body) || commentIsFromUser(comment, input.currentUser),
  )

  if (hasHandoffComment) {
    return {
      state: 'pass',
      label: 'Đã bàn giao QA',
      detail: `${status} · có ${nonEmptyComments.length} comment bàn giao`,
    }
  }

  return {
    state: 'warn',
    label: 'Thiếu comment QA',
    detail: `Đã chuyển ${status} nhưng chưa thấy comment bàn giao`,
  }
}

export function evaluateApiTestCheck(suite: Pick<TaskApiSuite, 'cases'> | null | undefined): CheckResult {
  if (!suite || suite.cases.length === 0) {
    return {
      state: 'na',
      label: 'Không có API test',
      detail: 'Chưa có request nào trong bộ API Test của task',
    }
  }

  const total = suite.cases.length
  const ran = suite.cases.filter((item) => Boolean(item.lastRun))
  if (ran.length === 0) {
    return {
      state: 'warn',
      label: 'Chưa chạy',
      detail: `Có ${total} endpoint nhưng chưa chạy kiểm thử lần nào`,
    }
  }

  const failed = ran.filter((item) => !item.lastRun!.ok)
  if (failed.length > 0) {
    return {
      state: 'fail',
      label: `Lỗi ${failed.length}/${total}`,
      detail: `${failed.length}/${total} endpoint lỗi (>= 400 hoặc mất kết nối)`,
    }
  }

  if (ran.length < total) {
    return {
      state: 'warn',
      label: `Pass ${ran.length}/${total}`,
      detail: `Đã pass ${ran.length} endpoint, còn ${total - ran.length} chưa chạy`,
    }
  }

  return {
    state: 'pass',
    label: `Pass ${ran.length}/${total}`,
    detail: `Pass ${ran.length}/${total} endpoint (2xx)`,
  }
}

export function canSafelyDeleteBranch(input: {
  isDoneOnJira: boolean
  isMergedToStaging: boolean
  isCurrentBranch: boolean
  isDefaultBranch: boolean
  branchName?: string
}): { allowed: boolean; reason?: string } {
  if (input.isDefaultBranch || (input.branchName && isProtectedBranchName(input.branchName))) {
    return { allowed: false, reason: 'Không được xóa nhánh bảo vệ (staging/main/master/develop)' }
  }
  if (input.isCurrentBranch) {
    return { allowed: false, reason: 'Không thể xóa nhánh đang checkout hiện tại' }
  }
  if (!input.isDoneOnJira) {
    return { allowed: false, reason: 'Task chưa ở trạng thái Done trên Jira' }
  }
  if (!input.isMergedToStaging) {
    return { allowed: false, reason: 'Nhánh chưa được merge vào origin/staging' }
  }
  return { allowed: true }
}
