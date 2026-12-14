import { DEFAULT_LOCAL_OFFSET_MINUTES, dateInTimezoneOffset } from './jira-time'
import type {
  LeaderBottleneckSummary,
  LeaderHandedOffQaIssue,
  LeaderMemberCapacity,
  LeaderRhythmHighlights,
  LeaderSprintHealth,
  LeaderTaskCard,
  LeaderTriageItem,
} from './leader-board'
import type { LeaderLogworkComplianceResponse } from './leader-logwork-compliance'
import { getPreviousWorkDay } from './workday'

export type LeaderStandupDigestMode = 'standup' | 'eod'

export type LeaderStandupDigestStats = {
  doneCount: number
  handedOffCount: number
  inProgressCount: number
  blockerCount: number
  scopeCreepCount: number
  loggedMembersCount: number
  totalMembersCount: number
}

export type LeaderStandupDigestResponse = {
  projectKey: string
  date: string
  previousWorkDate: string
  mode: LeaderStandupDigestMode
  generatedAt: string
  markdown: string
  stats: LeaderStandupDigestStats
  warnings: string[]
}

export type DigestBoardInput = {
  projectKey: string
  sprintHealth: LeaderSprintHealth
  bottlenecks: LeaderBottleneckSummary
  rhythmHighlights: LeaderRhythmHighlights
  members: LeaderMemberCapacity[]
  tasks: LeaderTaskCard[]
  handedOffToQaIssues: LeaderHandedOffQaIssue[]
  triageQueue: LeaderTriageItem[]
  warnings: string[]
}

