import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  FolderKanban,
  Inbox,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  Settings,
  UserPlus,
  X,
} from 'lucide-react'
import {
  errorText,
  executeLeaderQuickAction,
  getLeaderBoard,
  getLeaderTaskTransitions,
} from '../api/client'
import { priorityTone } from '../semantic'
import type {
  JiraTransition,
  LeaderBoardResponse,
  LeaderCapabilities,
  LeaderTaskCard,
  LeaderTriageItem,
} from '../types'
import {
  LEADER_STATUS_COLUMNS,
  applyOptimisticDispatch,
  canDispatchLeaderTask,
  canReassignLeaderTask,
  canTransitionLeaderTask,
  capacityLevelMeta,
  filterLeaderMembers,
  filterTriageItems,
  formatLeaderDuration,
  formatWaitingAge,
  matchesLeaderCardFilter,
  statusBucketTone,
  summarizeLeaderActionResult,
  type LeaderQuickFilter,
  type LeaderViewMode,
} from '../utils/leader-board'
import { LeaderDispatchDrawer } from './LeaderDispatchDrawer'
import { StatusBadge } from './StatusBadge'

type Props = {
  reloadKey: number
  onOpenTask: (key: string) => void
  onOpenSettings: () => void
  onNotify: (message: string, tone: 'ok' | 'err') => void
  onBoardLoaded?: (payload: { capabilities: LeaderCapabilities; triageCount: number }) => void
}

type ActiveQuickPopover = {
  issueKey: string
  mode: 'reassign' | 'transition'
  currentAssignee: string | null
  statusName: string
}

const TRIAGE_COLLAPSE_KEY = 'orchestrator-leader-triage-collapsed'

function readTriageCollapsed(): boolean {
  try {
    return localStorage.getItem(TRIAGE_COLLAPSE_KEY) === '1'
  } catch {
    return false
  }
}

