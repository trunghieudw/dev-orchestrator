import { AlertTriangle, ArrowUpRight, ChartNoAxesColumn, CreditCard, Loader2, Logs, Pencil, Plus, RefreshCw, RotateCcw, Send, Trash2 } from 'lucide-react'
import { DevNotesIcon } from './DevNotesIcon'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  deleteWorklog,
  errorText,
  getDailyHistory,
  getDailyPlan,
  postTaskDirectHandoff,
  submitDailyLogwork,
  undoDailyBatch,
  updateWorklog,
} from '../api/client'
import type {
  AdhocPlanNote,
  CurrentJiraUser,
  DailyDraft,
  DailyExistingWorklog,
  DailyHistoryRun,
  DailyPlan,
  DailySource,
  WorklogAuthor,
} from '../types'
import { formatHoursMinutes, rebalanceDraftSeconds } from '../../../server/src/services/daily-allocate'
import { parseJiraStarted, tryParseDuration } from '../../../server/src/utils/jira-time'
import { dailyBarSegments, dailyBatchStatusTone, dailySourceTone, jiraStatusTone } from '../semantic'
import { AutoConfigDrawer } from './AutoConfigDrawer'
import { ConfirmModal } from './ConfirmModal'
import { DatePicker, DateTimePicker } from './DatePicker'
import { SelectDropdown } from './SelectDropdown'
import { StatusBadge } from './StatusBadge'

type Props = {
  currentUser: CurrentJiraUser | null
  onNotify: (message: string, tone: 'ok' | 'err') => void
  onTodayProgress: (progress: { loggedSeconds: number; targetSeconds: number }) => void
  onOpenTask?: (issueKey: string) => void
  onJiraChanged?: () => void
  seedDate?: string | null
  configSignal?: number
  reloadKey?: number
}

type EditableRow = {
  rowId: string
  issueKey: string
  summary: string
  source: DailySource
  remainingEstimateSeconds: number | null
  timeSpentText: string
  startedLocal: string
  comment: string
  adjustEstimate: 'auto' | 'leave' | 'new'
  newEstimate: string
  enabled: boolean
  warnings: string[]
  url?: string
  sourceNoteId?: string
  issueType?: string | null
  subtask?: boolean
  originalEstimateSeconds?: number | null
  reporterName?: string | null
  recommendedHandoff?: DailyDraft['recommendedHandoff']
  autoEstimateIfMissing?: boolean
  autoHandoff?: boolean
}

const SOURCE_LABEL: Record<DailySource, string> = {
  fixed: 'Cố định',
  timer: 'Timer',
  git: 'Git',
  in_progress: 'Đang làm',
  fallback: 'Dự phòng',
  manual: 'Thủ công',
}

