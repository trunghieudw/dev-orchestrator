import type { BadgeTone } from '../semantic'
import type {
  CapacityLoadLevel,
  LeaderActionResult,
  LeaderBoardResponse,
  LeaderCapabilities,
  LeaderMemberCapacity,
  LeaderStatusBucket,
  LeaderTaskCard,
  LeaderTriageItem,
} from '../types'

export type LeaderViewMode = 'members' | 'status'
export type LeaderQuickFilter = 'all' | 'alerts' | 'scope_creep'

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
): boolean {
  if (filter === 'alerts' && !card.isStale && !card.isOverdue) return false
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
): LeaderMemberCapacity[] {
  return members
    .filter((member) => !memberFilter || member.username === memberFilter)
    .map((member) => {
      const filteredTasks = member.tasks.filter((card) =>
        matchesLeaderCardFilter(card, filter, query, memberFilter, reporterFilter),
      )
      return { ...member, tasks: filteredTasks }
    })
    .filter((member) => {
      if (memberFilter === member.username) return true
      if (filter !== 'all' || query.trim() || reporterFilter) {
        return member.tasks.length > 0
      }
      return member.isConfigured || member.tasks.length > 0
    })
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
  return {
    ...board,
    triageQueue: board.triageQueue.filter((item) => item.key.toUpperCase() !== upperKey),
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