function shortSummary(text: string, maxLen = 78): string {
  const clean = text.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (clean.length <= maxLen) return clean
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`
}

function formatCompactDuration(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds || 0))
  if (safe === 0) return '0h'
  const totalMinutes = Math.round(safe / 60)
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours === 0) return `${minutes}m`
  if (minutes === 0) return `${hours}h`
  return `${hours}h${String(minutes).padStart(2, '0')}m`
}

function formatHoursOneDecimal(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds || 0))
  if (safe === 0) return '0h'
  return `${(safe / 3600).toFixed(1)}h`
}

function mergeUniqueTasks(
  tasks: readonly LeaderTaskCard[],
  handedOffToQaIssues: readonly LeaderHandedOffQaIssue[],
): LeaderTaskCard[] {
  const out: LeaderTaskCard[] = []
  const seen = new Set<string>()
  for (const item of [...tasks, ...handedOffToQaIssues]) {
    if (seen.has(item.key)) continue
    seen.add(item.key)
    out.push(item)
  }
  return out
}

function summarizeDayCompliance(
  compliance: Pick<LeaderLogworkComplianceResponse, 'days' | 'members'>,
  targetDate: string,
): {
  hasColumn: boolean
  loggedCount: number
  completeCount: number
  totalMembersCount: number
  laggingLabels: string[]
} {
  const totalMembersCount = compliance.members.length
  const hasColumn = compliance.days.some((d) => d.date === targetDate)
  let loggedCount = 0
  let completeCount = 0
  const laggingLabels: string[] = []

  for (const row of compliance.members) {
    const cell = row.cells.find((c) => c.date === targetDate)
    if (!cell) continue
    if (cell.loggedSeconds > 0) loggedCount += 1
    if (cell.status === 'complete') {
      completeCount += 1
    } else if (cell.status === 'partial' || cell.status === 'missing') {
      laggingLabels.push(
        `${row.displayName} (${formatHoursOneDecimal(cell.loggedSeconds)}/${formatHoursOneDecimal(cell.targetSeconds)})`,
      )
    }
  }

  return {
    hasColumn,
    loggedCount,
    completeCount,
    totalMembersCount,
    laggingLabels,
  }
}

export function buildLeaderStandupDigest(input: {
  board: DigestBoardInput
  compliance: Pick<LeaderLogworkComplianceResponse, 'days' | 'members' | 'summary' | 'warnings'>
  date?: string
  mode?: LeaderStandupDigestMode
  workDays?: readonly number[]
  skipDates?: readonly string[]
  nowMs?: number
}): LeaderStandupDigestResponse {
  const nowMs = input.nowMs ?? Date.now()
  const todayLocal = dateInTimezoneOffset(nowMs, DEFAULT_LOCAL_OFFSET_MINUTES) ?? '1970-01-01'
  const date = input.date?.trim() || todayLocal
  const mode: LeaderStandupDigestMode = input.mode === 'eod' ? 'eod' : 'standup'
  const previousWorkDate = getPreviousWorkDay(date, input.workDays, input.skipDates)

  const { board, compliance } = input
  const handedOffByKey = new Map<string, LeaderHandedOffQaIssue>(
    board.handedOffToQaIssues.map((item) => [item.key, item]),
  )
  const allTracked = mergeUniqueTasks(board.tasks, board.handedOffToQaIssues)

  // 1. Đã xong & Bàn giao QA
  const doneItems: LeaderTaskCard[] = []
  const handedOffItems: LeaderTaskCard[] = []
  for (const card of allTracked) {
    const updatedDate = dateInTimezoneOffset(card.updated, DEFAULT_LOCAL_OFFSET_MINUTES)
    if (card.statusBucket === 'done') {
      const matchesWindow =
        mode === 'standup'
          ? updatedDate === previousWorkDate || updatedDate === date || (!updatedDate && card.inOpenSprint)
          : updatedDate === date || (!updatedDate && card.inOpenSprint)
      if (matchesWindow) doneItems.push(card)
      continue
    }
    const isExternalQa = handedOffByKey.has(card.key)
    if (isExternalQa || card.statusBucket === 'waiting_qa') {
      handedOffItems.push(card)
    }
  }

  // 2. Đang làm hôm nay (gom theo members)
  let inProgressCount = 0
  const memberInProgressLines: string[] = []
  for (const member of board.members) {
    const activeInProgress = member.tasks.filter((t) => t.statusBucket === 'in_progress')
    inProgressCount += activeInProgress.length
    if (activeInProgress.length === 0) {
      const hint = member.todoCount > 0 ? `_(chưa In Progress · ${member.todoCount} To Do)_` : '_(chưa có task In Progress)_'
      memberInProgressLines.push(`- **${member.displayName}:** ${hint}`)
      continue
    }
    memberInProgressLines.push(`- **${member.displayName}:**`)
    for (const card of activeInProgress) {
      const metaParts: string[] = []
      if (card.remainingEstimateSeconds > 0) metaParts.push(`còn ${formatCompactDuration(card.remainingEstimateSeconds)}`)
      if (card.isScopeCreep) metaParts.push('Phát sinh')
      if (!card.inOpenSprint) metaParts.push('ngoài Sprint')
      const suffix = metaParts.length > 0 ? ` _(${metaParts.join(' · ')})_` : ''
      memberInProgressLines.push(`  - \`${card.key}\` ${shortSummary(card.summary)}${suffix}`)
    }
  }

  // 3. Đang kẹt / Cần Leader hỗ trợ
  const blockerItems = allTracked.filter(
    (card) => card.statusBucket !== 'done' && (card.isOverdue || card.isStaleReview || card.isStaleInProgress),
  )
  const scopeCreepTasks = allTracked.filter((card) => card.isScopeCreep)
  const blockerLines: string[] = []
  for (const card of blockerItems) {
    const flags: string[] = []
    if (card.isOverdue) flags.push(`Quá hạn ${card.overdueDays}d`)
    if (card.isStaleReview) flags.push(`Kẹt QA ${card.staleDays}d`)
    if (card.isStaleInProgress) flags.push(`Treo Dev ${card.staleDays}d`)
    const externalQa = handedOffByKey.get(card.key)
    const owner = externalQa
      ? `QA: ${externalQa.currentHolderDisplayName || externalQa.currentHolderUsername || 'QA'}`
      : card.assigneeDisplayName || card.assigneeUsername || 'Chưa giao'
    blockerLines.push(`- \`${card.key}\` [${flags.join(', ')}] ${shortSummary(card.summary, 66)} — ${owner}`)
  }
  if (board.triageQueue.length > 0) {
    const keys = board.triageQueue
      .slice(0, 5)
      .map((item) => `\`${item.key}\``)
      .join(', ')
    const extra = board.triageQueue.length > 5 ? ` (+${board.triageQueue.length - 5})` : ''
    blockerLines.push(`- **BA chờ giao (${board.triageQueue.length}):** ${keys}${extra}`)
  }
  if (board.sprintHealth.scopeCreepCount > 0) {
    const creepKeys = scopeCreepTasks
      .slice(0, 6)
      .map((t) => `\`${t.key}\``)
      .join(', ')
    const extra = scopeCreepTasks.length > 6 ? ` (+${scopeCreepTasks.length - 6})` : ''
    blockerLines.push(
      `- **Scope Creep (Phát sinh giữa Sprint):** +${board.sprintHealth.scopeCreepCount} task (${board.sprintHealth.scopeCreepPercent}%)${creepKeys ? `: ${creepKeys}${extra}` : ''}`,
    )
  }

  // 4. Tiến độ Sprint & Logwork 9h
  const sprintLabel = board.sprintHealth.sprintName || board.sprintHealth.sprint?.name || board.projectKey
  const doneSprint = board.sprintHealth.counts.done
  const totalSprint = board.sprintHealth.totalTasks
  const completionPct = board.rhythmHighlights.activeSprintCompletionPercent

  const targetDayCompliance = summarizeDayCompliance(compliance, date)
  const prevDayCompliance = previousWorkDate !== date ? summarizeDayCompliance(compliance, previousWorkDate) : null

  const title =
    mode === 'eod'
      ? `### Báo cáo cuối ngày (EOD) · ${board.projectKey} (${date})`
      : `### Daily Standup · ${board.projectKey} (${date})`

  const section1Lines: string[] = []
  for (const card of doneItems) {
    const externalQa = handedOffByKey.get(card.key)
    const actor = externalQa
      ? `${card.statusName} · QA: ${externalQa.currentHolderDisplayName || externalQa.currentHolderUsername || 'QA'}`
      : `${card.statusName} · ${card.assigneeDisplayName || card.assigneeUsername || 'Team'}`
    section1Lines.push(`- \`${card.key}\` ${shortSummary(card.summary)} — _${actor}_`)
  }
  for (const card of handedOffItems) {
    const externalQa = handedOffByKey.get(card.key)
    const holder = externalQa
      ? `QA: ${externalQa.currentHolderDisplayName || externalQa.currentHolderUsername || 'QA'} (${externalQa.waitingDays}d)`
      : `${card.statusName} · ${card.assigneeDisplayName || card.assigneeUsername || 'QA'}`
    section1Lines.push(`- \`${card.key}\` ${shortSummary(card.summary)} — _${holder}_`)
  }

  const section4Lines: string[] = [
    `- **Sprint ${sprintLabel}:** ${doneSprint}/${totalSprint} task hoàn thành (${completionPct}%) · Chờ kiểm: ${board.sprintHealth.counts.waitingQa} · Đang làm: ${board.sprintHealth.counts.inProgress}`,
  ]
  if (targetDayCompliance.totalMembersCount > 0) {
    const laggingNote =
      targetDayCompliance.laggingLabels.length > 0
        ? ` · Thiếu/chưa đủ: ${targetDayCompliance.laggingLabels.join(', ')}`
        : ' · Toàn team đạt chuẩn'
    section4Lines.push(
      `- **Logwork 9h (${date}):** ${targetDayCompliance.completeCount}/${targetDayCompliance.totalMembersCount} đạt 9h · ${targetDayCompliance.loggedCount}/${targetDayCompliance.totalMembersCount} đã ghi giờ${laggingNote}`,
    )
  } else {
    section4Lines.push(`- **Logwork 9h (${date}):** Chưa cấu hình danh sách thành viên để đối chiếu 9h.`)
  }
  if (mode === 'standup' && prevDayCompliance && prevDayCompliance.hasColumn && prevDayCompliance.totalMembersCount > 0) {
    const prevLag =
      prevDayCompliance.laggingLabels.length > 0
        ? ` · Thiếu: ${prevDayCompliance.laggingLabels.join(', ')}`
        : ' · Toàn team đạt 9h'
    section4Lines.push(
      `- **Hôm trước (${previousWorkDate}):** ${prevDayCompliance.completeCount}/${prevDayCompliance.totalMembersCount} đạt 9h${prevLag}`,
    )
  }

  const sections = [
    title,
    '',
    `**1. Đã xong & Bàn giao QA (${doneItems.length + handedOffItems.length})**`,
    ...(section1Lines.length > 0 ? section1Lines : ['- Chưa có task hoàn thành hoặc bàn giao QA mới.']),
    '',
    `**2. Đang làm hôm nay (${inProgressCount} task)**`,
    ...(memberInProgressLines.length > 0 ? memberInProgressLines : ['- Chưa cấu hình thành viên trong Team Hub.']),
    '',
    `**3. Đang kẹt / Cần Leader hỗ trợ (${blockerItems.length} cảnh báo)**`,
    ...(blockerLines.length > 0 ? blockerLines : ['- Không có tắc nghẽn đáng chú ý.']),
    '',
    '**4. Tiến độ Sprint & Logwork 9h**',
    ...section4Lines,
  ]

  const warnings = [...new Set([...board.warnings, ...compliance.warnings])]

  return {
    projectKey: board.projectKey,
    date,
    previousWorkDate,
    mode,
    generatedAt: new Date(nowMs).toISOString(),
    markdown: sections.join('\n'),
    stats: {
      doneCount: doneItems.length,
      handedOffCount: board.handedOffToQaIssues.length,
      inProgressCount,
      blockerCount: blockerItems.length,
      scopeCreepCount: board.sprintHealth.scopeCreepCount,
      loggedMembersCount: targetDayCompliance.loggedCount,
      totalMembersCount: targetDayCompliance.totalMembersCount,
    },
    warnings,
  }
}
