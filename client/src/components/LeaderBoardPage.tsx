import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DevNotesIcon } from './DevNotesIcon'
import {
  AlertTriangle,
  ArrowRightLeft,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  Eye,
  FolderKanban,
  Inbox,
  Layers,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  UserPlus,
  Users,
  X,
} from 'lucide-react'
import {
  errorText,
  executeLeaderQuickAction,
  getLeaderBoard,
  getLeaderStandupDigest,
  getLeaderTaskTransitions,
} from '../api/client'
import type {
  JiraTransition,
  LeaderBoardResponse,
  LeaderCapabilities,
  LeaderStandupDigestMode,
  LeaderTaskCard,
  LeaderTodayLogworkProgress,
  LeaderTriageItem,
} from '../types'
import {
  LEADER_STATUS_COLUMNS,
  applyOptimisticDispatch,
  canDispatchLeaderTask,
  canReassignLeaderTask,
  canTransitionLeaderTask,
  capacityLevelMeta,
  filterHandedOffQaIssues,
  filterLeaderMembers,
  filterStatusBoardTasks,
  filterTriageItems,
  formatLeaderDuration,
  formatSprintDateShort,
  formatWaitingAge,
  statusBucketTone,
  summarizeLeaderActionResult,
  type LeaderQuickFilter,
  type LeaderViewMode,
} from '../utils/leader-board'
import { LeaderDispatchDrawer } from './LeaderDispatchDrawer'
import { LeaderStandupDigestModal } from './LeaderStandupDigestModal'
import { useNotesContext } from '../contexts/NotesContext'
import { SelectDropdown } from './SelectDropdown'
import { SlidingTabs } from './SlidingTabs'
import { StatusBadge } from './StatusBadge'
import { TeamLogworkComplianceView } from './TeamLogworkComplianceView'

