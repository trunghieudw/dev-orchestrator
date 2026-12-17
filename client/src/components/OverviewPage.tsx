import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  Archive,
  ArrowDownToLine,
  ArrowUpRight,
  Ban,
  Bell,
  Box,
  ChartNoAxesColumn,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleDashed,
  ClipboardList,
  Clock,
  ExternalLink,
  GitBranch,
  Moon,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  X,
  type LucideIcon,
} from 'lucide-react'
import { DevNotesIcon } from './DevNotesIcon'
import {
  createNote,
  errorText,
  getActivityReport,
  getDailyPlan,
  getDailyReport,
  getSprintReport,
  getStandup,
  listNotes,
  patchNote,
  postNoteTimer,
} from '../api/client'
import { shortDayLabel } from '../../../server/src/utils/daily-report-format'
import type { DesktopUpdateInfo } from '../hooks/useDesktopBridge'
import {
  formatTransferProgress,
  getLatestVersionLabel,
  getUpdatePercent,
  STATIC_INSTALLER_PAGE_URL,
} from '../utils/desktop-update'
import { formatHoursMinutes, formatNoteClock, liveNoteSeconds, localDay } from '../notes'
import { dailyBarSegments } from '../semantic'
import type { ActivityReport, DevNote, HealthRepo, MorningReportResponse, SchedulerStatus, SprintReport, VersionFloorEvaluation, WipSnapshot } from '../types'
import { ActivityHeatmapCard } from './ActivityHeatmapCard'
import { ExecutionAssistantWidget } from './ExecutionAssistantWidget'
import { dailyReportCopiedStorageKey } from './DailyReportPage'
import { todayIso } from './DailyLogworkPage'
import { shutdownDoneStorageKey } from './ShutdownCheckModal'
import type { AppView } from './Sidebar'
import { StatusBadge } from './StatusBadge'

type Props = {
  displayName: string | null
  activeIssueKey?: string | null
  notesTick: number
  reloadKey: number
  reportCopyTick?: number
  shutdownTick?: number
  savedWipSnapshots?: WipSnapshot[]
  scheduler: SchedulerStatus | null
  healthRepos: HealthRepo[]
  versionFloor?: VersionFloorEvaluation | null
  desktopUpdate?: DesktopUpdateInfo | null
  onOpenUpdateModal?: () => void
  onCheckUpdates?: () => Promise<DesktopUpdateInfo | null>
  onDownloadUpdate?: () => Promise<DesktopUpdateInfo | null>
  onInstallUpdate?: () => Promise<{ blocked: boolean; reason: string | null }>
  onDismissJustUpdated?: () => Promise<unknown>
  onOpenExternal?: (url: string) => Promise<void>
  onNotesChanged: () => void
  onNotify: (message: string, tone: 'ok' | 'err') => void
  onNavigate: (view: AppView) => void
  onOpenDailyDate: (date: string) => void
  onOpenNotes: () => void
  onOpenNoteInNotebook?: (noteId: string) => void
  onOpenTask?: (key: string) => void
  onInjectToWorklog?: (payload: { issueKey: string; text: string; target: 'worklog' | 'qa' }) => void
  onOpenAutoConfig: () => void
  onOpenRepos: () => void
  onOpenContextSwitch?: (tab: 'save' | 'restore') => void
  onOpenShutdown?: () => void
}

type OverviewBanner = {
  id: string
  icon: LucideIcon
  title: string
  subtitle: string
  ctaLabel: string
  onClick: () => void
}

const CHECKLIST_HIDDEN_KEY = 'overview-checklist-hidden'
const ASSISTANT_VISIBLE_KEY = 'orchestrator-exec-assistant-visible'
const ASSISTANT_SLOT_KEY = 'orchestrator-exec-assistant-slot'
type AssistantSlot = 'top' | 'middle' | 'bottom'
const ASSISTANT_SLOTS: readonly AssistantSlot[] = ['top', 'middle', 'bottom']

function loadAssistantVisible(): boolean {
  try {
    return localStorage.getItem(ASSISTANT_VISIBLE_KEY) !== '0'
  } catch {
    return true
  }
}

function loadAssistantSlot(): AssistantSlot {
  try {
    const raw = localStorage.getItem(ASSISTANT_SLOT_KEY)
    if (raw === 'top' || raw === 'middle' || raw === 'bottom') return raw
  } catch {
    // Ignore storage error
  }
  return 'top'
}

function shortName(name: string | null): string {
  const text = (name ?? '').trim()
  if (!text) return 'bạn'
  return text.split(/\s+/)[0] || 'bạn'
}

function repoShortLabel(id: string, repos: HealthRepo[]): string {
  if (id === 'be') return 'BE'
  if (id === 'admin') return 'Admin FE'
  return repos.find((repo) => repo.id === id)?.name ?? id
}

function notePrimaryBadge(note: DevNote, closed: boolean): { tone: 'danger' | 'warning'; label: string } | null {
  if (closed) return null
  if (note.category === 'urgent') return { tone: 'danger', label: 'Gấp' }
  if (note.category === 'waiting') return { tone: 'warning', label: 'Chờ phản hồi' }
  if (note.overdueDays > 0) return { tone: 'warning', label: `Tồn ${note.overdueDays} ngày` }
  return null
}