const STATUS_LABEL: Record<DailyHistoryRun['status'], string> = {
  submitted: 'Đã ghi',
  partial: 'Ghi một phần',
  failed: 'Thất bại',
  reverted: 'Đã hoàn tác',
  pending_no_activity: 'Chưa gửi — không có hoạt động',
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

export function todayIso(date = new Date()): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function toDatetimeLocal(value: string): string {
  const date = parseJiraStarted(value)
  if (!date) return value.slice(0, 16)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function sameText(left: string | null | undefined, right: string | null | undefined): boolean {
  return Boolean(left && right && left.toLowerCase() === right.toLowerCase())
}

function isOwnWorklog(author: WorklogAuthor | undefined, user: CurrentJiraUser | null): boolean {
  if (!author) return true
  if (!user) return true
  if (sameText(author.name, user.name) || sameText(author.key, user.name) || sameText(author.emailAddress, user.emailAddress)) return true
  if (!user.name && !user.emailAddress) return sameText(author.displayName, user.displayName)
  return false
}

function formatWhen(value: string | null): string {
  if (!value) return '—'
  const date = parseJiraStarted(value)
  if (!date) return value
  return date.toLocaleString('vi-VN', { hour12: false })
}

function rowFromDraft(entry: DailyDraft, index: number): EditableRow {
  return {
    rowId: `${entry.issueKey}-${index}-${entry.started}`,
    issueKey: entry.issueKey,
    summary: entry.summary,
    source: entry.source,
    remainingEstimateSeconds: entry.remainingEstimateSeconds,
    timeSpentText: formatHoursMinutes(entry.timeSpentSeconds),
    startedLocal: toDatetimeLocal(entry.started),
    comment: entry.comment,
    adjustEstimate: entry.adjustEstimate,
    newEstimate: '',
    enabled: true,
    warnings: entry.warnings,
    url: entry.url,
    sourceNoteId: entry.sourceNoteId,
    issueType: entry.issueType ?? null,
    subtask: entry.subtask ?? false,
    originalEstimateSeconds: entry.originalEstimateSeconds ?? null,
    reporterName: entry.reporterName ?? null,
    recommendedHandoff: entry.recommendedHandoff ?? null,
    autoEstimateIfMissing: entry.originalEstimateSeconds === 0 || entry.originalEstimateSeconds === null,
    autoHandoff: Boolean(entry.recommendedHandoff && entry.autoHandoffDefault !== false),
  }
}

function parsedSeconds(text: string): number | null {
  const parsed = tryParseDuration(text)
  return parsed.ok ? parsed.seconds : null
}

function overEstimate(row: EditableRow, seconds: number | null): boolean {
  if (seconds == null || row.remainingEstimateSeconds == null) return false
  if (row.source === 'fallback') return false
  return seconds > row.remainingEstimateSeconds
}

export function DailyLogworkPage({
  currentUser,
  onNotify,
  onTodayProgress,
  onOpenTask,
  onJiraChanged,
  seedDate = null,
  configSignal = 0,
  reloadKey = 0,
}: Props) {
  const [date, setDate] = useState(() => (seedDate && /^\d{4}-\d{2}-\d{2}$/.test(seedDate) ? seedDate : todayIso()))

  useEffect(() => {
    if (seedDate && /^\d{4}-\d{2}-\d{2}$/.test(seedDate)) setDate(seedDate)
  }, [seedDate])
  const [plan, setPlan] = useState<DailyPlan | null>(null)
  const [rows, setRows] = useState<EditableRow[]>([])
  const [history, setHistory] = useState<DailyHistoryRun[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [manualKey, setManualKey] = useState('')
  const [allowOver, setAllowOver] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [handoffingKey, setHandoffingKey] = useState<string | null>(null)
  const [editingWorklogId, setEditingWorklogId] = useState<string | null>(null)
  const [editTimeSpent, setEditTimeSpent] = useState('')
  const [editStarted, setEditStarted] = useState('')
  const [editComment, setEditComment] = useState('')
  const [editAdjust, setEditAdjust] = useState<'auto' | 'leave' | 'new'>('auto')
  const [editNewEstimate, setEditNewEstimate] = useState('')
  const [savingEdit, setSavingEdit] = useState(false)
  const [undoingId, setUndoingId] = useState<string | null>(null)
  const [configOpen, setConfigOpen] = useState(false)
  const [adhocKeys, setAdhocKeys] = useState<Record<string, string>>({})
  const [confirmState, setConfirmState] = useState<
    | { kind: 'delete_worklog'; entry: DailyExistingWorklog; label: string }
    | { kind: 'undo_batch'; run: DailyHistoryRun }
    | null
  >(null)
  const seenConfig = useRef(0)

  useEffect(() => {
    if (!configSignal || configSignal === seenConfig.current) return
    seenConfig.current = configSignal
    setConfigOpen(true)
  }, [configSignal])

  const loadHistory = useCallback(async () => {
    try {
      setHistory((await getDailyHistory()).runs)
    } catch (loadError) {
      onNotify(errorText(loadError), 'err')
    }
  }, [onNotify])

  const loadPlan = useCallback(
    async (nextDate: string) => {
      setLoading(true)
      setError(null)
      try {
        const data = await getDailyPlan(nextDate)
        setPlan(data)
        setRows(data.draftEntries.map(rowFromDraft))
        if (nextDate === todayIso()) {
          onTodayProgress({ loggedSeconds: data.alreadyLoggedSeconds, targetSeconds: data.targetSeconds })
        }
      } catch (loadError) {
        setPlan(null)
        setRows([])
        setError(errorText(loadError))
      } finally {
        setLoading(false)
      }
    },
    [onTodayProgress],
  )

  useEffect(() => {
    void loadPlan(date)
  }, [date, loadPlan, reloadKey])

  useEffect(() => {
    void loadHistory()
  }, [loadHistory, reloadKey])

  const draftSeconds = useMemo(() => {
    return rows.reduce((total, row) => {
      if (!row.enabled) return total
      return total + (parsedSeconds(row.timeSpentText) ?? 0)
    }, 0)
  }, [rows])

  const enabledInvalid = rows.some((row) => row.enabled && parsedSeconds(row.timeSpentText) == null)
  const target = plan?.targetSeconds ?? 9 * 3600
  const already = plan?.alreadyLoggedSeconds ?? 0
  const gap = target - already - draftSeconds
  const barSegs = dailyBarSegments(already, draftSeconds, target)
  const overTarget = gap < 0
  const loggedMissing = Math.max(0, target - already)
  const dayFull = Boolean(plan) && loggedMissing <= 0
  const canSubmit = Boolean(plan) && !submitting && !enabledInvalid && draftSeconds > 0 && (!overTarget || allowOver)
  const recommendedRowId = useMemo(() => {
    if (rows.length === 0) return null
    const inProgress = rows.filter((row) => row.source === 'in_progress')
    const pool = inProgress.length > 0 ? inProgress : rows
    return pool.reduce((best, row) => ((parsedSeconds(row.timeSpentText) ?? -1) > (parsedSeconds(best.timeSpentText) ?? -1) ? row : best)).rowId
  }, [rows])

  function updateRow(rowId: string, patch: Partial<EditableRow>) {
    setRows((current) => current.map((row) => (row.rowId === rowId ? { ...row, ...patch } : row)))
  }

  function addManual() {
    const key = manualKey.trim().toUpperCase()
    if (!/^[A-Z][A-Z0-9]+-\d+$/.test(key)) {
      onNotify('Mã issue không hợp lệ. Ví dụ: ACME-1042', 'err')
      return
    }
    setRows((current) => [
      ...current,
      {
        rowId: `manual-${key}-${Date.now()}`,
        issueKey: key,
        summary: key,
        source: 'manual',
        remainingEstimateSeconds: null,
        timeSpentText: '15m',
        startedLocal: `${date}T08:00`,
        comment: '',
        adjustEstimate: plan?.config.defaultAdjustEstimate ?? 'auto',
        newEstimate: '',
        enabled: true,
        warnings: [],
      },
    ])
    setManualKey('')
  }

  function pushAdhoc(note: AdhocPlanNote) {
    if (!plan) return
    const preset = note.suggestedIssueKey.trim().toUpperCase()
    const typed = (adhocKeys[note.id] ?? '').trim().toUpperCase()
    const issueKey = /^[A-Z][A-Z0-9]+-\d+$/.test(preset) ? preset : typed
    if (!/^[A-Z][A-Z0-9]+-\d+$/.test(issueKey)) {
      onNotify('Nhập mã issue trước khi đưa vào bản nháp. Ví dụ: ACME-1042', 'err')
      return
    }
    const nextRow: EditableRow = {
      rowId: `adhoc-${note.id}`,
      issueKey,
      summary: note.title,
      source: 'manual',
      remainingEstimateSeconds: null,
      timeSpentText: formatHoursMinutes(note.suggestedSeconds),
      startedLocal: `${date}T08:00`,
      comment: note.suggestedComment,
      adjustEstimate: plan.config.defaultAdjustEstimate,
      newEstimate: '',
      enabled: true,
      warnings: [],
      sourceNoteId: note.id,
    }
    setRows((current) => {
      const index = current.findIndex((row) => row.rowId === nextRow.rowId)
      if (index >= 0) return current.map((row) => (row.rowId === nextRow.rowId ? nextRow : row))
      return [...current, nextRow]
    })
    setPlan((current) => (current ? { ...current, adhocNotes: current.adhocNotes.filter((item) => item.id !== note.id) } : current))
    onNotify('Đã đưa vào bản nháp', 'ok')
  }

  function rebalance() {
    if (!plan) return
    if (plan.targetSeconds - plan.alreadyLoggedSeconds <= 0) {
      onNotify('Đã đủ hoặc vượt mục tiêu, không còn phần thiếu để cân', 'err')
      return
    }
    if (rows.some((row) => row.enabled && parsedSeconds(row.timeSpentText) == null)) {
      onNotify('Có dòng đang bật với thời gian không hợp lệ', 'err')
      return
    }
    const next = rebalanceDraftSeconds({
      targetSeconds: plan.targetSeconds,
      alreadyLoggedSeconds: plan.alreadyLoggedSeconds,
      rows: rows.map((row) => ({ seconds: parsedSeconds(row.timeSpentText) ?? 0, enabled: row.enabled })),
    })
    setRows((current) => current.map((row, index) => (row.enabled ? { ...row, timeSpentText: formatHoursMinutes(next[index] ?? 0) } : row)))
  }

  function removeExisting(entry: DailyExistingWorklog) {
    if (!entry.id) return
    const label = entry.timeSpent || formatHoursMinutes(entry.timeSpentSeconds)
    setConfirmState({ kind: 'delete_worklog', entry, label })
  }

  function startEditExisting(entry: DailyExistingWorklog) {
    if (!entry.id) return
    setEditingWorklogId(entry.id)
    setEditTimeSpent(entry.timeSpent || formatHoursMinutes(entry.timeSpentSeconds))
    setEditStarted(entry.started ? toDatetimeLocal(entry.started) : `${date}T08:00`)
    setEditComment(entry.comment || '')
    setEditAdjust('auto')
    setEditNewEstimate('')
  }

  async function saveEditExisting(entry: DailyExistingWorklog) {
    if (!entry.id) return
    const parsed = tryParseDuration(editTimeSpent)
    if (!parsed.ok) {
      onNotify(parsed.error, 'err')
      return
    }
    if (editAdjust === 'new' && !tryParseDuration(editNewEstimate).ok) {
      onNotify('Cần remaining mới hợp lệ', 'err')
      return
    }
    if (!editStarted) {
      onNotify('Thiếu giờ bắt đầu', 'err')
      return
    }
    setSavingEdit(true)
    try {
      await updateWorklog(entry.issueKey, entry.id, {
        timeSpent: editTimeSpent.trim(),
        started: editStarted,
        comment: editComment,
        adjustEstimate: editAdjust,
        newEstimate: editAdjust === 'new' ? editNewEstimate.trim() : undefined,
      })
      setEditingWorklogId(null)
      onNotify(`Đã cập nhật worklog ${entry.issueKey}`, 'ok')
      await loadPlan(date)
      onJiraChanged?.()
    } catch (saveError) {
      onNotify(errorText(saveError), 'err')
    } finally {
      setSavingEdit(false)
    }
  }

  async function handoffExisting(entry: DailyExistingWorklog) {
    if (!entry.recommendedHandoff || (!entry.needsTransition && !entry.needsAssignToReporter)) return
    setHandoffingKey(entry.issueKey)
    try {
      const res = await postTaskDirectHandoff(entry.issueKey, {
        autoTransition: Boolean(entry.needsTransition),
        assignToReporter: Boolean(entry.needsAssignToReporter),
      })
      if (res.warnings.length > 0) {
        onNotify(res.warnings.join(' · '), 'err')
      } else {
        const parts: string[] = []
        if (res.transition?.ok) parts.push(`chuyển ${res.transition.targetName || entry.recommendedHandoff.targetLabel}`)
        if (res.assigned?.ok) parts.push(`giao ${res.assigned.assignee}`)
        onNotify(parts.length > 0 ? `${entry.issueKey}: đã ${parts.join(' · ')}` : `Đã cập nhật ${entry.issueKey}`, 'ok')
      }
      await loadPlan(date)
      onJiraChanged?.()
    } catch (handoffError) {
      onNotify(errorText(handoffError), 'err')
    } finally {
      setHandoffingKey(null)
    }
  }

  async function confirmRemoveExisting(entry: DailyExistingWorklog) {
    if (!entry.id) return
    setDeletingId(entry.id)
    try {
      await deleteWorklog(entry.issueKey, entry.id)
      onNotify('Đã xóa worklog', 'ok')
      setConfirmState(null)
      await loadPlan(date)
      onJiraChanged?.()
    } catch (removeError) {
      onNotify(errorText(removeError), 'err')
    } finally {
      setDeletingId(null)
    }
  }

  async function submit() {
    if (!plan || !canSubmit) return
    const selected = rows.filter((row) => row.enabled)
    for (const row of selected) {
      if (parsedSeconds(row.timeSpentText) == null) {
        onNotify(`${row.issueKey}: thời gian không hợp lệ`, 'err')
        return
      }
      if (row.adjustEstimate === 'new' && !tryParseDuration(row.newEstimate).ok) {
        onNotify(`${row.issueKey}: cần remaining mới hợp lệ`, 'err')
        return
      }
      if (!row.startedLocal) {
        onNotify(`${row.issueKey}: thiếu giờ bắt đầu`, 'err')
        return
      }
    }
    setSubmitting(true)
    try {
      const run = await submitDailyLogwork({
        date,
        allowOverTarget: allowOver,
        entries: selected.map((row) => ({
          issueKey: row.issueKey,
          timeSpent: row.timeSpentText,
          started: row.startedLocal,
          comment: row.comment,
          adjustEstimate: row.adjustEstimate,
          newEstimate: row.adjustEstimate === 'new' ? row.newEstimate : undefined,
          enabled: true,
          sourceNoteId: row.sourceNoteId,
          autoEstimateIfMissing: Boolean(row.autoEstimateIfMissing),
          autoHandoff: Boolean(row.autoHandoff),
        })),
      })
      const okCount = run.entries.filter((entry) => entry.ok).length
      if (run.status === 'submitted' && !run.warning) {
        onNotify(`Đã ghi ${okCount} worklog`, 'ok')
      } else if (run.status === 'submitted' && run.warning) {
        onNotify(`Đã ghi ${okCount} worklog · Lưu ý: ${run.warning}`, 'err')
      } else {
        onNotify(`Ghi ${okCount}/${run.entries.length}. ${run.warning ?? ''}`.trim(), run.status === 'failed' ? 'err' : 'err')
      }
      await Promise.all([loadPlan(date), loadHistory()])
      onJiraChanged?.()
    } catch (submitError) {
      onNotify(errorText(submitError), 'err')
    } finally {
      setSubmitting(false)
    }
  }

  function undo(run: DailyHistoryRun) {
    setConfirmState({ kind: 'undo_batch', run })
  }

  async function confirmUndo(run: DailyHistoryRun) {
    setUndoingId(run.runId)
    try {
      const updated = await undoDailyBatch(run.runId)
      onNotify(updated.status === 'reverted' ? 'Đã hoàn tác batch' : 'Hoàn tác một phần — xem lỗi từng dòng', updated.status === 'reverted' ? 'ok' : 'err')
      setConfirmState(null)
      await Promise.all([loadPlan(date), loadHistory()])
      onJiraChanged?.()
    } catch (undoError) {
      onNotify(errorText(undoError), 'err')
    } finally {
      setUndoingId(null)
    }
  }

  return (
    <div className="fill-view">
      <div className="scroll-stable min-h-0 flex-1 overflow-y-auto">
        <div className="frame flex flex-col gap-4 px-4 py-4">
          <section className="panel p-4">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="section-title mr-auto flex items-center gap-2">
                <ChartNoAxesColumn size={18} strokeWidth={1.5} className="text-[#52525B]" />
                Daily Logwork
              </h1>
              <div className="flex items-center gap-1.5 text-[12px] font-medium text-[#52525B]">
                <span>Ngày</span>
                <DatePicker value={date} onChange={setDate} variant="pill" ariaLabel="Chọn ngày logwork" />
              </div>
              <button type="button" onClick={() => void loadPlan(date)} disabled={loading} className="btn">
                {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw size={16} strokeWidth={1.5} />}
                Quét lại Git + Jira
              </button>
              <button type="button" onClick={() => setConfigOpen(true)} className="btn">
                <CreditCard size={16} strokeWidth={1.5} />
                Cấu hình Auto
              </button>
            </div>
            <div className="mt-4">
              {plan ? (
                <div className="flex flex-wrap items-center gap-2.5">
                  <p className="display nums text-[#111]">
                    {dayFull ? `Đủ ${formatHoursMinutes(target)}` : `Còn thiếu ${formatHoursMinutes(loggedMissing)}`}
                  </p>
                  {overTarget ? (
                    <StatusBadge tone="warning">OT +{formatHoursMinutes(-gap)}</StatusBadge>
                  ) : dayFull ? (
                    <StatusBadge tone="success">Đủ mục tiêu</StatusBadge>
                  ) : null}
                </div>
              ) : null}
              <div className={`meter ${plan ? 'mt-3' : ''}`} title={`Đã log ${formatHoursMinutes(already)} · Đề xuất ${formatHoursMinutes(draftSeconds)} · Mục tiêu ${formatHoursMinutes(target)}`}>
                {barSegs.loggedPct > 0 ? (
                  <span className={barSegs.loggedTone === 'ok' ? 'fill-ok' : 'fill-progress'} style={{ width: `${barSegs.loggedPct}%` }} />
                ) : null}
                {barSegs.draftPct > 0 ? (
                  <span className="progress-draft-striped" style={{ width: `${barSegs.draftPct}%` }} />
                ) : null}
                {barSegs.otPct > 0 ? (
                  <span className="fill-warn" style={{ width: `${barSegs.otPct}%` }} />
                ) : null}
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-3 meta">
                <span className="inline-flex items-center gap-1.5">
                  <span className={`dot ${dayFull ? 'dot-ok' : 'dot-progress'}`} /> Đã log {formatHoursMinutes(already)}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block h-2 w-3 rounded-full progress-draft-striped border border-[#93c5fd]" /> Đề xuất {formatHoursMinutes(draftSeconds)}
                </span>
                <span className="nums">Mục tiêu {formatHoursMinutes(target)}</span>
                {plan && overTarget ? (
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-warn nums">
                    <span className="dot dot-warn" /> Vượt mục tiêu (OT) +{formatHoursMinutes(-gap)}
                  </span>
                ) : null}
              </div>
            </div>
            {error ? <p className="mt-3 text-[13px] text-bad">{error}</p> : null}
            {plan?.warnings.length ? (
              <ul className="mt-3 space-y-1 text-xs text-warn">
                {plan.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            ) : null}
          </section>

          <section className="panel p-4">
            <h2 className="section-title">A. Worklog đã có trên Jira</h2>
            {loading ? <p className="meta mt-2">Đang đọc Jira...</p> : null}
            {!loading && (plan?.existingWorklogs.length ?? 0) === 0 ? <p className="meta mt-2">Chưa có worklog của bạn trong ngày này.</p> : null}
            <ul className="mt-3 space-y-2">
              {(() => {
                const seenHandoffKeys = new Set<string>()
                return (plan?.existingWorklogs ?? []).map((entry) => {
                  const own = isOwnWorklog(entry.author, currentUser)
                  const editing = Boolean(entry.id && editingWorklogId === entry.id)
                  const canonKey = entry.issueKey.trim().toUpperCase()
                  const firstForIssue = !seenHandoffKeys.has(canonKey)
                  seenHandoffKeys.add(canonKey)
                  const canQuickHandoff = Boolean(
                    firstForIssue && entry.recommendedHandoff && (entry.needsTransition || entry.needsAssignToReporter),
                  )
                const handoffLabel = entry.recommendedHandoff
                  ? entry.needsTransition && entry.needsAssignToReporter
                    ? `Chuyển ${entry.recommendedHandoff.targetLabel} · Giao ${entry.reporterName || 'người tạo'}`
                    : entry.needsTransition
                      ? `Chuyển ${entry.recommendedHandoff.targetLabel}`
                      : `Giao ${entry.reporterName || 'người tạo'}`
                  : ''
                return (
                  <li key={`${entry.issueKey}-${entry.id}`} className="border-t border-[var(--line)] py-2">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          {entry.url ? (
                            <a href={entry.url} target="_blank" rel="noreferrer" className="key link shrink-0" title={entry.issueKey}>
                              {entry.issueKey}
                            </a>
                          ) : (
                            <span className="key shrink-0" title={entry.issueKey}>{entry.issueKey}</span>
                          )}
                          {entry.statusName ? (
                            <StatusBadge tone={jiraStatusTone(entry.statusName, entry.statusCategory ?? null)}>
                              {entry.statusName}
                            </StatusBadge>
                          ) : null}
                          <span className="min-w-0 truncate text-[13px]" title={entry.summary}>{entry.summary}</span>
                        </div>
                        <div className="meta mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span>{entry.authorDisplayName || entry.author?.displayName || 'Bạn'} · {formatWhen(entry.started)}</span>
                          {entry.assigneeName ? <span>· Đang giao: {entry.assigneeName}</span> : null}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        {canQuickHandoff ? (
                          <button
                            type="button"
                            disabled={handoffingKey === entry.issueKey}
                            onClick={() => void handoffExisting(entry)}
                            className="btn btn-xs btn-soft"
                            title="Cập nhật trạng thái / bàn giao trên Jira mà không cần ghi thêm worklog"
                          >
                            {handoffingKey === entry.issueKey ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Send size={12} strokeWidth={1.5} />
                            )}
                            <span>{handoffLabel}</span>
                          </button>
                        ) : null}
                        {onOpenTask ? (
                          <button
                            type="button"
                            onClick={() => onOpenTask(entry.issueKey)}
                            className="btn btn-xs btn-ghost"
                            title="Mở tab Logwork & Bàn giao để đổi người kiểm hoặc thêm phiếu QA"
                          >
                            <span>Đổi người kiểm / Chi tiết</span>
                            <ArrowUpRight size={12} strokeWidth={1.5} />
                          </button>
                        ) : null}
                        <span className="px-1 font-mono text-xs nums">{entry.timeSpent || formatHoursMinutes(entry.timeSpentSeconds)}</span>
                        {own && entry.id && !editing ? (
                          <button
                            type="button"
                            onClick={() => startEditExisting(entry)}
                            className="icon-btn icon-btn-sm"
                            title="Sửa worklog của bạn"
                          >
                            <Pencil className="h-3.5 w-3.5" strokeWidth={1.5} />
                          </button>
                        ) : null}
                        {own && entry.id ? (
                          <button
                            type="button"
                            disabled={deletingId === entry.id || savingEdit}
                            onClick={() => void removeExisting(entry)}
                            className="icon-btn icon-btn-sm icon-btn-bad"
                            title="Xóa worklog của bạn"
                          >
                            {deletingId === entry.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                          </button>
                        ) : null}
                      </div>
                    </div>
                    {editing ? (
                      <div className="inset mt-2 space-y-2 p-2.5">
                        <div className="grid gap-2 md:grid-cols-4">
                          <label className="label">
                            Thời lượng
                            <input
                              value={editTimeSpent}
                              onChange={(event) => setEditTimeSpent(event.target.value)}
                              placeholder="1h 30m"
                              className="field mt-1 font-mono"
                            />
                          </label>
                          <div className="label">
                            Bắt đầu
                            <DateTimePicker
                              value={editStarted}
                              onChange={setEditStarted}
                              ariaLabel={`Giờ bắt đầu ${entry.issueKey}`}
                              className="mt-1"
                            />
                          </div>
                          <div className="label">
                            Remaining
                            <SelectDropdown
                              value={editAdjust}
                              onChange={(val) => setEditAdjust(val as 'auto' | 'leave' | 'new')}
                              variant="field"
                              ariaLabel="Cách trừ remaining"
                              className="mt-1"
                              options={[
                                { value: 'auto', label: 'auto — tự trừ' },
                                { value: 'leave', label: 'leave — giữ nguyên' },
                                { value: 'new', label: 'new — đặt mới' },
                              ]}
                            />
                          </div>
                          {editAdjust === 'new' ? (
                            <label className="label">
                              Remaining mới
                              <input
                                value={editNewEstimate}
                                onChange={(event) => setEditNewEstimate(event.target.value)}
                                placeholder="2h"
                                className="field mt-1 font-mono"
                              />
                            </label>
                          ) : null}
                        </div>
                        <label className="label">
                          Mô tả
                          <textarea
                            value={editComment}
                            onChange={(event) => setEditComment(event.target.value)}
                            rows={2}
                            className="field mt-1 font-normal"
                          />
                        </label>
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            disabled={savingEdit}
                            onClick={() => setEditingWorklogId(null)}
                            className="btn btn-xs btn-ghost"
                          >
                            Hủy
                          </button>
                          <button
                            type="button"
                            disabled={savingEdit}
                            onClick={() => void saveEditExisting(entry)}
                            className="btn btn-xs btn-primary"
                          >
                            {savingEdit ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                            <span>Lưu thay đổi</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p className="mt-1 whitespace-pre-wrap text-xs text-[var(--muted)]" title={entry.comment || undefined}>{entry.comment || '—'}</p>
                    )}
                  </li>
                )
                })
              })()}
            </ul>
          </section>

          {plan ? (
            <section className="panel p-4">
              <h2 className="section-title flex items-center gap-2">
                <DevNotesIcon size={18} strokeWidth={1.5} className="text-[#52525B]" />
                Ghi chú chưa đưa vào 9h
              </h2>
              <p className="meta mt-1">Đưa vào bản nháp, rồi bấm Log phần thiếu. Ghi chú chỉ được đánh dấu đã log khi Jira nhận worklog.</p>
              {plan.adhocNotes.length === 0 ? <p className="meta mt-2">Không có việc lẻ chưa ghi.</p> : null}
              <ul className="mt-2">
                {plan.adhocNotes.map((note) => {
                  const preset = note.suggestedIssueKey.trim().toUpperCase()
                  const needsKey = !/^[A-Z][A-Z0-9]+-\d+$/.test(preset)
                  return (
                    <li key={note.id} className="flex flex-wrap items-center gap-2 border-t border-[var(--line)] py-2">
                      <span className="min-w-0 flex-1 truncate text-[13px]" title={note.title}>{note.title}</span>
                      {needsKey ? null : <span className="key">{preset}</span>}
                      <span className="text-xs tabular-nums">{formatHoursMinutes(note.suggestedSeconds)}</span>
                      {needsKey ? (
                        <input
                          value={adhocKeys[note.id] ?? ''}
                          onChange={(event) => setAdhocKeys((current) => ({ ...current, [note.id]: event.target.value.toUpperCase() }))}
                          placeholder="ACME-1042"
                          className="field w-28 font-mono uppercase"
                        />
                      ) : null}
                      <button type="button" className="btn btn-xs" onClick={() => pushAdhoc(note)}>
                        + Đưa vào bản nháp 9h
                      </button>
                    </li>
                  )
                })}
              </ul>
            </section>
          ) : null}

          <section className="panel p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="section-title">B. Đề xuất log thêm</h2>
              <button type="button" onClick={rebalance} className="btn">
                Tự cân lại cho tròn 9h
              </button>
            </div>
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <label className="label">
                Thêm tay
                <input
                  value={manualKey}
                  onChange={(event) => setManualKey(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') addManual()
                  }}
                  placeholder="ACME-1042"
                  className="field mt-1 w-36 font-mono uppercase"
                />
              </label>
              <button type="button" onClick={addManual} className="btn">
                <Plus className="h-3.5 w-3.5" />
                Thêm
              </button>
            </div>
            {rows.length === 0 && !loading ? <p className="meta mt-3">Không có dòng đề xuất. Ngày đã đủ giờ, hoặc chưa có nguồn để điền.</p> : null}
            <ul className="mt-3 space-y-3">
              {rows.map((row) => {
                const seconds = parsedSeconds(row.timeSpentText)
                const over = overEstimate(row, seconds)
                const durationError = row.timeSpentText.trim() && seconds == null ? 'Thời gian không hợp lệ' : null
                return (
                  <li key={row.rowId} className="inset p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <input type="checkbox" checked={row.enabled} onChange={(event) => updateRow(row.rowId, { enabled: event.target.checked })} />
                      {row.url ? (
                        <a href={row.url} target="_blank" rel="noreferrer" className="key link" title={row.issueKey}>
                          {row.issueKey}
                        </a>
                      ) : (
                        <span className="key" title={row.issueKey}>{row.issueKey}</span>
                      )}
                      <StatusBadge tier="neutral" tone={dailySourceTone(row.source)}>
                        {SOURCE_LABEL[row.source]}
                      </StatusBadge>
                      {row.rowId === recommendedRowId ? (
                        <StatusBadge tier="neutral" tone="info" dot={false}>
                          Nên log
                        </StatusBadge>
                      ) : null}
                      <span className="min-w-0 truncate text-xs text-[var(--muted)]" title={row.summary}>{row.summary}</span>
                      {over ? (
                        <StatusBadge tone="danger" icon={<AlertTriangle className="h-3 w-3 shrink-0" />}>
                          Vượt remaining {formatHoursMinutes(row.remainingEstimateSeconds ?? 0)}
                        </StatusBadge>
                      ) : null}
                    </div>
                    <div className="mt-2 grid gap-2 md:grid-cols-4">
                      <label className="label">
                        Thời lượng
                        <input
                          value={row.timeSpentText}
                          onChange={(event) => updateRow(row.rowId, { timeSpentText: event.target.value })}
                          placeholder="1h 30m"
                          className="field mt-1 font-mono"
                        />
                        {durationError ? <span className="mt-1 block text-bad">{durationError}</span> : null}
                      </label>
                      <div className="label">
                        Bắt đầu
                        <DateTimePicker
                          value={row.startedLocal}
                          onChange={(next) => updateRow(row.rowId, { startedLocal: next })}
                          ariaLabel={`Giờ bắt đầu ${row.issueKey}`}
                          className="mt-1"
                        />
                      </div>
                      <div className="label">
                        Remaining
                        <SelectDropdown
                          value={row.adjustEstimate}
                          onChange={(val) => updateRow(row.rowId, { adjustEstimate: val as EditableRow['adjustEstimate'] })}
                          variant="field"
                          ariaLabel={`Remaining ${row.issueKey}`}
                          className="mt-1"
                          options={[
                            { value: 'auto', label: 'auto — tự trừ' },
                            { value: 'leave', label: 'leave — giữ nguyên' },
                            { value: 'new', label: 'new — đặt mới' },
                          ]}
                        />
                      </div>
                      {row.adjustEstimate === 'new' ? (
                        <label className="label">
                          Remaining mới
                          <input
                            value={row.newEstimate}
                            onChange={(event) => updateRow(row.rowId, { newEstimate: event.target.value })}
                            placeholder="2h"
                            className="field mt-1 font-mono"
                          />
                        </label>
                      ) : (
                        <div className="meta md:pt-5">
                          {row.remainingEstimateSeconds == null ? 'Không rõ estimate' : `Còn ${formatHoursMinutes(row.remainingEstimateSeconds)}`}
                        </div>
                      )}
                    </div>
                    <label className="label mt-2">
                      Mô tả
                      <textarea
                        value={row.comment}
                        onChange={(event) => updateRow(row.rowId, { comment: event.target.value })}
                        rows={2}
                        className="field mt-1 font-normal"
                      />
                    </label>
                    {(row.originalEstimateSeconds === 0 || row.originalEstimateSeconds === null) || row.recommendedHandoff ? (
                      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--muted)]">
                        {row.originalEstimateSeconds === 0 || row.originalEstimateSeconds === null ? (
                          <label className="check">
                            <input
                              type="checkbox"
                              checked={Boolean(row.autoEstimateIfMissing)}
                              onChange={(event) => updateRow(row.rowId, { autoEstimateIfMissing: event.target.checked })}
                            />
                            Auto est = giờ log (task chưa có est)
                          </label>
                        ) : null}
                        {row.recommendedHandoff ? (
                          <label className="check">
                            <input
                              type="checkbox"
                              checked={Boolean(row.autoHandoff)}
                              onChange={(event) => updateRow(row.rowId, { autoHandoff: event.target.checked })}
                            />
                            {row.recommendedHandoff.kind === 'done'
                              ? `Auto chuyển ${row.recommendedHandoff.targetLabel} (Sub-task)`
                              : `Auto chuyển ${row.recommendedHandoff.targetLabel} + giao ${row.reporterName || 'người tạo'}`}
                          </label>
                        ) : null}
                      </div>
                    ) : null}
                    {row.warnings.length > 0 ? <p className="mt-1 text-[11px] text-warn">{row.warnings.join(' · ')}</p> : null}
                  </li>
                )
              })}
            </ul>
          </section>

          <section className="panel p-4">
            <h2 className="section-title flex items-center gap-2">
              <Logs size={18} strokeWidth={1.5} className="text-[#52525B]" />
              Batch gần đây
            </h2>
            {history.length === 0 ? <p className="meta mt-2">Chưa có batch.</p> : null}
            <ul className="mt-3 space-y-2">
              {history.slice(0, 8).map((run) => {
                const canUndo = run.entries.some((entry) => entry.ok && entry.worklogId && !entry.reverted)
                return (
                  <li key={run.runId} className="border-t border-[var(--line)] py-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-medium nums">{run.date}</span>
                        <span className="text-[var(--muted)]">· {run.mode === 'manual' ? 'Thủ công' : run.mode === 'auto_submit' ? 'Tự ghi' : 'Chỉ nhắc'}</span>
                        <span className="text-[var(--muted)]">· {new Date(run.executedAt).toLocaleString('vi-VN', { hour12: false })}</span>
                        <StatusBadge tone={dailyBatchStatusTone(run.status)}>
                          {STATUS_LABEL[run.status]}
                        </StatusBadge>
                      </div>
                      {canUndo ? (
                        <button type="button" disabled={undoingId === run.runId} onClick={() => void undo(run)} className="btn btn-xs">
                          {undoingId === run.runId ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCcw className="h-3 w-3" />}
                          Hoàn tác batch
                        </button>
                      ) : null}
                    </div>
                    {run.warning ? <p className="mt-1 text-[11px] text-warn">{run.warning}</p> : null}
                    <ul className="mt-1 space-y-0.5 text-[11px] text-[var(--muted)]">
                      {run.entries.map((entry, index) => (
                        <li key={`${run.runId}-${entry.issueKey}-${index}`}>
                          <span className="font-mono">{entry.issueKey}</span> · {formatHoursMinutes(entry.timeSpentSeconds)}
                          {entry.reverted ? ' · đã xóa' : entry.ok ? ' · ok' : ''}
                          {entry.error ? ` · ${entry.error}` : ''}
                        </li>
                      ))}
                    </ul>
                  </li>
                )
              })}
            </ul>
          </section>
        </div>
      </div>

      <footer className="action-bar">
        <div className="frame flex flex-wrap items-center gap-3 px-4 py-2">
          <label className="check text-xs">
            <input type="checkbox" checked={allowOver} onChange={(event) => setAllowOver(event.target.checked)} />
            Cho phép vượt {formatHoursMinutes(target)} (OT)
          </label>
          {overTarget && !allowOver ? <span className="text-xs text-warn">Bật OT để ghi vượt mục tiêu.</span> : null}
          {plan && dayFull ? <span className="ml-auto text-[13px] text-ok">Ngày này đã đủ giờ.</span> : null}
          {plan && !dayFull ? (
            <button type="button" disabled={!canSubmit} onClick={() => void submit()} className="btn btn-primary ml-auto">
              {submitting ? 'Đang ghi...' : 'Log phần thiếu'}
            </button>
          ) : null}
          {plan && dayFull && allowOver && draftSeconds > 0 ? (
            <button type="button" disabled={!canSubmit} onClick={() => void submit()} className="btn">
              {submitting ? 'Đang ghi...' : 'Log phần thiếu'}
            </button>
          ) : null}
        </div>
      </footer>

      {configOpen ? (
        <AutoConfigDrawer
          onClose={() => setConfigOpen(false)}
          onSaved={() => {
            setConfigOpen(false)
            void loadPlan(date)
          }}
          onNotify={onNotify}
        />
      ) : null}

      <ConfirmModal
        open={Boolean(confirmState)}
        title={confirmState?.kind === 'undo_batch' ? 'Hoàn tác batch' : 'Xóa worklog'}
        message={
          confirmState?.kind === 'undo_batch'
            ? 'Hoàn tác batch này? Các worklog đã ghi trong batch sẽ bị xóa trên Jira.'
            : confirmState
              ? `Xóa worklog ${confirmState.label} của bạn?`
              : ''
        }
        confirmLabel={confirmState?.kind === 'undo_batch' ? 'Hoàn tác' : 'Xóa'}
        busy={Boolean(deletingId || undoingId)}
        onCancel={() => setConfirmState(null)}
        onConfirm={() => {
          if (!confirmState) return
          if (confirmState.kind === 'delete_worklog') void confirmRemoveExisting(confirmState.entry)
          else void confirmUndo(confirmState.run)
        }}
      />
    </div>
  )
}
