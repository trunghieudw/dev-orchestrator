import type { BadgeTone } from '../semantic'
import type {
  CapacityLoadLevel,
  LeaderActionResult,
  LeaderBoardResponse,
  LeaderCapabilities,
  LeaderComplianceStatus,
  LeaderHandedOffQaIssue,
  LeaderMemberCapacity,
  LeaderStatusBucket,
  LeaderTaskCard,
  LeaderTriageItem,
} from '../types'

export type LeaderViewMode = 'members' | 'status' | 'logwork'
export type LeaderQuickFilter =
  | 'all'
  | 'action'
  | 'alerts'
  | 'stale_dev'
  | 'stale_qa'
  | 'overdue'
  | 'due_soon'
  | 'missing_input'
  | 'scope_creep'

export const LEADER_STATUS_COLUMNS: ReadonlyArray<{
  bucket: LeaderStatusBucket
  label: string
  tone: BadgeTone
}> = [
  { bucket: 'todo', label: 'To Do', tone: 'neutral' },
  { bucket: 'in_progress', label: 'In Progress', tone: 'info' },
  { bucket: 'waiting_qa', label: 'Chờ kiểm', tone: 'review' },
  { bucket: 'done', label: 'Done', tone: 'success' },
]

export function statusBucketTone(bucket: LeaderStatusBucket): BadgeTone {
  switch (bucket) {
    case 'done':
      return 'success'
    case 'waiting_qa':
      return 'review'
    case 'in_progress':
      return 'info'
    case 'todo':
      return 'neutral'
  }
}

export function capacityLevelMeta(level: CapacityLoadLevel): {
  label: string
  tone: BadgeTone
  barColor: string
} {
  switch (level) {
    case 'overloaded':
      return { label: 'Quá tải', tone: 'danger', barColor: '#EF4444' }
    case 'warning':
      return { label: 'Sát ngưỡng', tone: 'warning', barColor: '#F59E0B' }
    case 'normal':
      return { label: 'Ổn định', tone: 'success', barColor: '#22C55E' }
  }
}

export function formatLeaderDuration(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds || 0))
  if (safe === 0) return '0h'
  const totalMinutes = Math.round(safe / 60)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours === 0) return `${minutes}m`
  if (minutes === 0) return `${hours}h`
  return `${hours}h${String(minutes).padStart(2, '0')}m`
}

export function formatComplianceHours(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds || 0))
  if (safe === 0) return '0h'
  const hours = safe / 3600
  const rounded1 = Math.round(hours * 10) / 10
  return `${rounded1.toFixed(1)}h`
}