export function OverviewPage({
  displayName,
  activeIssueKey = null,
  notesTick,
  reloadKey,
  reportCopyTick = 0,
  shutdownTick = 0,
  savedWipSnapshots = [],
  scheduler,
  healthRepos,
  versionFloor = null,
  desktopUpdate = null,
  onOpenUpdateModal,
  onCheckUpdates,
  onDownloadUpdate,
  onInstallUpdate,
  onDismissJustUpdated,
  onOpenExternal,
  onNotesChanged,
  onNotify,
  onNavigate,
  onOpenDailyDate,
  onOpenNotes,
  onOpenNoteInNotebook,
  onOpenTask,
  onInjectToWorklog,
  onOpenAutoConfig,
  onOpenRepos,
  onOpenContextSwitch,
  onOpenShutdown,
}: Props) {
  const [logged, setLogged] = useState(0)
  const [target, setTarget] = useState(9 * 3600)
  const [targetHours, setTargetHours] = useState(9)
  const [sprint, setSprint] = useState<SprintReport | null>(null)
  const [notes, setNotes] = useState<DevNote[]>([])
  const [activity, setActivity] = useState<ActivityReport | null>(null)
  const [activityLoading, setActivityLoading] = useState(true)
  const [morningReport, setMorningReport] = useState<MorningReportResponse | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [checklistHidden, setChecklistHidden] = useState(() => sessionStorage.getItem(CHECKLIST_HIDDEN_KEY) === '1')
  const [assistantVisible, setAssistantVisible] = useState<boolean>(loadAssistantVisible)
  const [assistantSlot, setAssistantSlot] = useState<AssistantSlot>(loadAssistantSlot)
  const [assistantDragging, setAssistantDragging] = useState(false)
  const [dropHoverSlot, setDropHoverSlot] = useState<AssistantSlot | null>(null)
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set())
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set())
  const today = todayIso()
  const morningCopied = useMemo(() => {
    void reportCopyTick
    return localStorage.getItem(dailyReportCopiedStorageKey(today)) === '1'
  }, [reportCopyTick, today])
  const shutdownDone = useMemo(() => {
    void shutdownTick
    return localStorage.getItem(shutdownDoneStorageKey(today)) === '1'
  }, [shutdownTick, today])

  const load = useCallback(
    async (refresh = false) => {
      setActivityLoading(true)
      const [planRes, sprintRes, notesRes, activityRes, reportRes] = await Promise.allSettled([
        getDailyPlan(today),
        getSprintReport(),
        listNotes({ includeClosed: true }),
        getActivityReport(refresh),
        morningCopied ? Promise.resolve(null) : getDailyReport({ date: today }),
      ])

      if (reportRes.status === 'fulfilled') {
        setMorningReport(reportRes.value)
      } else {
        setMorningReport(null)
      }

      let nextActivity: ActivityReport | null = null
      if (activityRes.status === 'fulfilled') {
        nextActivity = activityRes.value
        setActivity(nextActivity)
      }
      setActivityLoading(false)

      if (planRes.status === 'fulfilled') {
        const plan = planRes.value
        setLogged(plan.alreadyLoggedSeconds)
        setTarget(plan.targetSeconds)
        setTargetHours(plan.config.dailyTargetHours)
      } else if (nextActivity) {
        setTargetHours(nextActivity.dailyTargetHours)
        setTarget(nextActivity.targetSeconds)
        setLogged(nextActivity.todayBreakdown.totalLoggedSeconds)
      }

      if (sprintRes.status === 'fulfilled') {
        setSprint(sprintRes.value)
      } else {
        setSprint(null)
      }

      if (notesRes.status === 'fulfilled') {
        setNotes(notesRes.value.notes)
      } else {
        setNotes([])
      }
    },
    [today],
  )

  useEffect(() => {
    void load(false)
  }, [load, notesTick, reloadKey])

  const running = notes.some((note) => note.runningSince != null)
  useEffect(() => {
    if (!running) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [running])

  const todayNotes = useMemo(
    () => notes.filter((note) => note.targetDate === today || note.overdueDays > 0 || localDay(note.completedAt) === today),
    [notes, today],
  )

  const autoExpandedIds = useMemo(() => {
    const open = todayNotes.filter((note) => note.status !== 'done' && note.status !== 'skipped')
    const focused = open.filter((note) => note.pinned || note.category === 'urgent').slice(0, 2)
    if (focused.length > 0) return new Set(focused.map((note) => note.id))
    return open.length > 0 ? new Set([open[0]!.id]) : new Set<string>()
  }, [todayNotes])

  const doneCount = todayNotes.filter((note) => note.status === 'done').length
  const percent = target > 0 ? Math.min(100, Math.round((logged / target) * 100)) : 0
  const barSegs = dailyBarSegments(logged, 0, target)
  const otSeconds = target > 0 ? Math.max(0, logged - target) : 0
  const missingSeconds = target > 0 ? Math.max(0, target - logged) : 0
  const dateLabel = new Date().toLocaleDateString('vi-VN', { weekday: 'long', day: 'numeric', month: 'long' })

  const activeRepos = activity?.repos ?? healthRepos
  const breakdownSegments = activity?.todayBreakdown.segments ?? []
  const unloggedNoteSeconds = activity?.todayBreakdown.unloggedNoteSeconds ?? 0

  const banners = useMemo<OverviewBanner[]>(() => {
    const list: OverviewBanner[] = []
    const nowClock = new Date()
    const minuteOfDay = nowClock.getHours() * 60 + nowClock.getMinutes()
    const inMorningWindow = minuteOfDay >= 7 * 60 && minuteOfDay <= 11 * 60 + 30
    const yesterdayDoneOrCommit = morningReport?.yesterdayItems.filter((item) => item.defaultIncluded) ?? []
    const yesterdayWithCommit = morningReport?.yesterdayItems.filter((item) => item.commitCount > 0).length ?? 0
    const waitingTriageCount =
      (morningReport?.triage.bugsAndReopen.length ?? 0) + (morningReport?.triage.todoSprint.length ?? 0)

    if (!morningCopied && morningReport && (inMorningWindow || yesterdayDoneOrCommit.length > 0)) {
      list.push({
        id: 'morning-daily-report',
        icon: ClipboardList,
        title: `Báo cáo sáng ${shortDayLabel(today)}: ${yesterdayDoneOrCommit.length} việc đã làm hôm qua (${yesterdayWithCommit} có commit) · ${waitingTriageCount} bug/task chờ pick`,
        subtitle: `Tổng hợp từ Jira + Git (${shortDayLabel(morningReport.previousDate)}) — copy dán Confluence trong 1 click.`,
        ctaLabel: 'Mở Daily Report',
        onClick: () => onNavigate('daily-report'),
      })
    }

    if (savedWipSnapshots.length > 0 && onOpenContextSwitch) {
      const lead = savedWipSnapshots[0]!
      list.push({
        id: 'wip-snapshot-resume',
        icon: Archive,
        title: `Đang tạm cất WIP${lead.taskKey ? ` (${lead.taskKey})` : ''}: “${lead.checkpoint}”`,
        subtitle:
          savedWipSnapshots.length > 1
            ? `Còn ${savedWipSnapshots.length - 1} snapshot khác đang chờ quay lại trên ${lead.repos.map((r) => r.repoName).join(' / ')}.`
            : `Nhánh & stash đang được giữ an toàn trên ${lead.repos.map((r) => r.repoName).join(' / ')}.`,
        ctaLabel: 'Quay lại làm tiếp',
        onClick: () => onOpenContextSwitch('restore'),
      })
    }

    if (!shutdownDone && onOpenShutdown && (minuteOfDay >= 17 * 60 + 30 || Boolean(scheduler?.reminder))) {
      list.push({
        id: 'end-of-day-shutdown',
        icon: Moon,
        title: 'Nghi thức đóng máy về nhà (5 giây)',
        subtitle: 'Kiểm tra code chưa commit/push, xác nhận Logwork 9h và chốt việc đầu tiên sáng mai.',
        ctaLabel: 'Kiểm tra đóng máy',
        onClick: onOpenShutdown,
      })
    }

    const commitTotal = activity?.todayCommits.total ?? 0
    const commitRepos = Object.entries(activity?.todayCommits.byRepo ?? {})
      .filter(([, count]) => count > 0)
      .map(([id]) => repoShortLabel(id, activeRepos))

    if (missingSeconds > 0 && (Boolean(scheduler?.reminder) || new Date().getHours() >= 17 || commitTotal > 0)) {
      list.push({
        id: 'missing-hours',
        icon: Clock,
        title: `Còn thiếu ${formatHoursMinutes(missingSeconds)} để tròn ${targetHours}h hôm nay`,
        subtitle:
          commitTotal > 0
            ? `Đã phát hiện ${commitTotal} commit mới${commitRepos.length > 0 ? ` trên ${commitRepos.join(' / ')}` : ''} sẵn sàng quy đổi.`
            : scheduler?.message || 'Mở Daily Logwork để điền nốt draft trong ngày.',
        ctaLabel: 'Bù phần thiếu',
        onClick: () => onNavigate('daily'),
      })
    }

    const driftRepos = activeRepos.filter((repo) => repo.exists && ((repo.behindBaseCount ?? 0) > 0 || repo.dirty))
    if (driftRepos.length > 0) {
      const hasBehind = driftRepos.some((repo) => (repo.behindBaseCount ?? 0) > 0)
      const details = driftRepos
        .map((repo) => {
          const parts: string[] = []
          if ((repo.behindBaseCount ?? 0) > 0) parts.push(`chậm ${repo.behindBaseCount} commit so với ${repo.baseBranch || 'nhánh gốc'}`)
          if (repo.dirty) parts.push(`${repo.dirtyFiles.length} file chưa commit`)
          return `${repo.name} (${parts.join(', ')})`
        })
        .join(' · ')
      list.push({
        id: 'repo-drift',
        icon: GitBranch,
        title: hasBehind ? 'Repo local đang chậm so với nhánh gốc' : 'Có thay đổi Git chưa commit trên workspace',
        subtitle: details,
        ctaLabel: 'Kiểm tra Repo',
        onClick: onOpenRepos,
      })
    }

    const attentionNotes = todayNotes.filter(
      (note) => note.status !== 'done' && note.status !== 'skipped' && (note.overdueDays > 0 || note.category === 'urgent'),
    )
    if (attentionNotes.length > 0) {
      const urgentCount = attentionNotes.filter((note) => note.category === 'urgent').length
      const overdueCount = attentionNotes.filter((note) => note.overdueDays > 0).length
      const tagSummary = [
        urgentCount > 0 ? `${urgentCount} gấp` : null,
        overdueCount > 0 ? `${overdueCount} tồn ngày` : null,
      ]
        .filter(Boolean)
        .join(', ')
      const lead = attentionNotes[0]!
      list.push({
        id: 'attention-notes',
        icon: Bell,
        title: `Có ${attentionNotes.length} Dev Notes cần xử lý${tagSummary ? ` (${tagSummary})` : ''}`,
        subtitle:
          attentionNotes.length > 1
            ? `“${lead.title}” và ${attentionNotes.length - 1} ghi chú khác đang chờ hoàn tất.`
            : `“${lead.title}” đang ở trạng thái ưu tiên.`,
        ctaLabel: 'Mở Dev Notes',
        onClick: () => onNavigate('notes'),
      })
    }

    return list
  }, [activeRepos, activity, missingSeconds, morningCopied, morningReport, onNavigate, onOpenContextSwitch, onOpenRepos, onOpenShutdown, savedWipSnapshots, scheduler?.message, scheduler?.reminder, shutdownDone, targetHours, today, todayNotes])

  function toggleChecklistHidden(hidden: boolean) {
    setChecklistHidden(hidden)
    if (hidden) sessionStorage.setItem(CHECKLIST_HIDDEN_KEY, '1')
    else sessionStorage.removeItem(CHECKLIST_HIDDEN_KEY)
  }

  function isNoteExpanded(note: DevNote, closed: boolean): boolean {
    if (closed) return expandedIds.has(note.id)
    if (expandedIds.has(note.id)) return true
    return autoExpandedIds.has(note.id) && !collapsedIds.has(note.id)
  }

  function toggleNoteExpand(note: DevNote, expanded: boolean) {
    if (expanded) {
      setExpandedIds((prev) => {
        const next = new Set(prev)
        next.delete(note.id)
        return next
      })
      if (autoExpandedIds.has(note.id)) {
        setCollapsedIds((prev) => new Set(prev).add(note.id))
      }
      return
    }
    setCollapsedIds((prev) => {
      const next = new Set(prev)
      next.delete(note.id)
      return next
    })
    setExpandedIds((prev) => new Set(prev).add(note.id))
  }

  async function toggleChecklistItem(note: DevNote, itemId: string) {
    const nextChecklist = note.checklist.map((item) => (item.id === itemId ? { ...item, done: !item.done } : item))
    await run(() => patchNote(note.id, { checklist: nextChecklist }))
  }

  async function setNoteStatus(noteId: string, status: DevNote['status']) {
    if (status === 'done' || status === 'skipped') {
      setExpandedIds((prev) => {
        if (!prev.has(noteId)) return prev
        const next = new Set(prev)
        next.delete(noteId)
        return next
      })
    }
    await run(() => patchNote(noteId, { status }))
  }

  async function run(action: () => Promise<unknown>) {
    try {
      await action()
      onNotesChanged()
    } catch (error) {
      onNotify(errorText(error), 'err')
    }
  }

  async function copyStandup() {
    try {
      const data = await getStandup(today)
      if (!data.summary.trim()) {
        onNotify('Hôm nay chưa có mục standup', 'err')
        return
      }
      await navigator.clipboard.writeText(data.summary)
      onNotify('Đã copy standup', 'ok')
    } catch (error) {
      onNotify(errorText(error), 'err')
    }
  }

  function toggleAssistantVisible(next: boolean) {
    setAssistantVisible(next)
    try {
      localStorage.setItem(ASSISTANT_VISIBLE_KEY, next ? '1' : '0')
    } catch {
      // Ignore localStorage quota
    }
  }

  function updateAssistantSlot(next: AssistantSlot) {
    setAssistantSlot(next)
    setDropHoverSlot(null)
    try {
      localStorage.setItem(ASSISTANT_SLOT_KEY, next)
    } catch {
      // Ignore localStorage quota
    }
  }

  function moveAssistantSlot(direction: 'up' | 'down') {
    const idx = ASSISTANT_SLOTS.indexOf(assistantSlot)
    const nextIdx = direction === 'up' ? Math.max(0, idx - 1) : Math.min(ASSISTANT_SLOTS.length - 1, idx + 1)
    const nextSlot = ASSISTANT_SLOTS[nextIdx]
    if (nextSlot && nextSlot !== assistantSlot) {
      updateAssistantSlot(nextSlot)
    }
  }

  function renderAssistantDropZone(slot: AssistantSlot) {
    const isHere = assistantSlot === slot
    const showDropTarget = assistantDragging && !isHere
    const slotLabel =
      slot === 'top' ? 'đầu Dashboard' : slot === 'middle' ? 'giữa Dashboard' : 'trên Biểu đồ hoạt động'
    if (isHere) {
      return (
        <ExecutionAssistantWidget
          activeIssueKey={activeIssueKey}
          healthRepos={activeRepos}
          missingLogworkSeconds={missingSeconds}
          today={today}
          hasAlert={(scheduler?.dueNotes?.length ?? 0) > 0}
          visible={assistantVisible}
          dragging={assistantDragging}
          canMoveUp={ASSISTANT_SLOTS.indexOf(assistantSlot) > 0}
          canMoveDown={ASSISTANT_SLOTS.indexOf(assistantSlot) < ASSISTANT_SLOTS.length - 1}
          onToggleVisible={toggleAssistantVisible}
          onDragStart={() => setAssistantDragging(true)}
          onDragEnd={() => {
            setAssistantDragging(false)
            setDropHoverSlot(null)
          }}
          onMoveSlot={moveAssistantSlot}
          onOpenNotes={onOpenNotes}
          onOpenNoteInNotebook={(noteId) => {
            if (onOpenNoteInNotebook) onOpenNoteInNotebook(noteId)
            else onNavigate('notes')
          }}
          onOpenTask={(key) => {
            if (onOpenTask) onOpenTask(key)
            else onNavigate('workspace')
          }}
          onOpenDaily={() => onNavigate('daily')}
          onInjectToWorklog={(payload) => {
            if (onInjectToWorklog) onInjectToWorklog(payload)
            else onNavigate('workspace')
          }}
          onNotify={onNotify}
        />
      )
    }
    if (!showDropTarget) return null
    return (
      <div
        onDragOver={(event) => {
          event.preventDefault()
          if (dropHoverSlot !== slot) setDropHoverSlot(slot)
        }}
        onDragLeave={() => {
          if (dropHoverSlot === slot) setDropHoverSlot(null)
        }}
        onDrop={(event) => {
          event.preventDefault()
          setAssistantDragging(false)
          updateAssistantSlot(slot)
        }}
        className={`rounded-[14px] border border-dashed px-4 py-3 text-center text-[12px] transition-colors ${
          dropHoverSlot === slot
            ? 'border-[#1D8BF1] bg-[#EFF6FF] text-[#1D4ED8] dark:bg-sky-950/40 dark:text-sky-300'
            : 'border-[#D4D4D8] bg-[#FAFAFA] text-[#71717A] dark:border-zinc-700 dark:bg-zinc-900/50 dark:text-zinc-400'
        }`}
      >
        Thả Execution Assistant vào vị trí {slotLabel}
      </div>
    )
  }

  const sprintRatio = sprint && sprint.totalTasks > 0 ? Math.min(100, Math.round((sprint.doneTasks / sprint.totalTasks) * 100)) : 0

  return (
    <div className="scroll-stable h-full overflow-y-auto">
      <div className="mx-auto max-w-[1040px] space-y-6 px-8 py-8">
        <h1 className="text-[24px] font-medium tracking-tight text-[#111] dark:text-zinc-50">
          Xin chào, {shortName(displayName)}. <span className="text-[#71717a] dark:text-zinc-400">{dateLabel}</span>
        </h1>

        {(() => {
          if (!desktopUpdate) return null
          const targetVer = getLatestVersionLabel(desktopUpdate)
          const pct = getUpdatePercent(desktopUpdate)
          const transfer = formatTransferProgress(desktopUpdate)
          const activeJira = desktopUpdate.activeSubmissionsCount ?? 0
          const showUpdateStatus =
            desktopUpdate.status === 'available' ||
            desktopUpdate.status === 'downloading' ||
            desktopUpdate.status === 'downloaded' ||
            desktopUpdate.status === 'deferred-busy' ||
            desktopUpdate.status === 'floor-blocked' ||
            desktopUpdate.status === 'error'
          const showWhatsNew = !showUpdateStatus && Boolean(desktopUpdate.justUpdatedFromVersion)

          if (!showUpdateStatus && !showWhatsNew) return null

          if (showWhatsNew) {
            return (
              <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] px-4 py-2.5 sm:flex-nowrap dark:border-[#27272A] dark:bg-[#18181B]">
                <CheckCircle2 size={16} strokeWidth={1.5} className="shrink-0 text-emerald-600 dark:text-emerald-400" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium text-[#09090B] dark:text-[#FAFAFA]">
                    Đã cập nhật lên v{desktopUpdate.currentVersion} · Dữ liệu cục bộ đã được sao lưu an toàn
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {onOpenUpdateModal ? (
                    <button
                      type="button"
                      onClick={() => {
                        void onDismissJustUpdated?.()
                        onOpenUpdateModal()
                      }}
                      className="inline-flex h-7 items-center rounded-full border border-[#E4E4E7] bg-white px-3 text-[11.5px] font-medium text-[#18181B] transition-colors hover:bg-[#F4F4F5] dark:border-[#27272A] dark:bg-[#09090B] dark:text-[#FAFAFA] dark:hover:bg-zinc-800"
                    >
                      Xem thay đổi
                    </button>
                  ) : null}
                  {onDismissJustUpdated ? (
                    <button
                      type="button"
                      onClick={() => void onDismissJustUpdated()}
                      aria-label="Đóng thông báo vừa cập nhật"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[#71717A] transition-colors hover:bg-[#EAEAEA] hover:text-[#111111] dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-[#FAFAFA]"
                    >
                      <X size={14} strokeWidth={1.5} />
                    </button>
                  ) : null}
                </div>
              </div>
            )
          }

          const toneIcon =
            desktopUpdate.status === 'error' || desktopUpdate.status === 'floor-blocked' ? (
              <AlertTriangle size={16} strokeWidth={1.5} className="shrink-0 text-amber-600 dark:text-amber-400" />
            ) : desktopUpdate.status === 'deferred-busy' ? (
              <Clock size={16} strokeWidth={1.5} className="shrink-0 text-amber-600 dark:text-amber-400" />
            ) : desktopUpdate.status === 'downloaded' ? (
              <RotateCcw size={16} strokeWidth={1.5} className="shrink-0 text-[#3B82F6] dark:text-[#60A5FA]" />
            ) : (
              <ArrowDownToLine size={16} strokeWidth={1.5} className="shrink-0 text-[#3B82F6] dark:text-[#60A5FA]" />
            )

          const headline =
            desktopUpdate.status === 'downloading'
              ? `Đang tải Dev Orchestrator${targetVer ? ` v${targetVer}` : ''}`
              : desktopUpdate.status === 'downloaded'
                ? `Đã tải xong v${targetVer ?? 'mới'} — sẵn sàng khởi động lại để cập nhật`
                : desktopUpdate.status === 'deferred-busy'
                  ? `Đang hoàn tất ${activeJira > 0 ? `${activeJira} ` : ''}tác vụ Jira — sẽ tự mở khóa ngay sau đó`
                  : desktopUpdate.status === 'floor-blocked'
                    ? `Cần nâng cấp thủ công lên v${targetVer ?? 'mới'}`
                    : desktopUpdate.status === 'error'
                      ? `Kiểm tra/tải bản cập nhật thất bại`
                      : `Đã có phiên bản mới v${targetVer ?? 'mới'} (SHA-512)`

          const subtext =
            desktopUpdate.status === 'downloading'
              ? transfer.summaryLine
              : desktopUpdate.status === 'error'
                ? desktopUpdate.error || 'Vui lòng thử lại hoặc tải bộ cài từ GitHub Pages.'
                : desktopUpdate.status === 'floor-blocked'
                  ? desktopUpdate.floorReason || 'Phiên bản hiện tại nằm dưới sàn cập nhật tự động.'
                  : desktopUpdate.status === 'downloaded'
                    ? 'Tự động sao lưu ~/.dev-orchestrator/data/ trước khi áp dụng.'
                    : 'Xem ghi chú phát hành hoặc tải xuống ngay.'

          return (
            <div className="relative overflow-hidden rounded-xl border border-[#E4E4E7] bg-[#FAFAFA] px-4 py-2.5 dark:border-[#27272A] dark:bg-[#18181B]">
              <div className="flex flex-wrap items-center gap-3 sm:flex-nowrap">
                {toneIcon}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13px] font-medium text-[#09090B] dark:text-[#FAFAFA]">{headline}</p>
                  <p className="truncate text-[11.5px] tabular-nums text-[#71717A] dark:text-zinc-400">{subtext}</p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {desktopUpdate.status === 'downloading' ? (
                    <span className="font-mono text-[12px] font-semibold tabular-nums text-[#3B82F6] dark:text-[#60A5FA]">
                      {pct}%
                    </span>
                  ) : null}
                  {desktopUpdate.status === 'available' && onDownloadUpdate ? (
                    <button
                      type="button"
                      onClick={() => void onDownloadUpdate()}
                      className="inline-flex h-7 items-center gap-1.5 rounded-full bg-[#09090B] px-3 text-[11.5px] font-medium text-white transition-colors hover:bg-[#27272A] dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-zinc-200"
                    >
                      <ArrowDownToLine size={12} strokeWidth={1.5} />
                      <span>Tải &amp; Cập nhật</span>
                    </button>
                  ) : null}
                  {desktopUpdate.status === 'downloaded' && onInstallUpdate ? (
                    <button
                      type="button"
                      onClick={() => void onInstallUpdate()}
                      className="inline-flex h-7 items-center gap-1.5 rounded-full bg-[#09090B] px-3 text-[11.5px] font-medium text-white transition-colors hover:bg-[#27272A] dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-zinc-200"
                    >
                      <RotateCcw size={12} strokeWidth={1.5} />
                      <span>Khởi động lại</span>
                    </button>
                  ) : null}
                  {desktopUpdate.status === 'floor-blocked' && onOpenExternal ? (
                    <button
                      type="button"
                      onClick={() => void onOpenExternal(desktopUpdate.downloadUrl || STATIC_INSTALLER_PAGE_URL)}
                      className="inline-flex h-7 items-center gap-1.5 rounded-full bg-[#09090B] px-3 text-[11.5px] font-medium text-white transition-colors hover:bg-[#27272A] dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-zinc-200"
                    >
                      <span>Tải bộ cài</span>
                      <ExternalLink size={12} strokeWidth={1.5} />
                    </button>
                  ) : null}
                  {desktopUpdate.status === 'error' && onCheckUpdates ? (
                    <button
                      type="button"
                      onClick={() => void onCheckUpdates()}
                      className="inline-flex h-7 items-center gap-1.5 rounded-full bg-[#09090B] px-3 text-[11.5px] font-medium text-white transition-colors hover:bg-[#27272A] dark:bg-[#FAFAFA] dark:text-[#09090B] dark:hover:bg-zinc-200"
                    >
                      <RefreshCw size={12} strokeWidth={1.5} />
                      <span>Thử lại</span>
                    </button>
                  ) : null}
                  {onOpenUpdateModal ? (
                    <button
                      type="button"
                      onClick={onOpenUpdateModal}
                      className="inline-flex h-7 items-center rounded-full border border-[#E4E4E7] bg-white px-3 text-[11.5px] font-medium text-[#18181B] transition-colors hover:bg-[#F4F4F5] dark:border-[#27272A] dark:bg-[#09090B] dark:text-[#FAFAFA] dark:hover:bg-zinc-800"
                    >
                      {desktopUpdate.status === 'downloading' ? 'Chi tiết' : 'Xem thay đổi'}
                    </button>
                  ) : null}
                </div>
              </div>
              {desktopUpdate.status === 'downloading' ? (
                <div className="pointer-events-none absolute right-0 bottom-0 left-0 h-[2px] bg-[#E4E4E7] dark:bg-[#27272A]">
                  <div
                    className="h-full bg-[#3B82F6] transition-[width] duration-200 motion-reduce:transition-none dark:bg-[#60A5FA]"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              ) : null}
            </div>
          )
        })()}

        {versionFloor && versionFloor.status !== 'ok' ? (
          <div
            className={`flex flex-wrap items-center gap-3 rounded-[14px] border px-4 py-3 ${
              versionFloor.status === 'unsupported'
                ? 'border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]'
                : 'border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]'
            }`}
          >
            <AlertTriangle size={18} strokeWidth={1.6} className="shrink-0" />
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-medium">
                {versionFloor.status === 'unsupported'
                  ? `Phiên bản v${versionFloor.currentVersion} không còn được hỗ trợ (tối thiểu v${versionFloor.minSupportedVersion})`
                  : `Phiên bản v${versionFloor.currentVersion} cần nâng cấp thủ công lên v${versionFloor.minAutoUpdateVersion}`}
              </p>
              <p className="truncate text-[12px] opacity-90">{versionFloor.reason}</p>
            </div>
            <a
              href={versionFloor.downloadUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-8 shrink-0 items-center rounded-full border border-current/25 bg-white px-3.5 text-[12px] font-medium hover:bg-white/80"
            >
              Tải bản mới
            </a>
          </div>
        ) : null}

        {renderAssistantDropZone('top')}

        <div className="grid gap-4 md:grid-cols-2">
          <section className="rounded-[14px] bg-[#f5f5f5] p-5">
            <h2 className="flex items-center gap-2 text-[14px] font-medium text-[#111]">
              <ChartNoAxesColumn size={18} strokeWidth={1.5} className="text-[#52525B]" />
              <span>Logwork hôm nay</span>
              {barSegs.isComplete ? (
                <StatusBadge tone="success" className="ml-auto">
                  Đủ {targetHours}h
                </StatusBadge>
              ) : null}
            </h2>
            <p className="mt-3 text-[28px] font-medium tabular-nums tracking-tight text-[#111]">
              {formatHoursMinutes(logged)} <span className="text-[16px] text-[#71717a]">/ {targetHours}h ({percent}%)</span>
            </p>
            <div className="meter mt-3">
              {barSegs.loggedPct > 0 ? (
                <span className={barSegs.loggedTone === 'ok' ? 'fill-ok' : 'fill-progress'} style={{ width: `${barSegs.loggedPct}%` }} />
              ) : null}
              {barSegs.otPct > 0 ? <span className="fill-warn" style={{ width: `${barSegs.otPct}%` }} /> : null}
            </div>
            <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[#71717a]">
              {breakdownSegments.length > 0 ? (
                <>
                  {breakdownSegments.map((seg) => (
                    <span key={seg.id} className="inline-flex items-center gap-1.5 tabular-nums text-[#52525b]">
                      <span className="dot" style={{ backgroundColor: seg.color }} />
                      {seg.label} {formatHoursMinutes(seg.seconds)} ({seg.percent}%)
                    </span>
                  ))}
                  {unloggedNoteSeconds > 0 ? (
                    <span className="inline-flex items-center gap-1.5 tabular-nums">
                      <span className="dot" style={{ backgroundColor: '#a1a1aa' }} />
                      Dev Notes {formatHoursMinutes(unloggedNoteSeconds)} chưa log
                    </span>
                  ) : null}
                  {otSeconds > 0 ? (
                    <span className="inline-flex items-center gap-1.5 font-medium text-warn nums">
                      <span className="dot dot-warn" /> OT +{formatHoursMinutes(otSeconds)}
                    </span>
                  ) : missingSeconds > 0 ? (
                    <span className="inline-flex items-center gap-1.5 tabular-nums">
                      <span className="dot" style={{ background: 'var(--progress-track)' }} /> Thiếu {formatHoursMinutes(missingSeconds)}
                    </span>
                  ) : null}
                </>
              ) : (
                <>
                  <span className="inline-flex items-center gap-1.5">
                    <span className={`dot ${barSegs.isComplete ? 'dot-ok' : 'dot-progress'}`} /> Đã log {formatHoursMinutes(logged)}
                  </span>
                  {unloggedNoteSeconds > 0 ? (
                    <span className="inline-flex items-center gap-1.5 tabular-nums">
                      <span className="dot" style={{ backgroundColor: '#a1a1aa' }} />
                      Dev Notes {formatHoursMinutes(unloggedNoteSeconds)} chưa log
                    </span>
                  ) : null}
                  {otSeconds > 0 ? (
                    <span className="inline-flex items-center gap-1.5 font-medium text-warn nums">
                      <span className="dot dot-warn" /> OT +{formatHoursMinutes(otSeconds)}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5">
                      <span className="dot" style={{ background: 'var(--progress-track)' }} /> Thiếu {formatHoursMinutes(missingSeconds)}
                    </span>
                  )}
                </>
              )}
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button type="button" className="btn" onClick={() => onNavigate('daily')}>
                Xem lịch
              </button>
              <button type="button" className="btn btn-primary" onClick={() => onNavigate('daily')}>
                Log phần thiếu
              </button>
              <button type="button" className="btn btn-xs btn-ghost ml-auto" onClick={onOpenAutoConfig}>
                Chỉnh mục tiêu {targetHours}h
              </button>
            </div>
          </section>

          <section className="rounded-[14px] bg-[#f5f5f5] p-5">
            <h2 className="flex items-center gap-2 text-[14px] font-medium text-[#111]">
              <ChartNoAxesColumn size={18} strokeWidth={1.5} className="text-[#52525B]" />
              Active Sprint
            </h2>
            <p className="mt-3 text-[28px] font-medium tabular-nums tracking-tight text-[#111]">
              Còn {formatHoursMinutes(sprint?.totalRemainingSeconds ?? 0)}
            </p>
            <p className="mt-1 flex flex-wrap items-center text-[13px] text-[#71717a]">
              <span>{sprint ? `${sprint.doneTasks}/${sprint.totalTasks} tasks` : 'Chưa đọc được sprint'}</span>
              {sprint?.isOverloaded ? (
                <StatusBadge tone="warning" className="ml-2">
                  Quá tải
                </StatusBadge>
              ) : null}
            </p>
            <div className="meter mt-3">
              <span
                className={sprint && sprint.totalTasks > 0 && sprintRatio === 100 ? 'fill-ok' : 'fill-progress'}
                style={{ width: `${sprintRatio}%` }}
              />
            </div>
            <p className="mt-2 text-[12px] text-[#71717a]">
              Sức chứa {formatHoursMinutes(sprint?.availableCapacitySeconds ?? 0)} · còn {sprint?.remainingWorkDays ?? 0} ngày làm
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" className="btn" disabled={activityLoading} onClick={() => void load(true)}>
                {activityLoading ? 'Đang quét...' : 'Quét lại'}
              </button>
              <button type="button" className="btn btn-soft" onClick={() => onNavigate('report')}>
                Mở Sprint
              </button>
            </div>
          </section>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {(
            [
              { title: 'Task Pack & Git', body: 'Xuất spec, kickoff và tạo nhánh.', icon: Box, onClick: () => onNavigate('workspace') },
              { title: 'Bù Logwork 9h', body: 'Điền phần giờ còn thiếu trong ngày.', icon: ChartNoAxesColumn, onClick: () => onNavigate('daily') },
              { title: 'Ghi chú nhanh Alt+N', body: 'Ghim việc, nhắc giờ, đếm thời gian.', icon: DevNotesIcon, onClick: onOpenNotes },
              { title: 'Copy Standup', body: 'Việc đã xong và commit trong ngày.', icon: DevNotesIcon, onClick: () => void copyStandup() },
            ] as const
          ).map((card) => (
            <button key={card.title} type="button" onClick={card.onClick} className="rounded-[14px] bg-[#f5f5f5] p-4 text-left hover:bg-[#ececec]">
              <span className="flex items-center justify-between gap-2">
                <card.icon size={18} strokeWidth={1.5} className="text-[#52525B]" />
                <ArrowUpRight size={18} strokeWidth={1.5} className="text-[#52525B]" />
              </span>
              <span className="mt-3 block text-[14px] font-medium text-[#111]">{card.title}</span>
              <span className="mt-1 block text-[12.5px] leading-5 text-[#71717a]">{card.body}</span>
            </button>
          ))}
        </div>

        {renderAssistantDropZone('middle')}

        {checklistHidden ? (
          <section className="flex items-center justify-between gap-3 rounded-[14px] bg-[#f5f5f5] px-4 py-2.5">
            <div className="flex items-center gap-2 text-[13px] text-[#52525b]">
              <span>Việc hôm nay & Dev Notes đang ẩn tạm</span>
              <span className="rounded-full bg-[#eaeaea] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[#52525b]">
                {doneCount}/{todayNotes.length}
              </span>
            </div>
            <button type="button" className="btn btn-xs btn-soft" onClick={() => toggleChecklistHidden(false)}>
              Hiện lại
            </button>
          </section>
        ) : (
          <section className="rounded-[14px] bg-[#f5f5f5] p-5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[14px] font-medium text-[#111]">Việc hôm nay & Dev Notes</h2>
              <span className="rounded-full bg-[#eaeaea] px-2 py-0.5 text-[11px] font-medium tabular-nums text-[#52525b]">
                {doneCount}/{todayNotes.length}
              </span>
              <div className="ml-auto flex items-center gap-1.5">
                <button type="button" className="btn btn-xs btn-soft" onClick={onOpenNotes}>
                  + Ghi nhanh
                </button>
                <button
                  type="button"
                  onClick={() => toggleChecklistHidden(true)}
                  aria-label="Ẩn tạm việc hôm nay"
                  title="Ẩn tạm"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[#71717a] hover:bg-[#e5e5e5] hover:text-[#111]"
                >
                  <X size={15} strokeWidth={1.75} />
                </button>
              </div>
            </div>
            <ul className="mt-3 space-y-2">
              {todayNotes.length === 0 ? <li className="text-[12.5px] text-[#71717a]">Chưa có việc cho hôm nay.</li> : null}
              {todayNotes.map((note) => {
                const seconds = liveNoteSeconds(note, now)
                const closed = note.status === 'done' || note.status === 'skipped'
                const expanded = isNoteExpanded(note, closed)
                const primaryBadge = notePrimaryBadge(note, closed)
                const showSecondaryOverdue =
                  !closed && note.overdueDays > 0 && (note.category === 'urgent' || note.category === 'waiting')
                const checkDoneCount = note.checklist.filter((item) => item.done).length
                const hasDetails = Boolean(note.body.trim()) || note.checklist.length > 0 || !closed

                return (
                  <li key={note.id} className="rounded-[10px] bg-white px-3 py-2">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void setNoteStatus(note.id, note.status === 'done' ? 'todo' : 'done')}
                        title={note.status === 'done' ? 'Mở lại việc' : 'Đánh dấu hoàn thành'}
                        className="inline-flex shrink-0 items-center justify-center rounded-full text-[#71717a] hover:text-[#111]"
                      >
                        {note.status === 'done' ? (
                          <CircleCheck size={16} strokeWidth={1.75} className="text-[#22C55E]" />
                        ) : note.status === 'skipped' ? (
                          <Ban size={16} strokeWidth={1.5} className="text-[#A1A1AA]" />
                        ) : (
                          <CircleDashed size={16} strokeWidth={1.5} className="text-[#71717A]" />
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => toggleNoteExpand(note, expanded)}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                      >
                        <span
                          className={`truncate text-[13px] font-medium ${
                            note.status === 'done'
                              ? 'text-[#71717a] line-through'
                              : note.status === 'skipped'
                                ? 'text-[#71717a]'
                                : 'text-[#111]'
                          }`}
                        >
                          {note.title}
                        </span>
                        {!expanded && note.checklist.length > 0 ? (
                          <span className="shrink-0 text-[11px] tabular-nums text-[#71717a]">
                            ({checkDoneCount}/{note.checklist.length})
                          </span>
                        ) : null}
                      </button>

                      {primaryBadge ? <StatusBadge tone={primaryBadge.tone}>{primaryBadge.label}</StatusBadge> : null}
                      {showSecondaryOverdue ? (
                        <StatusBadge tier="neutral" tone="warning">
                          Tồn {note.overdueDays} ngày
                        </StatusBadge>
                      ) : null}
                      {note.linkedIssueKey ? (
                        <StatusBadge tier="neutral" tone="neutral" dot={false}>
                          #{note.linkedIssueKey}
                        </StatusBadge>
                      ) : null}

                      <span className="shrink-0 text-[12px] tabular-nums text-[#71717a]">{formatNoteClock(seconds)}</span>

                      {hasDetails ? (
                        <button
                          type="button"
                          onClick={() => toggleNoteExpand(note, expanded)}
                          aria-label={expanded ? 'Thu gọn chi tiết' : 'Mở rộng chi tiết'}
                          className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[#71717a] hover:bg-[#f4f4f5] hover:text-[#111]"
                        >
                          {expanded ? <ChevronDown size={14} strokeWidth={1.75} /> : <ChevronRight size={14} strokeWidth={1.75} />}
                        </button>
                      ) : null}
                    </div>

                    {expanded ? (
                      <div className="mt-2 space-y-2 border-t border-[#f4f4f5] pl-6 pt-2">
                        {note.body.trim() ? (
                          <p className="line-clamp-2 text-[12.5px] leading-5 text-[#52525b]">{note.body.trim()}</p>
                        ) : null}

                        {note.checklist.length > 0 ? (
                          <ul className="space-y-1">
                            {note.checklist.map((item) => (
                              <li key={item.id}>
                                <label className="inline-flex cursor-pointer items-center gap-2 text-[12.5px] text-[#3f3f46]">
                                  <input
                                    type="checkbox"
                                    checked={item.done}
                                    onChange={() => void toggleChecklistItem(note, item.id)}
                                    className="h-3.5 w-3.5 rounded border-[#d4d4d8]"
                                  />
                                  <span className={item.done ? 'text-[#71717a] line-through' : ''}>{item.text}</span>
                                </label>
                              </li>
                            ))}
                          </ul>
                        ) : null}

                        <div className="flex flex-wrap items-center gap-2">
                          {!closed ? (
                            <button
                              type="button"
                              className="btn btn-xs btn-ghost"
                              onClick={() => void run(() => postNoteTimer(note.id, note.running ? 'pause' : 'start'))}
                            >
                              {note.running ? <Pause size={13} strokeWidth={1.75} /> : <Play size={13} strokeWidth={1.75} />}
                              <span>{note.running ? 'Tạm dừng' : 'Bấm giờ'}</span>
                            </button>
                          ) : null}
                          <div className="ml-auto flex items-center gap-1.5">
                            {!closed ? (
                              <button
                                type="button"
                                className="btn btn-xs btn-ghost"
                                onClick={() => void setNoteStatus(note.id, 'skipped')}
                              >
                                Bỏ qua
                              </button>
                            ) : null}
                            {note.status !== 'done' ? (
                              <button
                                type="button"
                                className="btn btn-xs btn-soft"
                                onClick={() => void setNoteStatus(note.id, 'done')}
                              >
                                Xong
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="btn btn-xs btn-ghost"
                                onClick={() => void setNoteStatus(note.id, 'todo')}
                              >
                                Mở lại
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    ) : null}
                  </li>
                )
              })}
            </ul>
            <form
              className="mt-3"
              onSubmit={(event) => {
                event.preventDefault()
                const input = event.currentTarget.elements.namedItem('quick') as HTMLInputElement
                const text = input.value.trim()
                if (!text) return
                void run(async () => {
                  await createNote({ rawInput: text })
                  input.value = ''
                })
              }}
            >
              <input name="quick" placeholder="Ghi nhanh rồi Enter" className="field" autoComplete="off" />
            </form>
          </section>
        )}

        {banners.length > 0 ? (
          <div className="space-y-2.5">
            {banners.map((banner) => (
              <div
                key={banner.id}
                className="flex flex-wrap items-center gap-3 rounded-[14px] bg-[#f5f5f5] px-4 py-3 sm:flex-nowrap"
              >
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#eaeaea] text-[#111]">
                  <banner.icon size={18} strokeWidth={1.5} />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13.5px] font-medium text-[#111]">{banner.title}</p>
                  <p className="truncate text-[12px] text-[#71717a]">{banner.subtitle}</p>
                </div>
                <button type="button" className="btn btn-soft shrink-0" onClick={banner.onClick}>
                  {banner.ctaLabel}
                </button>
              </div>
            ))}
          </div>
        ) : null}

        {renderAssistantDropZone('bottom')}

        <ActivityHeatmapCard report={activity} loading={activityLoading} onOpenDate={onOpenDailyDate} />
      </div>
    </div>
  )
}