type Props = {
  reloadKey: number
  onOpenTask: (key: string) => void
  onOpenSettings: () => void
  onNotify: (message: string, tone: 'ok' | 'err') => void
  onBoardLoaded?: (payload: { capabilities: LeaderCapabilities; triageCount: number; actionCount: number }) => void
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
  const { activeNotes, addNote, editNote, removeNote } = useNotesContext()
  const [openMemberNoteUser, setOpenMemberNoteUser] = useState<string | null>(null)
  const [memberNoteDraft, setMemberNoteDraft] = useState('')
  const [savingMemberNote, setSavingMemberNote] = useState(false)
  const [board, setBoard] = useState<LeaderBoardResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [viewMode, setViewMode] = useState<LeaderViewMode>('members')
  const [quickFilter, setQuickFilter] = useState<LeaderQuickFilter>('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [memberFilter, setMemberFilter] = useState('')
  const [onlyOpenSprint, setOnlyOpenSprint] = useState(true)
  const sprintToggleInitializedRef = useRef(false)
  const [qaSectionOverride, setQaSectionOverride] = useState<boolean | null>(null)

  const [digestMode, setDigestMode] = useState<LeaderStandupDigestMode>('standup')
  const [copyingDigest, setCopyingDigest] = useState(false)
  const [copiedDigest, setCopiedDigest] = useState(false)
  const [digestModalOpen, setDigestModalOpen] = useState(false)

  const [triageCollapsed, setTriageCollapsed] = useState<boolean>(readTriageCollapsed)
  const [selectedTriage, setSelectedTriage] = useState<LeaderTriageItem | null>(null)
  const [collapsedMembers, setCollapsedMembers] = useState<Record<string, boolean>>({})
  const [showDoneByMember, setShowDoneByMember] = useState<Record<string, boolean>>({})

  const [quickPopover, setQuickPopover] = useState<ActiveQuickPopover | null>(null)
  const [quickAssignee, setQuickAssignee] = useState('')
  const [quickTransitionId, setQuickTransitionId] = useState('')
  const [quickNote, setQuickNote] = useState('')
  const [quickTransitions, setQuickTransitions] = useState<JiraTransition[]>([])
  const [loadingTransitions, setLoadingTransitions] = useState(false)
  const [quickSubmitting, setQuickSubmitting] = useState(false)
  const [liveTodayLogwork, setLiveTodayLogwork] = useState<LeaderTodayLogworkProgress | null>(null)

  const onBoardLoadedRef = useRef(onBoardLoaded)
  onBoardLoadedRef.current = onBoardLoaded

  const loadBoard = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) setRefreshing(true)
    setError(null)
    try {
      const res = await getLeaderBoard({ refresh: forceRefresh })
      setBoard(res)
      if (!sprintToggleInitializedRef.current) {
        const hasOpenSprintTasks =
          res.sprintHealth.sprint != null ||
          res.tasks.some((t) => t.inOpenSprint || t.inActiveSprint) ||
          res.handedOffToQaIssues.length > 0
        setOnlyOpenSprint(hasOpenSprintTasks)
        sprintToggleInitializedRef.current = true
      }
      onBoardLoadedRef.current?.({
        capabilities: res.capabilities,
        triageCount: res.triageQueue.length,
        actionCount: res.needsLeaderActionCount,
      })
    } catch (err) {
      setError(errorText(err))
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [])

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

  function toggleMemberCollapsed(username: string) {
    setCollapsedMembers((prev) => ({ ...prev, [username]: !prev[username] }))
  }

  function toggleMemberDone(username: string) {
    setShowDoneByMember((prev) => ({ ...prev, [username]: !prev[username] }))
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

  async function handleQuickCopyDigest() {
    if (!board || copyingDigest) return
    setCopyingDigest(true)
    try {
      const digest = await getLeaderStandupDigest({
        projectKey: board.projectKey,
        mode: digestMode,
      })
      await navigator.clipboard.writeText(digest.markdown)
      setCopiedDigest(true)
      onNotify(
        digestMode === 'eod'
          ? 'Đã copy báo cáo EOD cuối ngày vào clipboard'
          : 'Đã copy báo cáo Standup sáng vào clipboard',
        'ok',
      )
      window.setTimeout(() => setCopiedDigest(false), 1800)
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setCopyingDigest(false)
    }
  }

  const filteredTriage = useMemo(() => {
    if (!board) return []
    return filterTriageItems(board.triageQueue, searchQuery, '')
  }, [board, searchQuery])

  const filteredMembers = useMemo(() => {
    if (!board) return []
    return filterLeaderMembers(board.members, quickFilter, searchQuery, memberFilter, '', onlyOpenSprint)
  }, [board, memberFilter, onlyOpenSprint, quickFilter, searchQuery])

  const filteredHandedOffQa = useMemo(() => {
    if (!board) return []
    return filterHandedOffQaIssues(
      board.handedOffToQaIssues ?? [],
      quickFilter,
      searchQuery,
      memberFilter,
      onlyOpenSprint,
    )
  }, [board, memberFilter, onlyOpenSprint, quickFilter, searchQuery])

  const filteredStatusCards = useMemo(() => {
    if (!board) return []
    return filterStatusBoardTasks(
      board.tasks,
      board.handedOffToQaIssues ?? [],
      quickFilter,
      searchQuery,
      memberFilter,
      onlyOpenSprint,
    )
  }, [board, memberFilter, onlyOpenSprint, quickFilter, searchQuery])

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

  function renderTaskCard(card: LeaderTaskCard, options: { showAssigneeChip: boolean }) {
    const canReassign = canReassignLeaderTask(board?.capabilities)
    const canTransition = canTransitionLeaderTask(board?.capabilities)
    const activeQuick = quickPopover?.issueKey === card.key ? quickPopover : null
    const actionTooltip = card.leaderActionReasons.length > 0 ? card.leaderActionReasons.join(' · ') : undefined

    return (
      <article
        key={card.key}
        className="rounded-[12px] border border-[#EBEBEB] bg-white p-3 space-y-2 transition-colors hover:border-[#D4D4D8] dark:border-zinc-800 dark:bg-zinc-950 dark:hover:border-zinc-700"
      >
        {/* Dòng 1: Mã task + Trạng thái + Giờ */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => onOpenTask(card.key)}
              className="key hover:text-[#1D8BF1] hover:underline"
              title="Mở trong Task Workspace"
            >
              {card.key}
            </button>
            <StatusBadge tone={statusBucketTone(card.statusBucket)} surface="white">
              {card.statusName}
            </StatusBadge>
          </div>
          <span
            className="text-[11.5px] tabular-nums text-[#71717A] dark:text-zinc-400"
            title={`Đã log ${formatLeaderDuration(card.timeSpentSeconds)} · Còn lại ${formatLeaderDuration(card.remainingEstimateSeconds)}`}
          >
            {formatLeaderDuration(card.timeSpentSeconds)} / {formatLeaderDuration(card.remainingEstimateSeconds)}
          </span>
        </div>

        {/* Dòng 2: Tiêu đề gọn tối đa 2 dòng */}
        <p
          onClick={() => onOpenTask(card.key)}
          className="line-clamp-2 cursor-pointer text-[13px] font-medium leading-[1.35] text-[#111111] hover:text-[#1D8BF1] dark:text-zinc-100"
          title={card.summary}
        >
          {card.summary}
        </p>

        {/* Dòng 3: Tối đa 1-2 cảnh báo trọng tâm + Thao tác nhanh */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
          <div className="flex flex-wrap items-center gap-1" title={actionTooltip}>
            {options.showAssigneeChip ? (
              <span className="max-w-[120px] truncate text-[11.5px] text-[#71717A] dark:text-zinc-400">
                {card.assigneeDisplayName || 'Chưa giao'}
              </span>
            ) : null}
            {card.isScopeCreep ? (
              <StatusBadge tier="neutral" tone="warning" dot={false} title="Phát sinh sau khi bắt đầu Sprint">
                Phát sinh
              </StatusBadge>
            ) : null}
            {card.isOverdue ? (
              <StatusBadge tone="danger" surface="white" title={actionTooltip}>
                Quá hạn {card.overdueDays}d
              </StatusBadge>
            ) : card.isDueSoon ? (
              <StatusBadge tone="warning" surface="white">
                Sắp hạn
              </StatusBadge>
            ) : null}
            {card.isStaleReview ? (
              <StatusBadge tone="review" surface="white" title={card.staleReason ?? actionTooltip}>
                Kẹt QA {card.staleDays}d
              </StatusBadge>
            ) : card.isStaleInProgress ? (
              <StatusBadge tone="warning" surface="white" title={card.staleReason ?? undefined}>
                Treo Dev {card.staleDays}d
              </StatusBadge>
            ) : null}
            {!card.isOverdue && !card.isStaleReview && card.isMissingInput ? (
              <StatusBadge
                tone="neutral"
                surface="white"
                title={[card.missingEstimate ? 'Thiếu Estimate' : '', card.missingDueDate ? 'Chưa có Due Date' : '']
                  .filter(Boolean)
                  .join(' · ')}
              >
                Thiếu đầu vào
              </StatusBadge>
            ) : null}
          </div>

          <div className="ml-auto flex items-center gap-1">
            {canReassign ? (
              <button
                type="button"
                title="Đổi người xử lý"
                onClick={() => void openQuickAction(card, 'reassign')}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-[#E4E4E7] bg-white px-2 text-[11px] font-medium text-[#3F3F46] transition-colors hover:bg-[#F5F5F5] hover:text-[#111111] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <UserPlus size={12} strokeWidth={1.5} />
                Đổi
              </button>
            ) : null}
            {canTransition ? (
              <button
                type="button"
                title="Chuyển trạng thái Jira"
                onClick={() => void openQuickAction(card, 'transition')}
                className="inline-flex h-6 items-center gap-1 rounded-md border border-[#E4E4E7] bg-white px-2 text-[11px] font-medium text-[#3F3F46] transition-colors hover:bg-[#F5F5F5] hover:text-[#111111] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <ArrowRightLeft size={12} strokeWidth={1.5} />
                Trạng thái
              </button>
            ) : null}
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

        {/* Inline Quick Action Form */}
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
              <SelectDropdown
                value={quickAssignee}
                onChange={setQuickAssignee}
                variant="field"
                ariaLabel="Chọn thành viên nhận việc"
                placeholder="Chọn thành viên..."
                className="!h-8 !text-[12px]"
                options={[
                  { value: '', label: 'Chọn thành viên...' },
                  ...(board?.members ?? []).map((member) => ({
                    value: member.username,
                    label: member.displayName,
                    meta: `${member.inProgressCount} làm · ${formatLeaderDuration(member.remainingSeconds)}`,
                  })),
                ]}
              />
            ) : loadingTransitions ? (
              <p className="text-[11.5px] text-[#71717A]">Đang tải bước chuyển trạng thái...</p>
            ) : (
              <SelectDropdown
                value={quickTransitionId}
                onChange={setQuickTransitionId}
                variant="field"
                ariaLabel="Chọn trạng thái mới"
                placeholder="Chọn trạng thái mới..."
                className="!h-8 !text-[12px]"
                options={[
                  { value: '', label: 'Chọn trạng thái mới...' },
                  ...quickTransitions.map((tr) => ({
                    value: tr.id,
                    label: `→ ${tr.name}`,
                    meta: tr.toName && tr.toName !== tr.name ? tr.toName : undefined,
                  })),
                ]}
              />
            )}

            <input
              type="text"
              value={quickNote}
              onChange={(e) => setQuickNote(e.target.value)}
              placeholder="Ghi chú ngắn (tùy chọn)"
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
      <div className="scroll-stable h-full overflow-y-auto bg-white p-6 dark:bg-zinc-950">
        <div className="mx-auto max-w-[1360px] space-y-4">
          <div className="h-24 animate-pulse rounded-[14px] bg-[#F5F5F5] dark:bg-zinc-900" />
          <div className="h-80 animate-pulse rounded-[14px] bg-[#F5F5F5] dark:bg-zinc-900" />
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

  const hasConfiguredMembers = board.members.some((m) => m.isConfigured)
  const showTriageColumn = board.triageQueue.length > 0
  const todayLogworkProgress = liveTodayLogwork ?? board.rhythmHighlights.todayLogworkProgress

  const filterChips = [
    {
      id: 'all' as const,
      label: 'Tất cả',
      count: null as number | null,
      activeCls: 'border-[#18181B] bg-[#18181B] text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900',
      idleCls: 'border-[#E4E4E7] bg-white text-[#52525B] hover:bg-[#EAEAEA] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300',
      alwaysShow: true,
    },
    {
      id: 'action' as const,
      label: 'Cần xử lý',
      count: board.needsLeaderActionCount,
      activeCls: 'border-[#EF4444] bg-[#FEF2F2] text-[#B91C1C] dark:border-red-500 dark:bg-red-950/60 dark:text-red-300',
      idleCls:
        board.needsLeaderActionCount > 0
          ? 'border-[#FECACA] bg-[#FEF2F2]/70 text-[#B91C1C] hover:bg-[#FEF2F2] dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300'
          : 'border-[#E4E4E7] bg-white text-[#52525B] hover:bg-[#EAEAEA] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300',
      alwaysShow: board.needsLeaderActionCount > 0 || quickFilter === 'action',
    },
    {
      id: 'overdue' as const,
      label: 'Quá hạn',
      count: board.bottlenecks.overdueCount,
      activeCls: 'border-[#EF4444] bg-[#FEF2F2] text-[#B91C1C] dark:border-red-500 dark:bg-red-950/60 dark:text-red-300',
      idleCls: 'border-[#E4E4E7] bg-white text-[#52525B] hover:bg-[#EAEAEA] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300',
      alwaysShow: board.bottlenecks.overdueCount > 0 || quickFilter === 'overdue',
    },
    {
      id: 'stale_qa' as const,
      label: 'Kẹt QA',
      count: board.bottlenecks.staleReviewCount,
      activeCls: 'border-[#7C3AED] bg-[#F5F3FF] text-[#6D28D9] dark:border-violet-500 dark:bg-violet-950/60 dark:text-violet-200',
      idleCls: 'border-[#E4E4E7] bg-white text-[#52525B] hover:bg-[#EAEAEA] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300',
      alwaysShow: board.bottlenecks.staleReviewCount > 0 || quickFilter === 'stale_qa',
    },
    {
      id: 'stale_dev' as const,
      label: 'Treo Dev',
      count: board.bottlenecks.staleInProgressCount,
      activeCls: 'border-[#D97706] bg-[#FFFBEB] text-[#92400E] dark:border-amber-500 dark:bg-amber-950/60 dark:text-amber-200',
      idleCls: 'border-[#E4E4E7] bg-white text-[#52525B] hover:bg-[#EAEAEA] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300',
      alwaysShow: board.bottlenecks.staleInProgressCount > 0 || quickFilter === 'stale_dev',
    },
    {
      id: 'due_soon' as const,
      label: 'Sắp hạn',
      count: board.bottlenecks.dueSoonCount,
      activeCls: 'border-[#D97706] bg-[#FFFBEB] text-[#92400E] dark:border-amber-500 dark:bg-amber-950/60 dark:text-amber-200',
      idleCls: 'border-[#E4E4E7] bg-white text-[#52525B] hover:bg-[#EAEAEA] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300',
      alwaysShow: board.bottlenecks.dueSoonCount > 0 || quickFilter === 'due_soon',
    },
    {
      id: 'missing_input' as const,
      label: 'Thiếu đầu vào',
      count: board.bottlenecks.missingInputCount,
      activeCls: 'border-[#18181B] bg-[#18181B] text-white dark:border-zinc-200 dark:bg-zinc-100 dark:text-zinc-900',
      idleCls: 'border-[#E4E4E7] bg-white text-[#52525B] hover:bg-[#EAEAEA] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300',
      alwaysShow: board.bottlenecks.missingInputCount > 0 || quickFilter === 'missing_input',
    },
  ].filter((chip) => chip.alwaysShow)

  return (
    <div className="flex h-full flex-col overflow-hidden bg-white dark:bg-zinc-950">
      <div className="scroll-stable flex-1 overflow-y-auto px-6 py-6">
        <div className="mx-auto max-w-[1360px]">
          {/* HEADER KIỂU GROK BUILD: Tiêu đề + 1 dòng phụ → Underline Tabs trải ngang */}
          <header>
            <div className="flex flex-wrap items-start justify-between gap-3 sm:flex-nowrap">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-[22px] font-medium tracking-[-0.02em] text-[#09090B] dark:text-zinc-50">
                    Team Hub · {board.projectKey || 'Chưa chọn Project'}
                  </h1>
                  {sprintHealth.sprint ? (
                    <StatusBadge tone="info" surface="white">
                      {sprintHealth.sprint.name}
                    </StatusBadge>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12.5px] tabular-nums text-[#71717A] dark:text-zinc-400">
                  <span>{board.members.length} thành viên</span>
                  <span>
                    Done {sprintHealth.counts.done}/{sprintHealth.totalTasks}
                  </span>
                  <span>Đang làm {sprintHealth.counts.inProgress}</span>
                  <span>Chờ kiểm {sprintHealth.counts.waitingQa}</span>
                  <span>Thông luồng {board.rhythmHighlights.flowHealthPercent}%</span>
                  {todayLogworkProgress.available ? (
                    <button
                      type="button"
                      onClick={() => setViewMode('logwork')}
                      className="text-left transition-colors hover:text-[#1D8BF1]"
                    >
                      Logwork hôm nay {todayLogworkProgress.completeMembers}/{todayLogworkProgress.totalMembers}
                    </button>
                  ) : null}
                </div>
              </div>

              <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                <div className="flex items-center gap-1.5">
                  <SlidingTabs
                    variant="pill"
                    value={digestMode}
                    onChange={setDigestMode}
                    ariaLabel="Chế độ báo cáo Standup hoặc EOD"
                    className="shrink-0"
                    options={[
                      { id: 'standup', label: 'Standup' },
                      { id: 'eod', label: 'EOD' },
                    ]}
                  />
                  <button
                    type="button"
                    disabled={copyingDigest}
                    onClick={() => void handleQuickCopyDigest()}
                    title="Copy nhanh báo cáo Markdown vào clipboard"
                    className="btn btn-black !h-8 !px-3"
                  >
                    {copiedDigest ? (
                      <Check size={14} strokeWidth={1.75} />
                    ) : (
                      <ClipboardCopy size={14} strokeWidth={1.5} />
                    )}
                    {copiedDigest
                      ? 'Đã copy'
                      : digestMode === 'eod'
                        ? 'Copy EOD'
                        : 'Copy Standup'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setDigestModalOpen(true)}
                    title="Xem trước & chỉnh nhanh nội dung Markdown trước khi copy"
                    className="btn btn-white !h-8 !px-2.5"
                  >
                    <Eye size={14} strokeWidth={1.5} />
                    Xem trước
                  </button>
                </div>

                <button
                  type="button"
                  disabled={refreshing}
                  onClick={() => void loadBoard(true)}
                  title={`${board.cache.cached ? 'Cache RAM' : 'Vừa tải'} · ${new Date(board.cache.fetchedAt).toLocaleTimeString('vi-VN')}`}
                  className="btn btn-white !h-8 !px-2.5"
                >
                  <RefreshCw size={14} strokeWidth={1.5} className={refreshing ? 'animate-spin' : ''} />
                  {refreshing ? 'Đang tải...' : 'Làm mới'}
                </button>
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="btn btn-white !h-8 !px-2.5"
                  title="Quản lý danh sách thành viên & cài đặt Team Hub"
                >
                  <Settings size={14} strokeWidth={1.5} />
                  Cấu hình
                </button>
              </div>
            </div>

            <SlidingTabs
              variant="underline"
              value={viewMode}
              onChange={setViewMode}
              ariaLabel="Góc nhìn Team Hub"
              className="mt-4"
              options={[
                { id: 'members', label: 'Thành viên' },
                { id: 'status', label: 'Trạng thái' },
                { id: 'logwork', label: 'Logwork 9h' },
              ]}
            />
          </header>

          {/* Khoảng thở 16px → Thanh tiến độ & bộ lọc + Nội dung chính */}
          <div className="mt-4 space-y-4">
            {viewMode !== 'logwork' ? (
              <section className="space-y-3 rounded-[14px] bg-[#F5F5F5] px-4 py-3 dark:bg-zinc-900">
                {/* Thanh Sprint Health Bar + Scope Creep chip (DO-018) */}
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] tabular-nums text-[#52525B] dark:text-zinc-400">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-[#111111] dark:text-zinc-200">
                        Tiến độ {sprintHealth.sprintName || sprintHealth.sprint?.name || 'Sprint'}
                      </span>
                      <span>
                        {sprintHealth.counts.done}/{sprintHealth.totalTasks} hoàn thành ({board.rhythmHighlights.activeSprintCompletionPercent}%)
                      </span>
                      {formatSprintDateShort(sprintHealth.sprintStartDate) &&
                      formatSprintDateShort(sprintHealth.sprintEndDate) ? (
                        <span className="text-[#71717A] dark:text-zinc-500">
                          {formatSprintDateShort(sprintHealth.sprintStartDate)} → {formatSprintDateShort(sprintHealth.sprintEndDate)}
                        </span>
                      ) : null}
                    </div>
                    {sprintHealth.scopeCreepCount > 0 ? (
                      <button
                        type="button"
                        aria-pressed={quickFilter === 'scope_creep'}
                        onClick={() =>
                          setQuickFilter((cur) => (cur === 'scope_creep' ? 'all' : 'scope_creep'))
                        }
                        title={`Có ${sprintHealth.scopeCreepCount}/${sprintHealth.totalTasks} task phát sinh sau khi bắt đầu Sprint (${sprintHealth.scopeCreepPercent}%) — bấm để lọc`}
                        className={`inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] font-medium tabular-nums transition-colors ${
                          quickFilter === 'scope_creep'
                            ? 'border-[#D97706] bg-[#D97706] text-white'
                            : 'border-[#FDE68A] bg-[#FFFBEB] text-[#92400E] hover:bg-[#FEF3C7] dark:border-amber-900/70 dark:bg-amber-950/50 dark:text-amber-300'
                        }`}
                      >
                        <span>+{sprintHealth.scopeCreepCount} Phát sinh</span>
                        <span className="opacity-80">({sprintHealth.scopeCreepPercent}%)</span>
                      </button>
                    ) : null}
                  </div>
                  <div
                    className="flex h-2 w-full overflow-hidden rounded-full bg-[#E4E4E7] dark:bg-zinc-800"
                    aria-label="Phân bổ tiến độ Sprint"
                  >
                    {donePct > 0 ? (
                      <div
                        style={{ width: `${donePct}%`, backgroundColor: '#22C55E' }}
                        title={`Done: ${sprintHealth.counts.done} (${Math.round(donePct)}%)`}
                      />
                    ) : null}
                    {waitingPct > 0 ? (
                      <div
                        style={{ width: `${waitingPct}%`, backgroundColor: '#7C3AED' }}
                        title={`Chờ kiểm: ${sprintHealth.counts.waitingQa} (${Math.round(waitingPct)}%)`}
                      />
                    ) : null}
                    {inProgressPct > 0 ? (
                      <div
                        style={{ width: `${inProgressPct}%`, backgroundColor: '#1D8BF1' }}
                        title={`In Progress: ${sprintHealth.counts.inProgress} (${Math.round(inProgressPct)}%)`}
                      />
                    ) : null}
                    {todoPct > 0 ? (
                      <div
                        style={{ width: `${todoPct}%`, backgroundColor: '#A1A1AA' }}
                        title={`To Do: ${sprintHealth.counts.todo} (${Math.round(todoPct)}%)`}
                      />
                    ) : null}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {filterChips.map((chip) => {
                      const active = quickFilter === chip.id
                      return (
                        <button
                          key={chip.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() =>
                            setQuickFilter((current) => (current === chip.id && chip.id !== 'all' ? 'all' : chip.id))
                          }
                          className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-medium tabular-nums transition-colors ${
                            active ? chip.activeCls : chip.idleCls
                          }`}
                        >
                          <span>{chip.label}</span>
                          {chip.count != null ? <span className="font-semibold">{chip.count}</span> : null}
                        </button>
                      )
                    })}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      aria-pressed={onlyOpenSprint}
                      onClick={() => setOnlyOpenSprint((cur) => !cur)}
                      title={
                        onlyOpenSprint
                          ? 'Đang chỉ hiện task thuộc Sprint đang mở (bấm để xem cả task tồn kho ngoài Sprint)'
                          : 'Đang hiện toàn bộ task kể cả ngoài Sprint'
                      }
                      className={`inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-medium tabular-nums transition-colors ${
                        onlyOpenSprint
                          ? 'border-[#18181B] bg-[#18181B] text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                          : 'border-[#E2E2E2] bg-white text-[#52525B] hover:bg-[#EAEAEA] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300'
                      }`}
                    >
                      <Layers size={12} strokeWidth={1.5} />
                      <span>Chỉ Sprint hiện tại</span>
                      {board.outsideSprintCount > 0 ? (
                        <span
                          className={`rounded-full px-1.5 py-0.2 text-[10px] font-semibold ${
                            onlyOpenSprint
                              ? 'bg-white/20 text-white dark:bg-black/15 dark:text-zinc-900'
                              : 'bg-[#F4F4F5] text-[#52525B] dark:bg-zinc-800 dark:text-zinc-300'
                          }`}
                        >
                          Ngoài Sprint: {board.outsideSprintCount}
                        </span>
                      ) : null}
                    </button>

                    <div className="relative w-[190px]">
                      <Search
                        size={13}
                        strokeWidth={1.5}
                        className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[#71717A]"
                      />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Tìm mã / tiêu đề..."
                        className="h-7 w-full rounded-full border border-[#E2E2E2] bg-white pl-7 pr-2.5 text-[12px] text-[#111111] outline-none focus:border-[#1D8BF1] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                      />
                    </div>
                    {board.members.length > 1 ? (
                      <SelectDropdown
                        value={memberFilter}
                        onChange={setMemberFilter}
                        variant="pill"
                        align="right"
                        menuMinWidth={220}
                        ariaLabel="Lọc theo Thành viên"
                        options={[
                          { value: '', label: `Tất cả (${board.members.length})` },
                          ...board.members.map((m) => ({
                            value: m.username,
                            label: m.displayName,
                            meta: `${m.totalOpenCount}`,
                          })),
                        ]}
                      />
                    ) : null}
                  </div>
                </div>

                {!hasConfiguredMembers ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E4E4E7] bg-white px-3 py-2 text-[12px] text-[#52525B] dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300">
                    <div className="flex items-center gap-2">
                      <Users size={14} strokeWidth={1.5} className="shrink-0 text-[#1D8BF1]" />
                      <span>
                        Bạn chưa chọn thành viên team — đang hiện toàn bộ Active Sprint của {board.projectKey}. Thêm thành viên để chỉ theo dõi đúng nhóm của bạn.
                      </span>
                    </div>
                    <button type="button" onClick={onOpenSettings} className="btn btn-black !h-7 !px-2.5 !text-[11.5px]">
                      Chọn thành viên team
                    </button>
                  </div>
                ) : null}

                {board.warnings.length > 0 && hasConfiguredMembers ? (
                  <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[12px] text-[#92400E] dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                    <AlertTriangle size={14} strokeWidth={1.6} className="shrink-0" />
                    <span>{board.warnings.join(' · ')}</span>
                  </div>
                ) : null}
              </section>
            ) : null}

            {/* VÙNG CHÍNH */}
            <div key={viewMode} className="panel-enter">
          {viewMode === 'logwork' ? (
            <TeamLogworkComplianceView
              projectKey={board.projectKey}
              reloadKey={reloadKey}
              onOpenTask={onOpenTask}
              onOpenSettings={onOpenSettings}
              onNotify={onNotify}
              onComplianceLoaded={setLiveTodayLogwork}
            />
          ) : (
            <div
              className={
                showTriageColumn
                  ? `grid gap-4 ${
                      triageCollapsed ? 'lg:grid-cols-[52px_minmax(0,1fr)]' : 'lg:grid-cols-[300px_minmax(0,1fr)]'
                    }`
                  : ''
              }
            >
              {/* Cột BA Triage chỉ hiện khi thực sự có task BA chờ phân bổ */}
              {showTriageColumn ? (
                triageCollapsed ? (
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
                        <Inbox size={15} strokeWidth={1.5} className="text-[#52525B] dark:text-zinc-400" />
                        <h2 className="text-[13px] font-semibold text-[#111111] dark:text-zinc-100">
                          BA chờ giao
                        </h2>
                        <span className="rounded-full bg-[#18181B] px-2 py-0.5 text-[11px] font-semibold tabular-nums text-white dark:bg-zinc-100 dark:text-zinc-900">
                          {filteredTriage.length}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={toggleTriageCollapsed}
                        title="Thu gọn"
                        aria-label="Thu gọn cột BA chờ giao"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#52525B] hover:bg-[#EAEAEA] hover:text-[#111111] dark:text-zinc-400 dark:hover:bg-zinc-800"
                      >
                        <PanelLeftClose size={15} strokeWidth={1.5} />
                      </button>
                    </div>

                    <div className="space-y-2">
                      {filteredTriage.map((item) => (
                        <div
                          key={item.key}
                          onClick={() => setSelectedTriage(item)}
                          className="cursor-pointer rounded-[12px] border border-[#EBEBEB] bg-white p-3 space-y-1.5 transition-colors hover:border-[#1D8BF1] dark:border-zinc-800 dark:bg-zinc-950 dark:hover:border-[#1D8BF1]"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="key">{item.key}</span>
                            <span className="text-[11px] tabular-nums text-[#71717A] dark:text-zinc-400">
                              {formatWaitingAge(item.waitingHours)}
                            </span>
                          </div>
                          <p className="line-clamp-2 text-[12.5px] font-medium leading-[1.35] text-[#111111] dark:text-zinc-100">
                            {item.summary}
                          </p>
                          <div className="flex items-center justify-between gap-1.5 text-[11.5px] text-[#71717A] dark:text-zinc-400">
                            <span className="truncate">
                              {item.reporterDisplayName || item.reporterUsername || 'BA'}
                            </span>
                            {canDispatchLeaderTask(board.capabilities) ? (
                              <span className="font-medium text-[#1D8BF1]">Giao việc →</span>
                            ) : (
                              <span>Chỉ xem</span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </aside>
                )
              ) : null}

              {/* VÙNG CHÍNH: TEAM EXECUTION BOARD */}
              <main className="min-w-0 space-y-3">
                {viewMode === 'members' && filteredHandedOffQa.length > 0 ? (
                  (() => {
                    const qaBlockedInSection = filteredHandedOffQa.filter((item) => item.isStaleReview).length
                    const isQaExpanded = qaSectionOverride ?? qaBlockedInSection > 0
                    return (
                      <section className="rounded-[14px] bg-[#F5F5F5] p-3.5 space-y-2.5 dark:bg-zinc-900">
                        <div className="flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap">
                          <button
                            type="button"
                            onClick={() => setQaSectionOverride(!isQaExpanded)}
                            className="flex min-w-0 items-center gap-2 text-left"
                          >
                            {isQaExpanded ? (
                              <ChevronDown size={15} strokeWidth={1.6} className="shrink-0 text-[#71717A]" />
                            ) : (
                              <ChevronRight size={15} strokeWidth={1.6} className="shrink-0 text-[#71717A]" />
                            )}
                            <ShieldCheck size={15} strokeWidth={1.5} className="shrink-0 text-[#7C3AED]" />
                            <h3 className="truncate text-[13.5px] font-semibold text-[#111111] dark:text-zinc-100">
                              Đã bàn giao / Chờ QA ({filteredHandedOffQa.length})
                            </h3>
                            {qaBlockedInSection > 0 ? (
                              <StatusBadge tone="review" surface="card">
                                {qaBlockedInSection} kẹt QA
                              </StatusBadge>
                            ) : null}
                          </button>
                          <span className="shrink-0 text-[11.5px] text-[#71717A] dark:text-zinc-400">
                            Không tính vào Capacity Dev · vẫn tính vào Sprint Health
                          </span>
                        </div>

                        {isQaExpanded ? (
                          <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
                            {filteredHandedOffQa.map((qa) => (
                              <article
                                key={qa.key}
                                className="rounded-[12px] border border-[#EBEBEB] bg-white p-3 space-y-2 transition-colors hover:border-[#D4D4D8] dark:border-zinc-800 dark:bg-zinc-950 dark:hover:border-zinc-700"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex min-w-0 items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => onOpenTask(qa.key)}
                                      className="key hover:text-[#1D8BF1] hover:underline"
                                    >
                                      {qa.key}
                                    </button>
                                    <StatusBadge tone={statusBucketTone(qa.statusBucket)} surface="white">
                                      {qa.statusName}
                                    </StatusBadge>
                                  </div>
                                  <span className="shrink-0 text-[11px] tabular-nums text-[#71717A] dark:text-zinc-400">
                                    {qa.waitingDays}d chờ
                                  </span>
                                </div>
                                <p
                                  onClick={() => onOpenTask(qa.key)}
                                  className="line-clamp-2 cursor-pointer text-[13px] font-medium leading-[1.35] text-[#111111] hover:text-[#1D8BF1] dark:text-zinc-100"
                                  title={qa.summary}
                                >
                                  {qa.summary}
                                </p>
                                <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
                                  <div className="flex flex-wrap items-center gap-1">
                                    <span className="text-[11.5px] text-[#52525B] dark:text-zinc-400">
                                      QA: <strong className="font-medium text-[#111111] dark:text-zinc-200">{qa.currentHolderDisplayName || qa.currentHolderUsername || 'QA'}</strong>
                                    </span>
                                    {qa.isStaleReview ? (
                                      <StatusBadge tone="review" surface="white">
                                        Kẹt QA {qa.staleDays}d
                                      </StatusBadge>
                                    ) : null}
                                    {qa.isScopeCreep ? (
                                      <StatusBadge tier="neutral" tone="warning" dot={false}>
                                        Phát sinh
                                      </StatusBadge>
                                    ) : null}
                                  </div>
                                  <button
                                    type="button"
                                    title="Mở Task Workspace"
                                    onClick={() => onOpenTask(qa.key)}
                                    className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-[#E4E4E7] bg-white text-[#52525B] transition-colors hover:bg-[#F5F5F5] hover:text-[#111111] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                                  >
                                    <FolderKanban size={12} strokeWidth={1.5} />
                                  </button>
                                </div>
                              </article>
                            ))}
                          </div>
                        ) : null}
                      </section>
                    )
                  })()
                ) : null}

                {viewMode === 'members' ? (
                  filteredMembers.length === 0 ? (
                    <div className="rounded-[14px] bg-[#F5F5F5] p-8 text-center dark:bg-zinc-900">
                      <p className="text-[13.5px] font-medium text-[#111111] dark:text-zinc-100">
                        Không có task nào khớp bộ lọc hiện tại.
                      </p>
                      {quickFilter !== 'all' || searchQuery || memberFilter ? (
                        <button
                          type="button"
                          onClick={() => {
                            setQuickFilter('all')
                            setSearchQuery('')
                            setMemberFilter('')
                          }}
                          className="btn btn-white mt-3"
                        >
                          Xóa bộ lọc
                        </button>
                      ) : null}
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {filteredMembers.map((member) => {
                        const meta = capacityLevelMeta(member.loadLevel)
                        const isCollapsed = Boolean(collapsedMembers[member.username])
                        const activeTasks = member.tasks.filter((t) => t.statusBucket !== 'done')
                        const doneTasks = member.tasks.filter((t) => t.statusBucket === 'done')
                        const showingDone =
                          Boolean(showDoneByMember[member.username]) || (activeTasks.length === 0 && doneTasks.length > 0 && quickFilter !== 'all')

                        return (
                          <section
                            key={member.username}
                            className="rounded-[14px] bg-[#F5F5F5] p-3.5 space-y-3 dark:bg-zinc-900"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => toggleMemberCollapsed(member.username)}
                                className="flex min-w-0 items-center gap-2 text-left"
                              >
                                {isCollapsed ? (
                                  <ChevronRight size={15} strokeWidth={1.6} className="shrink-0 text-[#71717A]" />
                                ) : (
                                  <ChevronDown size={15} strokeWidth={1.6} className="shrink-0 text-[#71717A]" />
                                )}
                                <h3 className="truncate text-[14px] font-semibold text-[#111111] dark:text-zinc-100">
                                  {member.displayName}
                                </h3>
                                {member.role ? (
                                  <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-medium text-[#52525B] dark:bg-zinc-800 dark:text-zinc-300">
                                    {member.role}
                                  </span>
                                ) : null}
                              </button>

                              <div className="flex flex-wrap items-center gap-3 text-[12px] tabular-nums text-[#52525B] dark:text-zinc-400">
                                <span>
                                  Đang làm: <strong className="text-[#111111] dark:text-zinc-100">{member.inProgressCount}</strong>
                                </span>
                                {member.waitingQaCount > 0 ? <span>Chờ kiểm: {member.waitingQaCount}</span> : null}
                                {member.todoCount > 0 ? <span>To Do: {member.todoCount}</span> : null}
                                <span>Còn: {formatLeaderDuration(member.remainingSeconds)}</span>
                                <StatusBadge tone={meta.tone} surface="card">
                                  {meta.label}
                                </StatusBadge>
                                {(() => {
                                  const memberNotes = activeNotes.filter(
                                    (n) =>
                                      n.kind === 'leader_private' &&
                                      (n.targetMemberUsername ?? '').toLowerCase() === member.username.toLowerCase() &&
                                      n.status !== 'done',
                                  )
                                  const isNoteOpen = openMemberNoteUser === member.username
                                  return (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setOpenMemberNoteUser(isNoteOpen ? null : member.username)
                                        setMemberNoteDraft('')
                                      }}
                                      title="Ghi chú điều phối riêng tư cục bộ (không đẩy lên Jira)"
                                      className={`inline-flex h-6 items-center gap-1 rounded-full border px-2 text-[11px] font-medium transition-colors ${
                                        isNoteOpen || memberNotes.length > 0
                                          ? 'border-[#BFDBFE] bg-[#EFF6FF] text-[#1D4ED8]'
                                          : 'border-[#E4E4E7] bg-white text-[#52525B] hover:border-[#18181B]'
                                      }`}
                                    >
                                      <DevNotesIcon size={11} strokeWidth={1.6} />
                                      <span>Ghi chú{memberNotes.length > 0 ? ` (${memberNotes.length})` : ''}</span>
                                    </button>
                                  )
                                })()}
                              </div>
                            </div>

                            {openMemberNoteUser === member.username ? (
                              <div className="rounded-[12px] border border-[#BFDBFE] bg-[#FFFDF8] p-3 space-y-2 dark:border-zinc-700 dark:bg-zinc-950">
                                <div className="flex items-center justify-between gap-2 text-[11.5px]">
                                  <span className="font-medium text-[#111111] dark:text-zinc-100">
                                    Ghi chú điều phối riêng tư cho {member.displayName} (chỉ lưu local)
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => setOpenMemberNoteUser(null)}
                                    className="text-[#71717A] hover:text-[#111111]"
                                  >
                                    Đóng
                                  </button>
                                </div>
                                <form
                                  className="flex gap-1.5"
                                  onSubmit={(e) => {
                                    e.preventDefault()
                                    const text = memberNoteDraft.trim()
                                    if (!text || savingMemberNote) return
                                    setSavingMemberNote(true)
                                    void addNote({
                                      rawInput: text,
                                      scope: 'daybook',
                                      kind: 'leader_private',
                                      targetMemberUsername: member.username,
                                    })
                                      .then(() => setMemberNoteDraft(''))
                                      .catch((err) => onNotify(errorText(err), 'err'))
                                      .finally(() => setSavingMemberNote(false))
                                  }}
                                >
                                  <input
                                    autoFocus
                                    value={memberNoteDraft}
                                    onChange={(e) => setMemberNoteDraft(e.target.value)}
                                    placeholder={`Lưu ý cho ${member.displayName} (vd: Chờ BA chốt spec #ACME-1042)...`}
                                    className="field !h-8 flex-1 text-[12px] bg-white dark:bg-zinc-900"
                                  />
                                  <button type="submit" disabled={!memberNoteDraft.trim() || savingMemberNote} className="btn btn-xs btn-primary">
                                    Lưu
                                  </button>
                                </form>
                                {(() => {
                                  const list = activeNotes.filter(
                                    (n) =>
                                      n.kind === 'leader_private' &&
                                      (n.targetMemberUsername ?? '').toLowerCase() === member.username.toLowerCase(),
                                  )
                                  if (list.length === 0) return null
                                  return (
                                    <ul className="space-y-1 text-[12px]">
                                      {list.map((note) => (
                                        <li key={note.id} className="flex items-center gap-2 rounded bg-white px-2.5 py-1.5 border border-[#EFE9DC] dark:border-zinc-800 dark:bg-zinc-900">
                                          <input
                                            type="checkbox"
                                            checked={note.status === 'done'}
                                            onChange={() =>
                                              void editNote(note.id, { status: note.status === 'done' ? 'todo' : 'done' }).catch((err) =>
                                                onNotify(errorText(err), 'err'),
                                              )
                                            }
                                          />
                                          <span className={`min-w-0 flex-1 truncate ${note.status === 'done' ? 'text-[#71717A] line-through' : ''}`}>
                                            {note.title}
                                          </span>
                                          {note.linkedIssueKey ? (
                                            <button
                                              type="button"
                                              onClick={() => onOpenTask(note.linkedIssueKey!)}
                                              className="font-mono text-[10.5px] text-[#1D4ED8] hover:underline"
                                            >
                                              #{note.linkedIssueKey}
                                            </button>
                                          ) : null}
                                          <button
                                            type="button"
                                            onClick={() => void removeNote(note.id).catch((err) => onNotify(errorText(err), 'err'))}
                                            className="text-[#A1A1AA] hover:text-[#DC2626]"
                                            aria-label="Xóa"
                                          >
                                            <X size={12} />
                                          </button>
                                        </li>
                                      ))}
                                    </ul>
                                  )
                                })()}
                              </div>
                            ) : null}

                            {!isCollapsed ? (
                              <>
                                {activeTasks.length === 0 && doneTasks.length === 0 ? (
                                  <p className="rounded-[10px] border border-dashed border-[#D4D4D8] bg-white/60 px-3 py-2.5 text-[12px] text-[#71717A] dark:border-zinc-800 dark:bg-zinc-950/40">
                                    Không có task nào đang mở.
                                  </p>
                                ) : (
                                  <div className="space-y-2.5">
                                    {activeTasks.length > 0 ? (
                                      <div className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
                                        {activeTasks.map((card) => renderTaskCard(card, { showAssigneeChip: false }))}
                                      </div>
                                    ) : (
                                      <p className="text-[12px] text-[#71717A] dark:text-zinc-400">
                                        Không còn task đang mở trong bộ lọc này.
                                      </p>
                                    )}

                                    {doneTasks.length > 0 ? (
                                      <div className="pt-0.5">
                                        <button
                                          type="button"
                                          onClick={() => toggleMemberDone(member.username)}
                                          className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[#71717A] hover:text-[#111111] dark:hover:text-zinc-200"
                                        >
                                          {showingDone ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                                          <span>
                                            {showingDone
                                              ? `Ẩn ${doneTasks.length} việc đã xong`
                                              : `Hiện ${doneTasks.length} việc đã xong trong Sprint`}
                                          </span>
                                        </button>
                                        {showingDone ? (
                                          <div className="mt-2 grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3 opacity-80">
                                            {doneTasks.map((card) => renderTaskCard(card, { showAssigneeChip: false }))}
                                          </div>
                                        ) : null}
                                      </div>
                                    ) : null}
                                  </div>
                                )}
                              </>
                            ) : null}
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
                              {colCards.map((card) => renderTaskCard(card, { showAssigneeChip: true }))}
                            </div>
                          )}
                        </section>
                      )
                    })}
                  </div>
                )}
              </main>
            </div>
          )}
            </div>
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
            onBoardLoadedRef.current?.({
              capabilities: optimistic.capabilities,
              triageCount: optimistic.triageQueue.length,
              actionCount: optimistic.needsLeaderActionCount,
            })
            return optimistic
          })
          void loadBoard(true)
        }}
      />

      <LeaderStandupDigestModal
        open={digestModalOpen}
        projectKey={board.projectKey}
        mode={digestMode}
        onModeChange={setDigestMode}
        onClose={() => setDigestModalOpen(false)}
        onNotify={onNotify}
      />
    </div>
  )
}