export function complianceCellMeta(status: LeaderComplianceStatus): {
  label: string
  cellClass: string
} {
  switch (status) {
    case 'complete':
      return {
        label: 'Đạt chuẩn',
        cellClass:
          'border-[#BBF7D0] bg-[#F0FDF4] text-[#166534] dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-300',
      }
    case 'partial':
      return {
        label: 'Thiếu giờ',
        cellClass:
          'border-[#FDE68A] bg-[#FFFBEB] text-[#92400E] dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-300',
      }
    case 'missing':
      return {
        label: 'Chưa log',
        cellClass:
          'border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C] dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-300',
      }
    case 'weekend':
      return {
        label: 'Cuối tuần',
        cellClass:
          'border-[#EBEBEB] bg-[#FAFAFA] text-[#9CA3AF] dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-500',
      }
    case 'future':
      return {
        label: 'Chưa tới',
        cellClass:
          'border-dashed border-[#E4E4E7] bg-white text-[#9CA3AF] dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-500',
      }
  }
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function toLocalIso(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

export function computeWorkWeekPreset(
  preset: 'this_week' | 'last_week',
  baseDate: Date = new Date(),
): { from: string; to: string } {
  const anchor = new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate())
  const dow = anchor.getDay() // 0=CN, 1=T2 ... 6=T7
  const diffToMonday = dow === 0 ? -6 : 1 - dow
  anchor.setDate(anchor.getDate() + diffToMonday + (preset === 'last_week' ? -7 : 0))
  const friday = new Date(anchor)
  friday.setDate(anchor.getDate() + 4)
  return {
    from: toLocalIso(anchor),
    to: toLocalIso(friday),
  }
}

export function formatWaitingAge(hours: number): string {
  const safe = Math.max(0, Math.round(hours || 0))
  if (safe < 24) return `${safe}h chờ`
  const days = Math.floor(safe / 24)
  const remHours = safe % 24
  return remHours > 0 ? `${days}d ${remHours}h chờ` : `${days}d chờ`
}

export function matchesLeaderCardFilter(
  card: LeaderTaskCard,
  filter: LeaderQuickFilter,
  query: string,
  memberFilter: string,
  reporterFilter: string,
  onlyOpenSprint = false,
): boolean {
  if (onlyOpenSprint && !(card.inOpenSprint ?? card.inActiveSprint)) return false
  if (filter === 'action' && !card.needsLeaderAction) return false
  if (filter === 'alerts' && !card.isStale && !card.isOverdue && !card.isDueSoon) return false
  if (filter === 'stale_dev' && !card.isStaleInProgress) return false
  if (filter === 'stale_qa' && !card.isStaleReview) return false
  if (filter === 'overdue' && !card.isOverdue) return false
  if (filter === 'due_soon' && !card.isDueSoon) return false
  if (filter === 'missing_input' && !card.isMissingInput) return false
  if (filter === 'scope_creep' && !card.isScopeCreep) return false

  if (memberFilter && (card.assigneeUsername ?? '') !== memberFilter) return false
  if (reporterFilter && (card.reporterUsername ?? '') !== reporterFilter) return false

  const needle = query.trim().toLowerCase()
  if (!needle) return true
  return (
    card.key.toLowerCase().includes(needle) ||
    card.summary.toLowerCase().includes(needle) ||
    (card.assigneeDisplayName ?? '').toLowerCase().includes(needle) ||
    (card.reporterDisplayName ?? '').toLowerCase().includes(needle) ||
    card.statusName.toLowerCase().includes(needle)
  )
}

export function filterLeaderMembers(
  members: LeaderMemberCapacity[],
  filter: LeaderQuickFilter,
  query: string,
  memberFilter: string,
  reporterFilter: string,
  onlyOpenSprint = false,
): LeaderMemberCapacity[] {
  return members
    .filter((member) => !memberFilter || member.username === memberFilter)
    .map((member) => {
      const filteredTasks = member.tasks.filter((card) =>
        matchesLeaderCardFilter(card, filter, query, memberFilter, reporterFilter, onlyOpenSprint),
      )
      return { ...member, tasks: filteredTasks }
    })
    .filter((member) => {
      if (memberFilter === member.username) return true
      if (filter !== 'all' || query.trim() || reporterFilter) {
        return member.tasks.length > 0
      }
      if (onlyOpenSprint) {
        return member.tasks.length > 0
      }
      return member.isConfigured || member.tasks.length > 0
    })
}

export function filterHandedOffQaIssues(
  issues: readonly LeaderHandedOffQaIssue[],
  filter: LeaderQuickFilter,
  query: string,
  memberFilter: string,
  onlyOpenSprint = false,
): LeaderHandedOffQaIssue[] {
  if (memberFilter) return []
  const needle = query.trim().toLowerCase()
  return issues.filter((card) => {
    if (card.statusBucket === 'done') return false
    if (!matchesLeaderCardFilter(card, filter, '', '', '', onlyOpenSprint)) return false
    if (!needle) return true
    return (
      card.key.toLowerCase().includes(needle) ||
      card.summary.toLowerCase().includes(needle) ||
      card.statusName.toLowerCase().includes(needle) ||
      (card.currentHolderDisplayName ?? '').toLowerCase().includes(needle) ||
      (card.currentHolderUsername ?? '').toLowerCase().includes(needle) ||
      (card.assigneeDisplayName ?? '').toLowerCase().includes(needle)
    )
  })
}

export function filterStatusBoardTasks(
  tasks: readonly LeaderTaskCard[],
  handedOffToQaIssues: readonly LeaderHandedOffQaIssue[],
  filter: LeaderQuickFilter,
  query: string,
  memberFilter: string,
  onlyOpenSprint = false,
): LeaderTaskCard[] {
  const combined: LeaderTaskCard[] = [...tasks]
  const seen = new Set(tasks.map((t) => t.key))
  if (!memberFilter) {
    for (const qa of handedOffToQaIssues) {
      if (!seen.has(qa.key)) {
        seen.add(qa.key)
        combined.push(qa)
      }
    }
  }
  return combined.filter((card) => matchesLeaderCardFilter(card, filter, query, memberFilter, '', onlyOpenSprint))
}

export function formatSprintDateShort(value: string | null | undefined): string | null {
  if (!value) return null
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim())
  if (!match) return null
  return `${match[3]}/${match[2]}`
}