export function LeaderBoardPage({
  reloadKey,
  onOpenTask,
  onOpenSettings,
  onNotify,
  onBoardLoaded,
}: Props) {
  const [board, setBoard] = useState<LeaderBoardResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [viewMode, setViewMode] = useState<LeaderViewMode>('members')
  const [quickFilter, setQuickFilter] = useState<LeaderQuickFilter>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [memberFilter, setMemberFilter] = useState('')
  const [reporterFilter, setReporterFilter] = useState('')

  const [triageCollapsed, setTriageCollapsed] = useState<boolean>(readTriageCollapsed)
  const [selectedTriage, setSelectedTriage] = useState<LeaderTriageItem | null>(null)

  const [quickPopover, setQuickPopover] = useState<ActiveQuickPopover | null>(null)
  const [quickAssignee, setQuickAssignee] = useState('')
  const [quickTransitionId, setQuickTransitionId] = useState('')
  const [quickNote, setQuickNote] = useState('')
  const [quickTransitions, setQuickTransitions] = useState<JiraTransition[]>([])
  const [loadingTransitions, setLoadingTransitions] = useState(false)
  const [quickSubmitting, setQuickSubmitting] = useState(false)

  const loadBoard = useCallback(
    async (forceRefresh = false) => {
      if (forceRefresh) setRefreshing(true)
      else setLoading((prev) => (board ? false : prev))
      setError(null)
      try {
        const res = await getLeaderBoard({ refresh: forceRefresh })
        setBoard(res)
        onBoardLoaded?.({
          capabilities: res.capabilities,
          triageCount: res.triageQueue.length,
        })
      } catch (err) {
        setError(errorText(err))
      } finally {
        setLoading(false)
        setRefreshing(false)
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [onBoardLoaded],
  )

  useEffect(() => {
    void loadBoard(false)
  }, [reloadKey, loadBoard])

  function toggleTriageCollapsed() {
    setTriageCollapsed((prev) => {
      const next = !prev
      try {
        localStorage.setItem(TRIAGE_COLLAPSE_KEY, next ? '1' : '0')
      } catch {
        // Ignore storage restrictions
      }
      return next
    })
  }

  async function openQuickAction(card: LeaderTaskCard, mode: 'reassign' | 'transition') {
    setQuickPopover({
      issueKey: card.key,
      mode,
      currentAssignee: card.assigneeUsername,
      statusName: card.statusName,
    })
    setQuickAssignee(card.assigneeUsername ?? '')
    setQuickTransitionId('')
    setQuickNote('')
    setQuickTransitions([])
    if (mode === 'transition') {
      setLoadingTransitions(true)
      try {
        const res = await getLeaderTaskTransitions(card.key)
        setQuickTransitions(res.transitions)
      } catch (err) {
        onNotify(errorText(err), 'err')
      } finally {
        setLoadingTransitions(false)
      }
    }
  }

  async function submitQuickAction() {
    if (!quickPopover) return
    setQuickSubmitting(true)
    try {
      const result = await executeLeaderQuickAction(
        quickPopover.issueKey,
        quickPopover.mode === 'reassign'
          ? {
              action: 'reassign',
              assigneeUsername: quickAssignee.trim(),
              note: quickNote.trim() || undefined,
            }
          : {
              action: 'transition',
              transitionId: quickTransitionId.trim(),
              note: quickNote.trim() || undefined,
            },
      )
      const summary = summarizeLeaderActionResult(
        result,
        quickPopover.mode === 'reassign' ? 'Đã chuyển người xử lý' : 'Đã chuyển trạng thái',
      )
      onNotify(summary.message, summary.tone)
      if (result.ok) {
        setQuickPopover(null)
        await loadBoard(true)
      }
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setQuickSubmitting(false)
    }
  }

  const reporterOptions = useMemo(() => {
    if (!board) return []
    const map = new Map<string, string>()
    for (const item of [...board.triageQueue, ...board.tasks]) {
      if (item.reporterUsername) {
        map.set(item.reporterUsername, item.reporterDisplayName || item.reporterUsername)
      }
    }
    return [...map.entries()]
      .map(([username, displayName]) => ({ username, displayName }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName))
  }, [board])

  const filteredTriage = useMemo(() => {
    if (!board) return []
    return filterTriageItems(board.triageQueue, searchQuery, reporterFilter)
  }, [board, reporterFilter, searchQuery])

  const filteredMembers = useMemo(() => {
    if (!board) return []
    return filterLeaderMembers(board.members, quickFilter, searchQuery, memberFilter, reporterFilter)
  }, [board, memberFilter, quickFilter, reporterFilter, searchQuery])

  const filteredStatusCards = useMemo(() => {
    if (!board) return []
    return board.tasks.filter((card) =>
      matchesLeaderCardFilter(card, quickFilter, searchQuery, memberFilter, reporterFilter),
    )
  }, [board, memberFilter, quickFilter, reporterFilter, searchQuery])

  const cardsByStatusBucket = useMemo(() => {
    const grouped: Record<LeaderTaskCard['statusBucket'], LeaderTaskCard[]> = {
      todo: [],
      in_progress: [],
      waiting_qa: [],
      done: [],
    }
    for (const card of filteredStatusCards) {
      grouped[card.statusBucket].push(card)
    }
    return grouped
  }, [filteredStatusCards])

  function renderTaskCard(card: LeaderTaskCard, options: { showAssigneeChip: boolean; surface: 'card' | 'white' }) {
    const canReassign = canReassignLeaderTask(board?.capabilities)
    const canTransition = canTransitionLeaderTask(board?.capabilities)
    const activeQuick = quickPopover?.issueKey === card.key ? quickPopover : null

    return (
      <article
        key={card.key}
        className="rounded-[12px] border border-[#EBEBEB] bg-white p-3 space-y-2 transition-colors hover:border-[#D4D4D8] dark:border-zinc-800 dark:bg-zinc-950 dark:hover:border-zinc-700"
      >
        {/* Nhóm 1: Key + Type + Priority */}
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => onOpenTask(card.key)}
              className="key hover:text-[#1D8BF1] hover:underline"
              title="Mở trong Task Workspace"
            >
              {card.key}
            </button>
            <span className="truncate rounded-md bg-[#F4F4F5] px-1.5 py-0.5 text-[10.5px] font-medium text-[#52525B] dark:bg-zinc-800 dark:text-zinc-300">
              {card.issueType}
            </span>
          </div>
          {card.priority ? (
            <StatusBadge tone={priorityTone(card.priority)} tier="neutral" surface={options.surface}>
              {card.priority}
            </StatusBadge>
          ) : null}
        </div>

        {/* Nhóm 2: Tiêu đề (tối đa 2 dòng) */}
        <p
          onClick={() => onOpenTask(card.key)}
          className="line-clamp-2 cursor-pointer text-[13px] font-medium leading-[1.35] text-[#111111] hover:text-[#1D8BF1] dark:text-zinc-100"
          title={card.summary}
        >
          {card.summary}
        </p>

        {/* Nhóm 3: Trạng thái + Spent / Remaining (+ Assignee ở mode Trạng thái) */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] tabular-nums text-[#52525B] dark:text-zinc-400">
          <div className="flex min-w-0 items-center gap-1.5">
            <StatusBadge tone={statusBucketTone(card.statusBucket)} surface="white">
              {card.statusName}
            </StatusBadge>
            {options.showAssigneeChip ? (
              <span className="truncate text-[11.5px] text-[#71717A] dark:text-zinc-400">
                {card.assigneeDisplayName || 'Chưa giao'}
              </span>
            ) : null}
          </div>
          <span>
            {formatLeaderDuration(card.timeSpentSeconds)} / {formatLeaderDuration(card.remainingEstimateSeconds)}
          </span>
        </div>

        {/* Nhóm 4: Cờ cảnh báo + Hành động nhanh */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
          <div className="flex flex-wrap items-center gap-1">
            {card.isOverdue ? (
              <StatusBadge tone="danger" surface="white">
                Quá hạn {card.overdueDays}d
              </StatusBadge>
            ) : null}
            {card.isStale ? (
              <StatusBadge tone="warning" surface="white" title={card.staleReason ?? undefined}>
                Treo {card.staleDays}d
              </StatusBadge>
            ) : null}
            {card.isScopeCreep ? (
              <StatusBadge tone="info" surface="white">
                Scope Creep
              </StatusBadge>
            ) : null}
          </div>

          <div className="ml-auto flex items-center gap-1">
            <button
              type="button"
              disabled={!canReassign}
              title={canReassign ? 'Đổi người xử lý' : 'Jira PAT không có quyền ASSIGN_ISSUES'}
              onClick={() => void openQuickAction(card, 'reassign')}
              className="inline-flex h-6 items-center gap-1 rounded-md border border-[#E4E4E7] bg-white px-2 text-[11px] font-medium text-[#111111] transition-colors hover:bg-[#F5F5F5] disabled:cursor-not-allowed disabled:opacity-45 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <UserPlus size={12} strokeWidth={1.5} />
              Đổi
            </button>
            <button
              type="button"
              disabled={!canTransition}
              title={canTransition ? 'Chuyển trạng thái Jira' : 'Jira PAT không có quyền TRANSITION_ISSUES'}
              onClick={() => void openQuickAction(card, 'transition')}
              className="inline-flex h-6 items-center gap-1 rounded-md border border-[#E4E4E7] bg-white px-2 text-[11px] font-medium text-[#111111] transition-colors hover:bg-[#F5F5F5] disabled:cursor-not-allowed disabled:opacity-45 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
            >
              <ArrowRightLeft size={12} strokeWidth={1.5} />
              Trạng thái
            </button>
            <button
              type="button"
              title="Mở Task Workspace"
              onClick={() => onOpenTask(card.key)}
              className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-[#E4E4E7] bg-white text-[#52525B] transition-colors hover:bg-[#F5F5F5] hover:text-[#111111] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
            >
              <FolderKanban size={12} strokeWidth={1.5} />
            </button>
          </div>
        </div>

        {/* Inline Quick Action Form (chỉ mở đúng trên card đang chọn) */}
        {activeQuick ? (
          <div className="mt-2 space-y-2 rounded-lg border border-[#E4E4E7] bg-[#F5F5F5] p-2.5 dark:border-zinc-700 dark:bg-zinc-900">
            <div className="flex items-center justify-between text-[11.5px] font-semibold text-[#111111] dark:text-zinc-100">
              <span>{activeQuick.mode === 'reassign' ? 'Chuyển người xử lý' : 'Chuyển trạng thái Jira'}</span>
              <button
                type="button"
                aria-label="Hủy"
                onClick={() => setQuickPopover(null)}
                className="text-[#71717A] hover:text-[#111111] dark:hover:text-zinc-100"
              >
                <X size={13} strokeWidth={1.6} />
              </button>
            </div>

            {activeQuick.mode === 'reassign' ? (
              <select
                value={quickAssignee}
                onChange={(e) => setQuickAssignee(e.target.value)}
                className="h-8 w-full rounded-md border border-[#E2E2E2] bg-white px-2 text-[12px] text-[#111111] outline-none focus:border-[#1D8BF1] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              >
                <option value="">Chọn thành viên...</option>
                {board?.members.map((member) => (
                  <option key={member.username} value={member.username}>
                    {member.displayName} ({member.inProgressCount} đang chạy · {formatLeaderDuration(member.remainingSeconds)})
                  </option>
                ))}
              </select>
            ) : loadingTransitions ? (
              <p className="text-[11.5px] text-[#71717A]">Đang tải bước chuyển trạng thái...</p>
            ) : (
              <select
                value={quickTransitionId}
                onChange={(e) => setQuickTransitionId(e.target.value)}
                className="h-8 w-full rounded-md border border-[#E2E2E2] bg-white px-2 text-[12px] text-[#111111] outline-none focus:border-[#1D8BF1] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              >
                <option value="">Chọn trạng thái mới...</option>
                {quickTransitions.map((tr) => (
                  <option key={tr.id} value={tr.id}>
                    → {tr.name} {tr.toName && tr.toName !== tr.name ? `(${tr.toName})` : ''}
                  </option>
                ))}
              </select>
            )}

            <input
              type="text"
              value={quickNote}
              onChange={(e) => setQuickNote(e.target.value)}
              placeholder="Ghi chú ngắn đăng comment Jira (tùy chọn)"
              className="h-8 w-full rounded-md border border-[#E2E2E2] bg-white px-2 text-[12px] text-[#111111] outline-none focus:border-[#1D8BF1] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            />

            <div className="flex justify-end gap-1.5">
              <button
                type="button"
                disabled={quickSubmitting}
                onClick={() => setQuickPopover(null)}
                className="btn btn-white !h-7 !px-2.5 !text-[11.5px]"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={
                  quickSubmitting ||
                  (activeQuick.mode === 'reassign' ? !quickAssignee.trim() : !quickTransitionId.trim())
                }
                onClick={() => void submitQuickAction()}
                className="btn btn-black !h-7 !px-2.5 !text-[11.5px]"
              >
                {quickSubmitting ? 'Đang lưu...' : 'Xác nhận'}
              </button>
            </div>
          </div>
        ) : null}
      </article>
    )
  }

  if (loading && !board) {
    return (
      <div className="h-full overflow-y-auto bg-white p-6 dark:bg-zinc-950">
        <div className="mx-auto max-w-[1440px] space-y-4">
          <div className="h-24 animate-pulse rounded-[14px] bg-[#F5F5F5] dark:bg-zinc-900" />
          <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
            <div className="h-96 animate-pulse rounded-[14px] bg-[#F5F5F5] dark:bg-zinc-900" />
            <div className="h-96 animate-pulse rounded-[14px] bg-[#F5F5F5] dark:bg-zinc-900" />
          </div>
        </div>
      </div>
    )
  }

  if (error && !board) {
    return (
      <div className="flex h-full items-center justify-center bg-white p-6 dark:bg-zinc-950">
        <div className="max-w-md rounded-[14px] bg-[#F5F5F5] p-6 text-center space-y-3 dark:bg-zinc-900">
          <p className="text-[14px] font-semibold text-[#111111] dark:text-zinc-100">Không tải được Team Hub</p>
          <p className="text-[12.5px] text-[#71717A] dark:text-zinc-400">{error}</p>
          <div className="flex justify-center gap-2">
            <button type="button" onClick={() => void loadBoard(true)} className="btn btn-black">
              Thử lại
            </button>
            <button type="button" onClick={onOpenSettings} className="btn btn-white">
              Mở Cấu hình
            </button>
          </div>
        </div>
      </div>
    )
  }

  if (!board) return null

  const { sprintHealth } = board
  const totalSprintTasks = Math.max(1, sprintHealth.totalTasks)
  const donePct = (sprintHealth.counts.done / totalSprintTasks) * 100
  const waitingPct = (sprintHealth.counts.waitingQa / totalSprintTasks) * 100
  const inProgressPct = (sprintHealth.counts.inProgress / totalSprintTasks) * 100
  const todoPct = (sprintHealth.counts.todo / totalSprintTasks) * 100

  return (
    <div className="flex h-full flex-col overflow-hidden bg-white dark:bg-zinc-950">
      <div className="flex-1 overflow-y-auto px-5 py-5">
        <div className="mx-auto max-w-[1440px] space-y-4">
          {/* VÙNG 1: TOP STRIP */}
          <section className="rounded-[14px] bg-[#F5F5F5] p-4 space-y-3 dark:bg-zinc-900">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-[17px] font-semibold tracking-[-0.02em] text-[#111111] dark:text-zinc-100">
                    Team Hub · {board.projectKey || 'Chưa chọn Project'}
                  </h1>
                  {sprintHealth.sprint ? (
                    <StatusBadge tone="info" surface="card">
                      {sprintHealth.sprint.name}
                    </StatusBadge>
                  ) : (
                    <StatusBadge tone="neutral" surface="card">
                      Không thấy Active Sprint
                    </StatusBadge>
                  )}
                  {sprintHealth.scopeCreepCount > 0 ? (
                    <StatusBadge tone="warning" surface="card">
                      +{sprintHealth.scopeCreepCount} Scope Creep
                    </StatusBadge>
                  ) : null}
                  {sprintHealth.overdueCount > 0 ? (
                    <StatusBadge tone="danger" surface="card">
                      {sprintHealth.overdueCount} Quá hạn
                    </StatusBadge>
                  ) : null}
                  {sprintHealth.staleCount > 0 ? (
                    <StatusBadge tone="warning" surface="card">
                      {sprintHealth.staleCount} Đang treo
                    </StatusBadge>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] tabular-nums text-[#52525B] dark:text-zinc-400">
                  <span>Tổng {sprintHealth.totalTasks} task</span>
                  <span>Done: {sprintHealth.counts.done}</span>
                  <span>Chờ kiểm: {sprintHealth.counts.waitingQa}</span>
                  <span>In Progress: {sprintHealth.counts.inProgress}</span>
                  <span>To Do: {sprintHealth.counts.todo}</span>
                  <span>Remaining tổng: {formatLeaderDuration(sprintHealth.totalRemainingSeconds)}</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11.5px] tabular-nums text-[#71717A] dark:text-zinc-400">
                  {board.cache.cached ? 'Cache RAM' : 'Vừa tải'} ·{' '}
                  {new Date(board.cache.fetchedAt).toLocaleTimeString('vi-VN')}
                </span>
                <button
                  type="button"
                  disabled={refreshing}
                  onClick={() => void loadBoard(true)}
                  className="btn btn-white !h-8"
                >
                  <RefreshCw size={14} strokeWidth={1.5} className={refreshing ? 'animate-spin' : ''} />
                  {refreshing ? 'Đang tải...' : 'Làm mới'}
                </button>
                <button type="button" onClick={onOpenSettings} className="btn btn-white !h-8" title="Cấu hình Leader Mode">
                  <Settings size={14} strokeWidth={1.5} />
                  Cấu hình
                </button>
              </div>
            </div>

            {/* Thanh tiến độ phân đoạn Sprint */}
            <div
              className="flex h-2 w-full overflow-hidden rounded-full bg-[#E4E4E7] dark:bg-zinc-800"
              aria-label="Phân bổ tiến độ Sprint"
            >
              {donePct > 0 ? <div style={{ width: `${donePct}%`, backgroundColor: '#22C55E' }} title={`Done: ${sprintHealth.counts.done}`} /> : null}
              {waitingPct > 0 ? <div style={{ width: `${waitingPct}%`, backgroundColor: '#7C3AED' }} title={`Chờ kiểm: ${sprintHealth.counts.waitingQa}`} /> : null}
              {inProgressPct > 0 ? <div style={{ width: `${inProgressPct}%`, backgroundColor: '#1D8BF1' }} title={`In Progress: ${sprintHealth.counts.inProgress}`} /> : null}
              {todoPct > 0 ? <div style={{ width: `${todoPct}%`, backgroundColor: '#A1A1AA' }} title={`To Do: ${sprintHealth.counts.todo}`} /> : null}
            </div>

            {/* Thanh chuyển góc nhìn & bộ lọc */}
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
              <div className="seg">
                <button type="button" aria-pressed={viewMode === 'members'} onClick={() => setViewMode('members')}>
                  Theo Thành viên
                </button>
                <button type="button" aria-pressed={viewMode === 'status'} onClick={() => setViewMode('status')}>
                  Theo Trạng thái
                </button>
              </div>

              <div className="seg">
                <button type="button" aria-pressed={quickFilter === 'all'} onClick={() => setQuickFilter('all')}>
                  Tất cả
                </button>
                <button type="button" aria-pressed={quickFilter === 'alerts'} onClick={() => setQuickFilter('alerts')}>
                  Treo / Quá hạn
                </button>
                <button
                  type="button"
                  aria-pressed={quickFilter === 'scope_creep'}
                  onClick={() => setQuickFilter('scope_creep')}
                >
                  Scope Creep
                </button>
              </div>

              <div className="relative min-w-[180px] flex-1 max-w-[260px]">
                <Search
                  size={14}
                  strokeWidth={1.5}
                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[#71717A]"
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Tìm mã task / tiêu đề..."
                  className="h-8 w-full rounded-full border border-[#E2E2E2] bg-white pl-8 pr-3 text-[12.5px] text-[#111111] outline-none focus:border-[#1D8BF1] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
              </div>

              <select
                aria-label="Lọc theo Thành viên"
                value={memberFilter}
                onChange={(e) => setMemberFilter(e.target.value)}
                className="h-8 rounded-full border border-[#E2E2E2] bg-white px-3 text-[12.5px] text-[#111111] outline-none focus:border-[#1D8BF1] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              >
                <option value="">Tất cả thành viên</option>
                {board.members.map((m) => (
                  <option key={m.username} value={m.username}>
                    {m.displayName} ({m.totalOpenCount})
                  </option>
                ))}
              </select>

              <select
                aria-label="Lọc theo người tạo / BA"
                value={reporterFilter}
                onChange={(e) => setReporterFilter(e.target.value)}
                className="h-8 rounded-full border border-[#E2E2E2] bg-white px-3 text-[12.5px] text-[#111111] outline-none focus:border-[#1D8BF1] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              >
                <option value="">Mọi người tạo (BA)</option>
                {reporterOptions.map((r) => (
                  <option key={r.username} value={r.username}>
                    BA: {r.displayName}
                  </option>
                ))}
              </select>
            </div>

            {board.warnings.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[12px] text-[#92400E] dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                <AlertTriangle size={14} strokeWidth={1.6} className="shrink-0" />
                <span>{board.warnings.join(' · ')}</span>
              </div>
            ) : null}
          </section>

          {/* VÙNG 2 + VÙNG 3: TRIAGE QUEUE + TEAM EXECUTION BOARD */}
          <div
            className={`grid gap-4 ${
              triageCollapsed ? 'lg:grid-cols-[52px_minmax(0,1fr)]' : 'lg:grid-cols-[320px_minmax(0,1fr)]'
            }`}
          >
            {/* VÙNG 2: BA TRIAGE QUEUE */}
            {triageCollapsed ? (
              <aside className="flex flex-col items-center gap-3 rounded-[14px] bg-[#F5F5F5] py-3 dark:bg-zinc-900">
                <button
                  type="button"
                  onClick={toggleTriageCollapsed}
                  title="Mở BA Triage Queue"
                  aria-label="Mở BA Triage Queue"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-white text-[#111111] hover:bg-[#EAEAEA] dark:bg-zinc-950 dark:text-zinc-100 dark:hover:bg-zinc-800"
                >
                  <PanelLeftOpen size={16} strokeWidth={1.5} />
                </button>
                <span className="rounded-full bg-[#18181B] px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-white dark:bg-zinc-100 dark:text-zinc-900">
                  {filteredTriage.length}
                </span>
              </aside>
            ) : (
              <aside className="flex flex-col rounded-[14px] bg-[#F5F5F5] p-3.5 dark:bg-zinc-900">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Inbox size={16} strokeWidth={1.5} className="text-[#52525B] dark:text-zinc-400" />
                    <h2 className="text-[13.5px] font-semibold text-[#111111] dark:text-zinc-100">
                      BA Triage Queue
                    </h2>
                    <span className="rounded-full bg-[#18181B] px-2 py-0.5 text-[11px] font-semibold tabular-nums text-white dark:bg-zinc-100 dark:text-zinc-900">
                      {filteredTriage.length}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={toggleTriageCollapsed}
                    title="Thu gọn cột Triage"
                    aria-label="Thu gọn cột Triage"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#52525B] hover:bg-[#EAEAEA] hover:text-[#111111] dark:text-zinc-400 dark:hover:bg-zinc-800"
                  >
                    <PanelLeftClose size={15} strokeWidth={1.5} />
                  </button>
                </div>

                {filteredTriage.length === 0 ? (
                  <div className="flex flex-col items-center justify-center rounded-[12px] border border-dashed border-[#D4D4D8] bg-white/80 px-4 py-8 text-center dark:border-zinc-700 dark:bg-zinc-950/60">
                    <CheckCircle2 size={24} strokeWidth={1.5} className="text-[#22C55E]" />
                    <p className="mt-2 text-[13px] font-semibold text-[#111111] dark:text-zinc-100">
                      Inbox Zero
                    </p>
                    <p className="mt-1 text-[12px] text-[#71717A] dark:text-zinc-400">
                      Không còn task BA chờ điều phối khớp bộ lọc hiện tại.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {filteredTriage.map((item) => (
                      <div
                        key={item.key}
                        onClick={() => setSelectedTriage(item)}
                        className="cursor-pointer rounded-[12px] border border-[#EBEBEB] bg-white p-3 space-y-2 transition-colors hover:border-[#1D8BF1] dark:border-zinc-800 dark:bg-zinc-950 dark:hover:border-[#1D8BF1]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <span className="key">{item.key}</span>
                            <span className="rounded bg-[#F4F4F5] px-1.5 py-0.5 text-[10.5px] font-medium text-[#52525B] dark:bg-zinc-800 dark:text-zinc-300">
                              {item.issueType}
                            </span>
                          </div>
                          <span className="text-[11px] tabular-nums text-[#71717A] dark:text-zinc-400">
                            {formatWaitingAge(item.waitingHours)}
                          </span>
                        </div>

                        <p className="line-clamp-2 text-[13px] font-medium leading-[1.35] text-[#111111] dark:text-zinc-100">
                          {item.summary}
                        </p>

                        <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11.5px] text-[#71717A] dark:text-zinc-400">
                          <span className="truncate">
                            BA: {item.reporterDisplayName || item.reporterUsername || '—'}
                          </span>
                          {canDispatchLeaderTask(board.capabilities) ? (
                            <span className="font-medium text-[#1D8BF1]">Giao việc →</span>
                          ) : (
                            <span className="text-[#71717A]" title="Jira PAT không có quyền ASSIGN_ISSUES">
                              Chỉ xem (thiếu quyền)
                            </span>
                          )}
                        </div>

                        {item.missingEstimate || item.missingDueDate ? (
                          <div className="flex flex-wrap gap-1">
                            {item.missingEstimate ? (
                              <StatusBadge tone="warning" surface="white">
                                Thiếu Estimate
                              </StatusBadge>
                            ) : null}
                            {item.missingDueDate ? (
                              <StatusBadge tone="neutral" surface="white">
                                Chưa Due Date
                              </StatusBadge>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                )}
              </aside>
            )}

            {/* VÙNG 3: TEAM EXECUTION BOARD */}
            <main className="min-w-0">
              {viewMode === 'members' ? (
                filteredMembers.length === 0 ? (
                  <div className="rounded-[14px] bg-[#F5F5F5] p-8 text-center dark:bg-zinc-900">
                    <p className="text-[13.5px] font-medium text-[#111111] dark:text-zinc-100">
                      Không có lane thành viên nào khớp bộ lọc.
                    </p>
                    <p className="mt-1 text-[12px] text-[#71717A] dark:text-zinc-400">
                      Kiểm tra bộ lọc hiện tại hoặc thêm thành viên trong Cấu hình → Leader Mode.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {filteredMembers.map((member) => {
                      const meta = capacityLevelMeta(member.loadLevel)
                      const barPct = Math.min(100, Math.round(member.loadRatio * 100))
                      return (
                        <section
                          key={member.username}
                          className="rounded-[14px] bg-[#F5F5F5] p-3.5 space-y-3 dark:bg-zinc-900"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex flex-wrap items-center gap-2">
                              <h3 className="text-[14px] font-semibold text-[#111111] dark:text-zinc-100">
                                {member.displayName}
                              </h3>
                              {member.role ? (
                                <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-medium text-[#52525B] dark:bg-zinc-800 dark:text-zinc-300">
                                  {member.role}
                                </span>
                              ) : null}
                              {!member.isConfigured ? (
                                <span className="text-[11px] text-[#71717A]">(Ngoài cấu hình)</span>
                              ) : null}
                            </div>

                            <div className="flex flex-wrap items-center gap-3 text-[12px] tabular-nums text-[#52525B] dark:text-zinc-400">
                              <span>
                                Đang làm: <strong className="text-[#111111] dark:text-zinc-100">{member.inProgressCount}</strong>
                              </span>
                              <span>Chờ kiểm: {member.waitingQaCount}</span>
                              <span>
                                Remaining:{' '}
                                <strong className="text-[#111111] dark:text-zinc-100">
                                  {formatLeaderDuration(member.remainingSeconds)}
                                </strong>
                              </span>
                              {member.overdueCount > 0 ? (
                                <span className="font-medium text-[#B91C1C] dark:text-red-400">
                                  Quá hạn: {member.overdueCount}
                                </span>
                              ) : null}
                              <StatusBadge tone={meta.tone} surface="card">
                                {meta.label}
                              </StatusBadge>
                            </div>
                          </div>

                          <div className="h-1 w-full overflow-hidden rounded-full bg-[#E4E4E7] dark:bg-zinc-800">
                            <div
                              className="h-full rounded-full transition-all"
                              style={{ width: `${Math.max(2, barPct)}%`, backgroundColor: meta.barColor }}
                            />
                          </div>

                          {member.tasks.length === 0 ? (
                            <p className="rounded-[10px] border border-dashed border-[#D4D4D8] bg-white/60 px-3 py-2.5 text-[12px] text-[#71717A] dark:border-zinc-800 dark:bg-zinc-950/40">
                              Hiện không có task mở trong lane này.
                            </p>
                          ) : (
                            <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
                              {member.tasks.map((card) =>
                                renderTaskCard(card, { showAssigneeChip: false, surface: 'white' }),
                              )}
                            </div>
                          )}
                        </section>
                      )
                    })}
                  </div>
                )
              ) : (
                <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                  {LEADER_STATUS_COLUMNS.map((col) => {
                    const colCards = cardsByStatusBucket[col.bucket]
                    return (
                      <section
                        key={col.bucket}
                        className="flex flex-col rounded-[14px] bg-[#F5F5F5] p-3 space-y-2.5 dark:bg-zinc-900"
                      >
                        <div className="flex items-center justify-between gap-2 px-0.5">
                          <StatusBadge tone={col.tone} surface="card">
                            {col.label}
                          </StatusBadge>
                          <span className="text-[12px] font-semibold tabular-nums text-[#52525B] dark:text-zinc-400">
                            {colCards.length}
                          </span>
                        </div>
                        {colCards.length === 0 ? (
                          <p className="rounded-[10px] border border-dashed border-[#D4D4D8] bg-white/60 px-3 py-4 text-center text-[12px] text-[#71717A] dark:border-zinc-800 dark:bg-zinc-950/40">
                            Trống
                          </p>
                        ) : (
                          <div className="space-y-2">
                            {colCards.map((card) =>
                              renderTaskCard(card, { showAssigneeChip: true, surface: 'white' }),
                            )}
                          </div>
                        )}
                      </section>
                    )
                  })}
                </div>
              )}
            </main>
          </div>
        </div>
      </div>

      {/* Dispatch Drawer cho BA Triage */}
      <LeaderDispatchDrawer
        item={selectedTriage}
        members={board.members}
        capabilities={board.capabilities}
        onClose={() => setSelectedTriage(null)}
        onOpenWorkspace={(key) => {
          setSelectedTriage(null)
          onOpenTask(key)
        }}
        onNotify={onNotify}
        onDispatched={(issueKey) => {
          setSelectedTriage(null)
          setBoard((current) => {
            if (!current) return current
            const optimistic = applyOptimisticDispatch(current, issueKey)
            onBoardLoaded?.({
              capabilities: optimistic.capabilities,
              triageCount: optimistic.triageQueue.length,
            })
            return optimistic
          })
          void loadBoard(true)
        }}
      />
    </div>
  )
}