export function filterTriageItems(
  items: LeaderTriageItem[],
  query: string,
  reporterFilter: string,
): LeaderTriageItem[] {
  const needle = query.trim().toLowerCase()
  return items.filter((item) => {
    if (reporterFilter && (item.reporterUsername ?? '') !== reporterFilter) return false
    if (!needle) return true
    return (
      item.key.toLowerCase().includes(needle) ||
      item.summary.toLowerCase().includes(needle) ||
      (item.reporterDisplayName ?? '').toLowerCase().includes(needle)
    )
  })
}

export function buildStructuredDispatchNote(input: {
  focusPoint: string
  acceptanceNote: string
  freeNote: string
}): string {
  const lines: string[] = []
  if (input.focusPoint.trim()) {
    lines.push(`- Trọng tâm xử lý: ${input.focusPoint.trim()}`)
  }
  if (input.acceptanceNote.trim()) {
    lines.push(`- Lưu ý bàn giao / QA: ${input.acceptanceNote.trim()}`)
  }
  if (input.freeNote.trim()) {
    lines.push(input.freeNote.trim())
  }
  return lines.join('\n')
}

/** Cập nhật lạc quan sau khi giao việc BA Triage để đảm bảo Inbox Zero tức thì trước khi refresh server. */
export function applyOptimisticDispatch(
  board: LeaderBoardResponse,
  issueKey: string,
): LeaderBoardResponse {
  const upperKey = issueKey.trim().toUpperCase()
  const nextTriage = board.triageQueue.filter((item) => item.key.toUpperCase() !== upperKey)
  const keys = new Set<string>()
  for (const item of nextTriage) keys.add(item.key.toUpperCase())
  for (const task of board.tasks) {
    if (task.needsLeaderAction) keys.add(task.key.toUpperCase())
  }
  return {
    ...board,
    triageQueue: nextTriage,
    needsLeaderActionCount: keys.size,
  }
}

export function canDispatchLeaderTask(capabilities?: LeaderCapabilities | null): boolean {
  return Boolean(capabilities?.permissions.assignIssues && capabilities.actions.canDispatch)
}

export function canReassignLeaderTask(capabilities?: LeaderCapabilities | null): boolean {
  return Boolean(capabilities?.permissions.assignIssues && capabilities.actions.canReassign)
}

export function canTransitionLeaderTask(capabilities?: LeaderCapabilities | null): boolean {
  return Boolean(capabilities?.permissions.transitionIssues && capabilities.actions.canTransition)
}

export function summarizeLeaderActionResult(
  result: LeaderActionResult,
  successLabel: string,
): { message: string; tone: 'ok' | 'err' } {
  if (!result.ok) {
    return {
      message: result.warnings[0] || `Thao tác ${result.issueKey} thất bại`,
      tone: 'err',
    }
  }
  if (result.partial && result.warnings.length > 0) {
    return {
      message: `${successLabel} (${result.issueKey}) — lưu ý bước phụ: ${result.warnings.join('; ')}`,
      tone: 'err',
    }
  }
  return {
    message: `${successLabel} (${result.issueKey})`,
    tone: 'ok',
  }
}
