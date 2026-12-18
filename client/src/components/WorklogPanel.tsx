import { AlertTriangle, AudioLines, Check, ClipboardCheck, Copy, ExternalLink, GitCompareArrows, ListTree, Loader2, Logs, Pause, Pencil, Play, RotateCcw, Search, Send, Trash2, UserCheck, X } from 'lucide-react'
import { DevNotesIcon } from './DevNotesIcon'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNotesContext } from '../contexts/NotesContext'
import {
  checkGitConflicts,
  createWorklog,
  deleteWorklog,
  errorText,
  getTaskCommits,
  getTaskQaHandoff,
  getWorklogView,
  postTaskDirectHandoff,
  postTimer,
  searchAssignableUsers,
  updateWorklog,
} from '../api/client'
import type { AssigneeTarget, ConflictCheckResponse, CurrentJiraUser, IssueHandoffMeta, JiraTransition, QaHandoffReport, TimeTracking, TimerView, WorklogAuthor, WorklogEntry } from '../types'
import { buildSuggestedComment } from '../../../server/src/utils/commit-comment'
import { resolvePostWorklogRule, sameJiraUser, shouldAutoSetEstimate } from '../../../server/src/utils/handoff-rules'
import { formatSecondsToDuration, parseJiraStarted, roundUpToQuarterSeconds, tryParseDuration } from '../../../server/src/utils/jira-time'
import { estimateBarTone, issueTypeMeta, jiraStatusTone, type EstimateBarTone } from '../semantic'
import { toSafeHttpUrl } from '../utils/safe-url'
import { conflictStatusBadgeMeta } from './ConflictCheckModal'
import { ConfirmModal } from './ConfirmModal'
import { DateTimePicker } from './DatePicker'
import { SelectDropdown } from './SelectDropdown'
import { StatusBadge } from './StatusBadge'

type CommitChoice = {
  hash: string
  date: string
  subject: string
  selected: boolean
}

type RepoChoice = {
  repoId: string
  repoName: string
  branch: string | null
  via: 'branch' | 'grep' | 'none'
  error: string | null
  baseBranch?: string
  commits: CommitChoice[]
}

type Props = {
  taskKey: string
  summary: string
  issueUrl: string
  issueType?: string
  subtask?: boolean
  currentUser: CurrentJiraUser | null
  timer: TimerView | null
  onNotify: (message: string, tone: 'ok' | 'err') => void
  onTimersChange: () => void
  onLogged: () => void
  onConflictChecked?: (result: ConflictCheckResponse) => void
  onOpenConflictModal?: () => void
  onOpenBreakdown?: () => void
  injectedNote?: { issueKey: string; text: string; target: 'worklog' | 'qa'; nonce: number } | null
  submitPrimary?: boolean
}

const PRESETS = ['30m', '1h', '2h', '4h'] as const

const ESTIMATE_FILL_CLASS: Record<EstimateBarTone, string> = {
  danger: 'fill-bad',
  warning: 'fill-warn',
  info: 'fill-progress',
  neutral: 'fill-muted',
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function toDatetimeLocal(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function formatClock(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds))
  const hours = Math.floor(whole / 3600)
  const minutes = Math.floor((whole % 3600) / 60)
  const secs = whole % 60
  if (hours > 0) return `${hours}:${pad(minutes)}:${pad(secs)}`
  return `${pad(minutes)}:${pad(secs)}`
}

function formatWorklogWhen(value: string | null): string {
  if (!value) return '—'
  const normalized = value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')
  const date = new Date(normalized)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString('vi-VN', { hour12: false })
}

function liveSeconds(timer: TimerView | null, now: number): number {
  if (!timer) return 0
  if (!timer.runningSince) return timer.elapsedSeconds
  return Math.max(0, timer.elapsedSeconds + (now - timer.runningSince) / 1000)
}

function sameText(left: string | null | undefined, right: string | null | undefined): boolean {
  return Boolean(left && right && left.toLowerCase() === right.toLowerCase())
}

function isOwnWorklog(author: WorklogAuthor, user: CurrentJiraUser | null): boolean {
  if (!user) return false
  if (sameText(author.name, user.name) || sameText(author.key, user.name) || sameText(author.emailAddress, user.emailAddress)) return true
  if (!user.name && !user.emailAddress) return sameText(author.displayName, user.displayName)
  return false
}

function durationLabel(entry: WorklogEntry): string {
  if (entry.timeSpent) return entry.timeSpent
  return formatSecondsToDuration(entry.timeSpentSeconds)
}

function showEstimate(text: string | null, seconds: number | null): string {
  if (text) return text
  if (seconds == null) return '—'
  if (seconds <= 0) return '0m'
  return formatSecondsToDuration(seconds)
}

function toDatetimeLocalFromJira(value: string | null): string {
  if (!value) return toDatetimeLocal(new Date())
  const date = parseJiraStarted(value)
  if (!date) return toDatetimeLocal(new Date())
  return toDatetimeLocal(date)
}

function userDisplayLabel(user: WorklogAuthor | null | undefined): string {
  if (!user) return ''
  return user.displayName || user.name || user.emailAddress || user.accountId || ''
}

function userIdentityKey(user: WorklogAuthor): string {
  return (user.accountId || user.name || user.key || user.emailAddress || user.displayName || '').toLowerCase()
}

function toAssigneeTarget(user: WorklogAuthor): AssigneeTarget {
  return {
    name: user.name ?? null,
    accountId: user.accountId ?? null,
    displayName: user.displayName || user.name || user.accountId || null,
  }
}

export function WorklogPanel({ taskKey, summary, issueUrl, issueType, subtask, currentUser, timer, onNotify, onTimersChange, onLogged, onConflictChecked, onOpenConflictModal, onOpenBreakdown, injectedNote, submitPrimary = true }: Props) {
  const { activeNotes } = useNotesContext()
  const taskNotes = useMemo(
    () => activeNotes.filter((n) => n.linkedIssueKey === taskKey && n.status !== 'done'),
    [activeNotes, taskKey],
  )
  const consumedInjectRef = useRef<number>(0)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [tracking, setTracking] = useState<TimeTracking | null>(null)
  const [worklogs, setWorklogs] = useState<WorklogEntry[]>([])
  const [transitions, setTransitions] = useState<JiraTransition[]>([])
  const [transitionError, setTransitionError] = useState<string | null>(null)
  const [timeSpent, setTimeSpent] = useState('')
  const [started, setStarted] = useState(() => toDatetimeLocal(new Date()))
  const [adjustEstimate, setAdjustEstimate] = useState<'auto' | 'leave' | 'new'>('auto')
  const [newEstimate, setNewEstimate] = useState('')
  const [comment, setComment] = useState('')
  const [doTransition, setDoTransition] = useState(false)
  const [transitionTouched, setTransitionTouched] = useState(false)
  const [transitionId, setTransitionId] = useState('')
  const [issueMeta, setIssueMeta] = useState<IssueHandoffMeta | null>(null)
  const [autoEstimateIfMissing, setAutoEstimateIfMissing] = useState(false)
  const [doAssign, setDoAssign] = useState(false)
  const [assignTouched, setAssignTouched] = useState(false)
  const [assignMode, setAssignMode] = useState<'reporter' | 'custom'>('reporter')
  const [assigneeQuery, setAssigneeQuery] = useState('')
  const [assignableUsers, setAssignableUsers] = useState<WorklogAuthor[]>([])
  const [assignableLoading, setAssignableLoading] = useState(false)
  const [selectedAssignee, setSelectedAssignee] = useState<WorklogAuthor | null>(null)
  const [doQa, setDoQa] = useState(false)
  const [qaBody, setQaBody] = useState('')
  const [resetAfter, setResetAfter] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [timerBusy, setTimerBusy] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [pendingDelete, setPendingDelete] = useState<WorklogEntry | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editTimeSpent, setEditTimeSpent] = useState('')
  const [editStarted, setEditStarted] = useState('')
  const [editComment, setEditComment] = useState('')
  const [editAdjust, setEditAdjust] = useState<'auto' | 'leave' | 'new'>('auto')
  const [editNewEstimate, setEditNewEstimate] = useState('')
  const [savingEdit, setSavingEdit] = useState(false)
  const [commitsLoading, setCommitsLoading] = useState(false)
  const [commitRepos, setCommitRepos] = useState<RepoChoice[]>([])
  const [qaLoading, setQaLoading] = useState(false)
  const [qaHandoff, setQaHandoff] = useState<QaHandoffReport | null>(null)
  const [includeApiSnippets, setIncludeApiSnippets] = useState(false)
  const [conflictLoading, setConflictLoading] = useState(false)
  const [conflictResult, setConflictResult] = useState<ConflictCheckResponse | null>(null)
  const [handoffSending, setHandoffSending] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!injectedNote || injectedNote.issueKey !== taskKey) return
    if (consumedInjectRef.current === injectedNote.nonce) return
    consumedInjectRef.current = injectedNote.nonce
    const chunk = injectedNote.text.trim()
    if (!chunk) return
    if (injectedNote.target === 'qa') {
      setDoQa(true)
      setQaBody((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${chunk}` : chunk))
      onNotify(`Đã chèn ghi chú vào Phiếu QA của ${taskKey}`, 'ok')
    } else {
      setComment((prev) => (prev.trim() ? `${prev.trimEnd()}\n${chunk}` : chunk))
      onNotify(`Đã chèn ghi chú vào Mô tả Worklog của ${taskKey}`, 'ok')
    }
  }, [injectedNote, onNotify, taskKey])

  const loadView = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const data = await getWorklogView(taskKey)
      setTracking(data.timetracking)
      setWorklogs(data.worklogs)
      setTransitions(data.transitions)
      setTransitionError(data.transitionError)
      setIssueMeta(data.issueMeta ?? null)
      setAutoEstimateIfMissing(shouldAutoSetEstimate(data.timetracking.originalEstimateSeconds))
      const rule = resolvePostWorklogRule({
        issueType: data.issueMeta?.issueType,
        subtask: data.issueMeta?.subtask,
        transitions: data.transitions.map((item) => ({
          id: item.id,
          name: item.name,
          toName: item.toName ?? item.name,
          toCategory: item.toCategory ?? 'unknown',
        })),
      })
      const hasReporter = Boolean(data.issueMeta?.reporter && (data.issueMeta.reporter.name || data.issueMeta.reporter.accountId))
      const alreadyWithReporter = hasReporter && sameJiraUser(data.issueMeta?.assignee, data.issueMeta?.reporter)
      if (!assignTouched) {
        if (rule.assignToReporter && hasReporter && !alreadyWithReporter) {
          setAssignMode('reporter')
          setDoAssign(true)
        } else if (!hasReporter) {
          setAssignMode('custom')
          setDoAssign(false)
        } else {
          setDoAssign(false)
        }
      }
      setTransitionId((current) => {
        if (current && data.transitions.some((item) => item.id === current)) return current
        return rule.transitionId ?? data.transitions[0]?.id ?? ''
      })
    } catch (error) {
      setLoadError(errorText(error))
    } finally {
      setLoading(false)
    }
  }, [assignTouched, taskKey])

  useEffect(() => {
    void loadView()
  }, [loadView])

  useEffect(() => {
    if (!doAssign || assignMode !== 'custom') return
    let cancelled = false
    setAssignableLoading(true)
    const timerId = window.setTimeout(() => {
      void searchAssignableUsers(taskKey, assigneeQuery)
        .then((res) => {
          if (!cancelled) setAssignableUsers(res.users)
        })
        .catch(() => {
          if (!cancelled) setAssignableUsers([])
        })
        .finally(() => {
          if (!cancelled) setAssignableLoading(false)
        })
    }, assigneeQuery.trim() ? 220 : 0)
    return () => {
      cancelled = true
      window.clearTimeout(timerId)
    }
  }, [assignMode, assigneeQuery, doAssign, taskKey])

  useEffect(() => {
    if (!timer?.runningSince) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [timer?.runningSince])

  const elapsed = liveSeconds(timer, now)
  const roundedLabel = formatSecondsToDuration(roundUpToQuarterSeconds(elapsed))
  const duration = useMemo(() => (timeSpent.trim() ? tryParseDuration(timeSpent) : null), [timeSpent])
  const newEstimateParsed = adjustEstimate === 'new' && newEstimate.trim() ? tryParseDuration(newEstimate) : null
  const remainingAvailable = Boolean(tracking?.remainingEstimate) || (tracking?.remainingEstimateSeconds ?? 0) > 0
  const originalSeconds = tracking?.originalEstimateSeconds ?? 0
  const spentSeconds = tracking?.timeSpentSeconds ?? 0
  const estTone = estimateBarTone(spentSeconds, originalSeconds, originalSeconds > 0 && spentSeconds > originalSeconds)
  const estRatio = originalSeconds > 0 ? Math.min(100, (spentSeconds / originalSeconds) * 100) : 0
  const estPctLabel = originalSeconds > 0 ? Math.round((spentSeconds / originalSeconds) * 100) : 0
  const estOverage = originalSeconds > 0 ? Math.max(0, spentSeconds - originalSeconds) : 0
  const hasReporter = Boolean(issueMeta?.reporter && (issueMeta.reporter.name || issueMeta.reporter.accountId))
  const effectiveCustomAssignee = doAssign && assignMode === 'custom' && selectedAssignee ? toAssigneeTarget(selectedAssignee) : undefined
  const effectiveAssignToReporter = Boolean(doAssign && assignMode === 'reporter' && hasReporter)
  const hasValidAssignSelection = Boolean(effectiveCustomAssignee || effectiveAssignToReporter)
  const hasDirectHandoffAction = Boolean((doTransition && transitionId) || hasValidAssignSelection || (doQa && qaBody.trim()))
  const canSubmit = Boolean(
    duration?.ok &&
      started &&
      !submitting &&
      (adjustEstimate !== 'new' || newEstimateParsed?.ok) &&
      (!doTransition || transitionId) &&
      (!doAssign || hasValidAssignSelection) &&
      (!doQa || qaBody.trim() || comment.trim()),
  )

  function applyDuration(text: string, shiftStart: boolean) {
    setTimeSpent(text)
    if (!shiftStart) return
    const parsed = tryParseDuration(text)
    if (!parsed.ok) return
    setStarted(toDatetimeLocal(new Date(Date.now() - parsed.seconds * 1000)))
  }

  function useRemaining() {
    if (tracking?.remainingEstimate) {
      applyDuration(tracking.remainingEstimate, true)
      return
    }
    if ((tracking?.remainingEstimateSeconds ?? 0) > 0) {
      applyDuration(formatSecondsToDuration(tracking?.remainingEstimateSeconds ?? 0), true)
      return
    }
    onNotify('Không còn remaining trên Jira', 'err')
  }

  async function runTimer(action: 'start' | 'pause' | 'reset') {
    setTimerBusy(true)
    try {
      await postTimer(taskKey, action)
      onTimersChange()
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setTimerBusy(false)
    }
  }

  async function loadCommits() {
    setCommitsLoading(true)
    try {
      const data = await getTaskCommits(taskKey)
      setCommitRepos(
        data.repos.map((repo) => ({
          repoId: repo.repoId,
          repoName: repo.repoName,
          branch: repo.branch,
          via: repo.via,
          error: repo.error,
          baseBranch: repo.baseBranch,
          commits: repo.commits.map((commit) => ({ ...commit, selected: true })),
        })),
      )
      if (!comment.trim() && data.suggestedComment) setComment(data.suggestedComment)
      const hasCommits = data.repos.some((repo) => repo.commits.length > 0)
      if (hasCommits && !transitionTouched) {
        const rule = resolvePostWorklogRule({
          issueType: issueMeta?.issueType,
          subtask: issueMeta?.subtask,
          transitions: transitions.map((item) => ({
            id: item.id,
            name: item.name,
            toName: item.toName ?? item.name,
            toCategory: item.toCategory ?? 'unknown',
          })),
        })
        if (rule.transitionId) {
          setDoTransition(true)
          setTransitionId(rule.transitionId)
          if (!assignTouched && rule.assignToReporter && hasReporter) {
            setAssignMode('reporter')
            setDoAssign(true)
          }
        }
      }
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setCommitsLoading(false)
    }
  }

  function fillFromCommits() {
    const subjects = commitRepos.flatMap((repo) => repo.commits.filter((commit) => commit.selected).map((commit) => commit.subject))
    if (subjects.length === 0) {
      onNotify('Chọn ít nhất một commit', 'err')
      return
    }
    setComment(buildSuggestedComment(subjects, taskKey))
  }

  async function submit() {
    if (!canSubmit || !duration?.ok) return
    setSubmitting(true)
    try {
      const result = await createWorklog(taskKey, {
        timeSpent: timeSpent.trim(),
        started,
        comment,
        adjustEstimate,
        newEstimate: adjustEstimate === 'new' ? newEstimate.trim() : undefined,
        transitionId: doTransition ? transitionId : undefined,
        autoEstimateIfMissing: shouldAutoSetEstimate(tracking?.originalEstimateSeconds) && autoEstimateIfMissing,
        assignToReporter: effectiveAssignToReporter,
        assignee: effectiveCustomAssignee,
        alsoPostComment: doQa,
        commentBody: doQa ? qaBody.trim() || comment.trim() : undefined,
      })
      const extra: string[] = []
      if (resetAfter) {
        try {
          await postTimer(taskKey, 'reset')
        } catch (error) {
          extra.push(`Không reset timer: ${errorText(error)}`)
        }
        onTimersChange()
      }
      if (result.transition?.ok) {
        setDoTransition(false)
        setTransitionTouched(true)
      }
      if (result.assigned?.ok) {
        setDoAssign(false)
        setAssignTouched(true)
      }
      if (result.comment?.ok) {
        setDoQa(false)
      }
      await loadView()
      onLogged()
      const warnings = [...result.warnings, ...extra]
      if (warnings.length > 0) onNotify(warnings.join(' '), 'err')
      else {
        const notes = [
          result.autoEstimated?.applied && result.autoEstimated.estimate ? `Est ${result.autoEstimated.estimate}` : null,
          result.assigned?.ok ? `Đã assign ${result.assigned.assignee}` : null,
        ].filter(Boolean)
        onNotify(notes.length > 0 ? `Đã ghi worklog (${notes.join(' · ')})` : 'Đã ghi worklog', 'ok')
      }
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setSubmitting(false)
    }
  }

  function startEditWorklog(entry: WorklogEntry) {
    setEditingId(entry.id)
    setEditTimeSpent(durationLabel(entry))
    setEditStarted(toDatetimeLocalFromJira(entry.started || entry.created))
    setEditComment(entry.comment || '')
    setEditAdjust('auto')
    setEditNewEstimate('')
  }

  async function saveEditWorklog(entry: WorklogEntry) {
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
      await updateWorklog(taskKey, entry.id, {
        timeSpent: editTimeSpent.trim(),
        started: editStarted,
        comment: editComment,
        adjustEstimate: editAdjust,
        newEstimate: editAdjust === 'new' ? editNewEstimate.trim() : undefined,
      })
      setEditingId(null)
      onNotify('Đã cập nhật worklog', 'ok')
      await loadView()
      onLogged()
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setSavingEdit(false)
    }
  }

  async function runDirectHandoff() {
    if (handoffSending || !hasDirectHandoffAction) return
    const effectiveTransitionId = doTransition && transitionId ? transitionId : undefined
    const effectiveComment = doQa && qaBody.trim() ? qaBody.trim() : undefined
    setHandoffSending(true)
    try {
      const res = await postTaskDirectHandoff(taskKey, {
        commentBody: effectiveComment,
        transitionId: effectiveTransitionId,
        assignToReporter: effectiveAssignToReporter,
        assignee: effectiveCustomAssignee,
      })
      const anySucceeded = Boolean(res.comment?.ok || res.transition?.ok || res.assigned?.ok)
      if (res.transition?.ok) {
        setDoTransition(false)
        setTransitionTouched(true)
      }
      if (res.assigned?.ok) {
        setDoAssign(false)
        setAssignTouched(true)
      }
      if (res.comment?.ok) {
        setDoQa(false)
      }
      if (anySucceeded) {
        await loadView()
        onLogged()
      }
      if (res.warnings.length > 0) {
        onNotify(res.warnings.join(' · '), 'err')
      } else {
        const parts: string[] = []
        if (res.comment?.ok) parts.push('gửi phiếu QA')
        if (res.transition?.ok) parts.push('chuyển trạng thái')
        if (res.assigned?.ok) parts.push(`giao cho ${res.assigned.assignee}`)
        onNotify(parts.length > 0 ? `Đã ${parts.join(' · ')} (${taskKey})` : `Đã cập nhật ${taskKey}`, 'ok')
      }
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setHandoffSending(false)
    }
  }

  function removeWorklog(entry: WorklogEntry) {
    setPendingDelete(entry)
  }

  async function confirmRemoveWorklog(entry: WorklogEntry) {
    setDeletingId(entry.id)
    try {
      await deleteWorklog(taskKey, entry.id)
      onNotify('Đã xóa worklog', 'ok')
      setPendingDelete(null)
      await loadView()
      onLogged()
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setDeletingId(null)
    }
  }

  const effectiveIssueType = issueMeta?.issueType ?? issueType ?? ''
  const effectiveSubtask = issueMeta?.subtask ?? subtask ?? false
  const resolvedTypeMeta = effectiveIssueType ? issueTypeMeta(effectiveIssueType, effectiveSubtask) : null

  return (
    <form
      className="pane"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <div className="pane-body space-y-4 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 text-[15px] font-semibold leading-snug" title={summary}>
              <span className="min-w-0">{summary}</span>
              {loading ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[var(--faint)]" /> : null}
            </h1>
          </div>
          {toSafeHttpUrl(issueUrl) ? (
            <a href={toSafeHttpUrl(issueUrl)} target="_blank" rel="noreferrer" className="link meta inline-flex items-center gap-1">
              Mở Jira <ExternalLink className="h-3.5 w-3.5" strokeWidth={1.5} />
            </a>
          ) : null}
        </div>

        {loadError ? (
          <div className="callout callout-bad items-center justify-between">
            <span>{loadError}</span>
            <button type="button" onClick={() => void loadView()} className="btn btn-xs shrink-0">
              Thử lại
            </button>
          </div>
        ) : null}

        <section className="panel space-y-3 p-3">
          <h2 className="section-title flex items-center gap-2">
            <AudioLines size={18} strokeWidth={1.5} className="text-[#52525B]" />
            Theo dõi thời gian
          </h2>
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                ['Original', showEstimate(tracking?.originalEstimate ?? null, tracking?.originalEstimateSeconds ?? null)],
                ['Spent', showEstimate(tracking?.timeSpent ?? null, tracking?.timeSpentSeconds ?? null)],
                ['Remaining', showEstimate(tracking?.remainingEstimate ?? null, tracking?.remainingEstimateSeconds ?? null)],
              ] as const
            ).map(([label, value]) => (
              <div key={label} className="inset px-3 py-2">
                <div className="label">{label}</div>
                <div className="mt-1 font-mono text-[13px] nums">{value}</div>
              </div>
            ))}
          </div>
          {originalSeconds > 0 ? (
            <div className="space-y-1">
              <div className="meter" title={`Đã log ${estPctLabel}% estimate`}>
                <span className={ESTIMATE_FILL_CLASS[estTone]} style={{ width: `${estRatio}%` }} />
              </div>
              <div className="flex items-center justify-between text-[11px] text-[var(--muted)] nums">
                <span>Tiến độ estimate ({estPctLabel}%)</span>
                {estTone === 'danger' && estOverage > 0 ? (
                  <span className="font-medium text-bad nums">Vượt estimate +{formatSecondsToDuration(estOverage)}</span>
                ) : null}
              </div>
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <AudioLines size={16} strokeWidth={1.5} className="text-[#52525B]" />
            <span className="font-mono text-[13px] tabular-nums text-[#111]">{formatClock(elapsed)}</span>
            <button
              type="button"
              disabled={timerBusy || Boolean(timer?.running)}
              onClick={() => void runTimer('start')}
              className="btn"
            >
              <Play className="h-3.5 w-3.5" /> Start
            </button>
            <button
              type="button"
              disabled={timerBusy || !timer?.running}
              onClick={() => void runTimer('pause')}
              className="btn"
            >
              <Pause className="h-3.5 w-3.5" /> Pause
            </button>
            <button type="button" disabled={timerBusy} onClick={() => void runTimer('reset')} className="btn">
              <RotateCcw className="h-3.5 w-3.5" /> Reset
            </button>
            <button
              type="button"
              onClick={() => applyDuration(roundedLabel, true)}
              title="Làm tròn lên mốc 15 phút, tối thiểu 15m"
              className="btn"
            >
              Dùng thời gian này · {roundedLabel}
            </button>
          </div>
        </section>

        <section className="panel space-y-3 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="section-title">Worklog</h2>
            {resolvedTypeMeta ? (
              <StatusBadge tier={resolvedTypeMeta.tier} tone={resolvedTypeMeta.tone} surface="white" title={resolvedTypeMeta.hint}>
                {resolvedTypeMeta.label}
              </StatusBadge>
            ) : null}
          </div>
          {resolvedTypeMeta?.isParentContainer ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[12px] text-[#92400E] dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200">
              <div className="flex min-w-0 flex-1 items-start gap-2">
                <AlertTriangle size={15} strokeWidth={1.6} className="mt-0.5 shrink-0 text-[#D97706] dark:text-amber-400" />
                <span>
                  <strong>Lưu ý loại issue:</strong> <strong>{taskKey}</strong> là{' '}
                  <strong>{resolvedTypeMeta.label}</strong> — thông thường chỉ làm và logwork trên{' '}
                  <strong>Sub-task / Task / Bug</strong>. Kiểm tra lại trước khi bấm Logwork.
                </span>
              </div>
              {onOpenBreakdown ? (
                <button
                  type="button"
                  onClick={onOpenBreakdown}
                  className="btn btn-xs shrink-0"
                >
                  <ListTree size={12} strokeWidth={1.5} />
                  <span>Phân rã US → Tạo Sub-task</span>
                </button>
              ) : null}
            </div>
          ) : null}
          <label className="label">
            Thời gian
            <input
              value={timeSpent}
              onChange={(event) => setTimeSpent(event.target.value)}
              placeholder="1h 30m hoặc 45"
              className="field mt-1 font-mono"
            />
          </label>
          <div className="flex flex-wrap gap-2">
            {PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                onClick={() => applyDuration(preset, true)}
                className="btn"
              >
                {preset}
              </button>
            ))}
            <button type="button" disabled={!remainingAvailable} onClick={useRemaining} className="btn">
              = Remaining
            </button>
          </div>
          <div className="text-xs">
            {duration == null ? (
              <span className="meta">Ví dụ 30m, 1h 30m, 2.5h, 1d 2h, hoặc 45 phút</span>
            ) : duration.ok ? (
              <span className="text-ok">Xem trước: {formatSecondsToDuration(duration.seconds)}</span>
            ) : (
              <span className="text-bad">{duration.error}</span>
            )}
          </div>
          <div className="label">
            Bắt đầu
            <DateTimePicker value={started} onChange={setStarted} ariaLabel="Giờ bắt đầu worklog" className="mt-1" />
          </div>
          <fieldset className="space-y-1">
            <legend className="label">Điều chỉnh remaining</legend>
            {(
              [
                ['auto', 'auto — tự trừ remaining'],
                ['leave', 'leave — giữ remaining'],
                ['new', 'new — đặt remaining mới'],
              ] as const
            ).map(([value, label]) => (
              <label key={value} className="check">
                <input type="radio" name="adjustEstimate" checked={adjustEstimate === value} onChange={() => setAdjustEstimate(value)} />
                {label}
              </label>
            ))}
          </fieldset>
          {shouldAutoSetEstimate(tracking?.originalEstimateSeconds) ? (
            <label className="check">
              <input
                type="checkbox"
                checked={autoEstimateIfMissing}
                onChange={(event) => setAutoEstimateIfMissing(event.target.checked)}
              />
              Task chưa có estimate — tự đặt Original Estimate = thời gian logwork
            </label>
          ) : null}
          {adjustEstimate === 'new' ? (
            <label className="label">
              Remaining mới
              <input
                value={newEstimate}
                onChange={(event) => setNewEstimate(event.target.value)}
                placeholder="vd: 2h"
                className="field mt-1 font-mono"
              />
              {newEstimateParsed && !newEstimateParsed.ok ? <span className="mt-1 block text-bad">{newEstimateParsed.error}</span> : null}
            </label>
          ) : null}
          <label className="label">
            Mô tả
            <textarea
              value={comment}
              onChange={(event) => setComment(event.target.value)}
              rows={4}
              className="field mt-1 font-normal"
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={commitsLoading}
              onClick={() => void loadCommits()}
              className="btn"
            >
              {commitsLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Logs size={16} strokeWidth={1.5} />}
              Lấy từ Git Commits
            </button>
            {commitRepos.length > 0 ? (
              <button
                type="button"
                onClick={fillFromCommits}
                className="btn"
              >
                Điền mô tả từ commit đã chọn
              </button>
            ) : null}
          </div>
          {taskNotes.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-[#52525B]">
              <span className="inline-flex items-center gap-1 font-medium">
                <DevNotesIcon size={12} />
                <span>Chèn từ Dev Notes:</span>
              </span>
              {taskNotes.slice(0, 4).map((note) => (
                <button
                  key={note.id}
                  type="button"
                  onClick={() => {
                    const snippet = `- ${note.title}`
                    setComment((prev) => (prev.trim() ? `${prev.trimEnd()}\n${snippet}` : snippet))
                  }}
                  className="btn btn-xs btn-soft max-w-[220px]"
                  title={note.title}
                >
                  <span className="truncate">+ {note.title}</span>
                </button>
              ))}
            </div>
          ) : null}
          {commitRepos.length > 0 ? (
            <div className="space-y-3">
              {commitRepos.map((repo) => (
                <div key={repo.repoId} className="inset p-2">
                  <div className="text-xs font-medium">
                    {repo.repoName}
                    {repo.branch ? <span className="font-mono font-normal text-[var(--muted)]"> · {repo.branch}</span> : null}
                  </div>
                  {repo.via === 'grep' ? (
                    <p className="mt-1 text-[11px] text-warn">
                      Không còn commit riêng so với {repo.baseBranch || 'nhánh gốc chung'} — đang hiện commit khớp mã task.
                    </p>
                  ) : null}
                  {repo.error ? <p className="mt-1 text-[11px] text-bad">{repo.error}</p> : null}
                  {repo.commits.length === 0 && !repo.error ? <p className="meta mt-1">Không có commit.</p> : null}
                  <ul className="mt-2 space-y-1">
                    {repo.commits.map((commit, index) => (
                      <li key={`${commit.hash}-${index}`}>
                        <label className="flex items-start gap-2 text-xs">
                          <input
                            type="checkbox"
                            className="mt-0.5"
                            checked={commit.selected}
                            onChange={() =>
                              setCommitRepos((current) =>
                                current.map((item) =>
                                  item.repoId !== repo.repoId
                                    ? item
                                    : {
                                        ...item,
                                        commits: item.commits.map((row, rowIndex) => (rowIndex === index ? { ...row, selected: !row.selected } : row)),
                                      },
                                ),
                              )
                            }
                          />
                          <span className="min-w-0">
                            <span className="font-mono text-[var(--muted)]">{commit.hash}</span>
                            <span className="text-[var(--faint)]"> · {commit.date}</span>
                            <span className="mt-0.5 block">{commit.subject}</span>
                          </span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          ) : null}
        </section>

        <section className="panel space-y-3 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2 sm:flex-nowrap">
            <h2 className="section-title min-w-0 truncate">Bàn giao &amp; Cập nhật trạng thái</h2>
            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={conflictLoading}
                onClick={() => {
                  setConflictLoading(true)
                  void checkGitConflicts({ fetch: true })
                    .then((res) => {
                      setConflictResult(res)
                      onConflictChecked?.(res)
                      const msg =
                        res.summary.conflict > 0
                          ? `Phát hiện conflict ở ${res.summary.conflict} repo!`
                          : res.summary.dirtyRisk > 0 || res.summary.pushDiverged > 0
                            ? 'Chưa có conflict cứng nhưng có cảnh báo trước khi push'
                            : 'Kiểm tra sạch — sẵn sàng merge/push!'
                      onNotify(msg, res.summary.conflict > 0 ? 'err' : 'ok')
                    })
                    .catch((err) => onNotify(errorText(err), 'err'))
                    .finally(() => setConflictLoading(false))
                }}
                className="btn btn-xs"
              >
                {conflictLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : <GitCompareArrows size={13} strokeWidth={1.5} />}
                <span>Check Conflict</span>
              </button>
              <label className="check mr-1 text-[11.5px] text-[#52525B]" title="Đính kèm JSON Request/Response đã che token từ tab API Test vào phiếu QA">
                <input
                  type="checkbox"
                  checked={includeApiSnippets}
                  onChange={(event) => setIncludeApiSnippets(event.target.checked)}
                />
                Kèm JSON API
              </label>
              <button
                type="button"
                disabled={qaLoading}
                onClick={() => {
                  setQaLoading(true)
                  void getTaskQaHandoff(taskKey, summary, { includeApiSnippets })
                    .then((report) => {
                      setQaHandoff(report)
                      setDoQa(true)
                      setQaBody(report.renderedComment)
                      const qaTransition = transitions.find((tr) =>
                        /chờ\s*kiểm|kiểm\s*thử|review|qa|test|ready\s*for/i.test(`${tr.name} ${tr.toName ?? ''}`),
                      )
                      if (qaTransition) {
                        setTransitionId(qaTransition.id)
                      }
                      const apiCount = report.apiEvidence?.cases.length ?? 0
                      const apiHint = apiCount > 0 ? ` · ${apiCount} API test` : ''
                      onNotify(`Đã tổng hợp phiếu QA (${report.totalFiles} file · ${report.scopes.join(' + ') || 'Git'}${apiHint})`, 'ok')
                    })
                    .catch((err) => onNotify(errorText(err), 'err'))
                    .finally(() => setQaLoading(false))
                }}
                className="btn btn-xs btn-soft"
              >
                {qaLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : <ClipboardCheck size={13} strokeWidth={1.5} />}
                <span>Tạo phiếu QA từ Git</span>
              </button>
            </div>
          </div>

          {conflictResult ? (
            <div className="inset flex flex-wrap items-center justify-between gap-2 p-2 text-xs sm:flex-nowrap">
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                {conflictResult.repos.map((repo) => {
                  const meta = conflictStatusBadgeMeta(repo)
                  return (
                    <StatusBadge key={repo.repoId} tone={meta.tone} surface="white" title={meta.label}>
                      {repo.repoName}: {meta.shortLabel}
                    </StatusBadge>
                  )
                })}
              </div>
              {onOpenConflictModal ? (
                <button type="button" onClick={onOpenConflictModal} className="btn btn-xs btn-ghost shrink-0">
                  Xem chi tiết
                </button>
              ) : null}
            </div>
          ) : null}

          {qaHandoff ? (
            <div className="inset space-y-2 p-2.5 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                {qaHandoff.scopes.map((scope) => (
                  <StatusBadge key={scope} tier="neutral" tone="info" surface="white">
                    {scope}
                  </StatusBadge>
                ))}
                <StatusBadge tier="neutral" tone="neutral" dot={false} surface="white">
                  {qaHandoff.totalFiles} file (+{qaHandoff.totalAdded}/-{qaHandoff.totalDeleted})
                </StatusBadge>
                {qaHandoff.flags.hasMigrations ? (
                  <StatusBadge tone="warning" surface="white">
                    Có DB Migration
                  </StatusBadge>
                ) : null}
                {qaHandoff.flags.hasConfigOrEnv ? (
                  <StatusBadge tone="warning" surface="white">
                    Có đổi Config/Env
                  </StatusBadge>
                ) : null}
                {qaHandoff.flags.hasPermissionsOrAuth ? (
                  <StatusBadge tone="review" surface="white">
                    Phân quyền/Auth
                  </StatusBadge>
                ) : null}
                {qaHandoff.flags.hasUncommittedChanges ? (
                  <StatusBadge tone="danger" surface="white">
                    Còn file chưa commit
                  </StatusBadge>
                ) : null}
                {qaHandoff.apiEvidence && qaHandoff.apiEvidence.cases.length > 0 ? (
                  <StatusBadge tone="success" surface="white">
                    API Test: {qaHandoff.apiEvidence.cases.filter((c) => c.lastRun.ok).length}/{qaHandoff.apiEvidence.cases.length} pass
                  </StatusBadge>
                ) : null}
                {toSafeHttpUrl(qaHandoff.apiEvidence?.postmanUrl) ? (
                  <a
                    href={toSafeHttpUrl(qaHandoff.apiEvidence?.postmanUrl)}
                    target="_blank"
                    rel="noreferrer"
                    className="link text-[11.5px]"
                  >
                    Postman ↗
                  </a>
                ) : null}
              </div>
              {qaHandoff.impactedAreas.length > 0 ? (
                <p className="text-[11.5px] leading-relaxed text-[#52525B]">
                  <strong className="font-medium text-[#111111]">Ảnh hưởng:</strong>{' '}
                  {qaHandoff.impactedAreas.slice(0, 6).join(' · ')}
                  {qaHandoff.impactedAreas.length > 6 ? ` · +${qaHandoff.impactedAreas.length - 6}` : ''}
                </p>
              ) : null}
            </div>
          ) : null}

          {issueMeta ? (
            <div className="inset flex flex-wrap items-center gap-x-3 gap-y-1 px-2.5 py-2 text-[11.5px] text-[#52525B]">
              {resolvedTypeMeta ? (
                <span className="inline-flex items-center gap-1.5">
                  <span>Loại:</span>
                  <StatusBadge tier={resolvedTypeMeta.tier} tone={resolvedTypeMeta.tone} surface="white">
                    {resolvedTypeMeta.label}
                  </StatusBadge>
                </span>
              ) : null}
              <span className="inline-flex items-center gap-1.5">
                <span>Trạng thái:</span>
                <StatusBadge tone={jiraStatusTone(issueMeta.statusName ?? '', issueMeta.statusCategory ?? null)} surface="white">
                  {issueMeta.statusName || '—'}
                </StatusBadge>
              </span>
              <span>
                Đang giao:{' '}
                <strong className="font-medium text-[#111111]">
                  {userDisplayLabel(issueMeta.assignee) || 'Chưa giao'}
                </strong>
              </span>
              {issueMeta.reporter ? (
                <span>
                  Người tạo:{' '}
                  <strong className="font-medium text-[#111111]">{userDisplayLabel(issueMeta.reporter)}</strong>
                </span>
              ) : null}
            </div>
          ) : null}

          <label className="check">
            <input
              type="checkbox"
              checked={doTransition}
              disabled={transitions.length === 0}
              onChange={(event) => {
                setTransitionTouched(true)
                setDoTransition(event.target.checked)
              }}
            />
            Chuyển trạng thái ({issueMeta?.subtask ? 'Sub-task → Done' : 'Bug/US/Task → Chờ kiểm'})
          </label>
          <SelectDropdown
            value={transitionId}
            disabled={!doTransition || transitions.length === 0}
            onChange={(val) => {
              setTransitionTouched(true)
              setTransitionId(val)
            }}
            variant="field"
            ariaLabel="Chọn trạng thái chuyển"
            placeholder="Không có transition"
            options={
              transitions.length === 0
                ? [{ value: '', label: 'Không có transition', disabled: true }]
                : transitions.map((item) => ({
                    value: item.id,
                    label: `${item.name}${item.toName ? ` → ${item.toName}` : ''}`,
                  }))
            }
          />

          <div className="space-y-2">
            <label className="check">
              <input
                type="checkbox"
                checked={doAssign}
                onChange={(event) => {
                  setAssignTouched(true)
                  setDoAssign(event.target.checked)
                  if (event.target.checked && !hasReporter) setAssignMode('custom')
                }}
              />
              <UserCheck size={14} strokeWidth={1.5} className="text-[#52525B]" />
              <span>Đổi người xử lý / Giao cho người kiểm</span>
            </label>

            {doAssign ? (
              <div className="inset space-y-2 p-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  {hasReporter ? (
                    <button
                      type="button"
                      onClick={() => {
                        setAssignTouched(true)
                        setAssignMode('reporter')
                      }}
                      className={`btn btn-xs ${assignMode === 'reporter' ? 'btn-primary' : 'btn-soft'}`}
                    >
                      Người tạo ({userDisplayLabel(issueMeta?.reporter)})
                    </button>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => {
                      setAssignTouched(true)
                      setAssignMode('custom')
                    }}
                    className={`btn btn-xs ${assignMode === 'custom' ? 'btn-primary' : 'btn-soft'}`}
                  >
                    Chọn người kiểm khác
                  </button>
                </div>

                {assignMode === 'custom' ? (
                  <div className="space-y-1.5">
                    <div className="relative">
                      <Search size={13} strokeWidth={1.5} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-[#9CA3AF]" />
                      <input
                        value={assigneeQuery}
                        onChange={(event) => setAssigneeQuery(event.target.value)}
                        placeholder="Tìm tên, username hoặc email trên Jira..."
                        className="field pl-8 text-xs"
                      />
                    </div>
                    {selectedAssignee ? (
                      <div className="flex items-center justify-between gap-2 rounded-lg bg-white px-2.5 py-1.5 text-[11.5px] border border-[#E4E4E7]">
                        <span className="truncate">
                          Đã chọn: <strong className="font-medium text-[#111111]">{userDisplayLabel(selectedAssignee)}</strong>
                          {selectedAssignee.name ? <span className="ml-1 font-mono text-[#71717A]">({selectedAssignee.name})</span> : null}
                        </span>
                        <button
                          type="button"
                          onClick={() => setSelectedAssignee(null)}
                          className="text-[#71717A] hover:text-[#111111]"
                          title="Bỏ chọn"
                        >
                          <X size={13} strokeWidth={1.5} />
                        </button>
                      </div>
                    ) : null}
                    <div className="max-h-36 overflow-y-auto rounded-lg border border-[#EBEBEB] bg-white divide-y divide-[#F4F4F5]">
                      {assignableLoading ? (
                        <p className="flex items-center gap-1.5 px-2.5 py-2 text-[11.5px] text-[#71717A]">
                          <Loader2 className="h-3 w-3 animate-spin" /> Đang tìm danh sách trên Jira...
                        </p>
                      ) : assignableUsers.length === 0 ? (
                        <p className="px-2.5 py-2 text-[11.5px] text-[#71717A]">Không tìm thấy người dùng phù hợp.</p>
                      ) : (
                        assignableUsers.map((user) => {
                          const isSelected = Boolean(selectedAssignee && userIdentityKey(selectedAssignee) === userIdentityKey(user))
                          return (
                            <button
                              key={userIdentityKey(user)}
                              type="button"
                              onClick={() => setSelectedAssignee(user)}
                              className={`flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-[11.5px] transition-colors hover:bg-[#F5F5F5] ${
                                isSelected ? 'bg-[#F5F5F5] font-medium text-[#111111]' : 'text-[#3F3F46]'
                              }`}
                            >
                              <span className="min-w-0 truncate">
                                <span className="text-[#111111]">{userDisplayLabel(user)}</span>
                                {user.name && user.name !== user.displayName ? (
                                  <span className="ml-1 font-mono text-[10.5px] text-[#71717A]">@{user.name}</span>
                                ) : null}
                              </span>
                              {isSelected ? <Check size={13} strokeWidth={2} className="shrink-0 text-[#1D8BF1]" /> : null}
                            </button>
                          )
                        })
                      )}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          {transitionError ? <p className="text-[11px] text-bad">{transitionError}</p> : null}
          <label className="check">
            <input
              type="checkbox"
              checked={doQa}
              onChange={(event) => {
                const checked = event.target.checked
                setDoQa(checked)
                if (checked && !qaBody.trim()) setQaBody(comment)
              }}
            />
            Thêm comment QA
          </label>
          {doQa ? (
            <>
              <textarea
                value={qaBody}
                onChange={(event) => setQaBody(event.target.value)}
                rows={7}
                placeholder="Phiếu bàn giao QA (bấm 'Tạo phiếu QA từ Git' để tự sinh từ git diff + commits)"
                className="field font-mono text-[12px] leading-5"
              />
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={!qaBody.trim()}
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(qaBody)
                      .then(() => onNotify('Đã copy phiếu bàn giao QA', 'ok'))
                      .catch((err) => onNotify(errorText(err), 'err'))
                  }}
                  className="btn btn-xs"
                >
                  <Copy size={12} strokeWidth={1.5} />
                  <span>Copy phiếu QA</span>
                </button>
              </div>
            </>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--line)] pt-2.5 sm:flex-nowrap">
            <span className="min-w-0 flex-1 text-[11px] text-[#71717A]">
              Đã logwork rồi? Cập nhật trạng thái / đổi người kiểm trực tiếp không cần ghi thêm giờ.
            </span>
            <button
              type="button"
              disabled={handoffSending || !hasDirectHandoffAction}
              onClick={() => void runDirectHandoff()}
              className="btn btn-xs btn-primary shrink-0 whitespace-nowrap"
            >
              {handoffSending ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send size={12} strokeWidth={1.5} />}
              <span>
                {doTransition && hasValidAssignSelection
                  ? 'Chuyển trạng thái & Giao người kiểm'
                  : hasValidAssignSelection && !doTransition && !doQa
                    ? 'Đổi người kiểm trên Jira'
                    : doTransition && !hasValidAssignSelection && !doQa
                      ? 'Chuyển trạng thái ngay'
                      : 'Cập nhật / Bàn giao lên Jira'}
              </span>
            </button>
          </div>
        </section>

        <section className="panel p-3">
          <h2 className="section-title">Lịch sử worklog</h2>
          {worklogs.length === 0 ? <p className="meta mt-2">Chưa có worklog.</p> : null}
          <ul>
            {worklogs.map((entry) => {
              const own = isOwnWorklog(entry.author, currentUser)
              const editing = editingId === entry.id
              return (
                <li key={entry.id} className="border-t border-[var(--line)] py-2 first:mt-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[13px] font-medium">{entry.author.displayName || entry.author.name || '—'}</div>
                      <div className="meta">{formatWorklogWhen(entry.started || entry.created)}</div>
                    </div>
                    <div className="flex items-center gap-1">
                      <span className="font-mono text-xs nums">{durationLabel(entry)}</span>
                      {own && !editing ? (
                        <button
                          type="button"
                          onClick={() => startEditWorklog(entry)}
                          className="icon-btn icon-btn-sm"
                          title="Sửa worklog của bạn"
                        >
                          <Pencil className="h-3.5 w-3.5" strokeWidth={1.5} />
                        </button>
                      ) : null}
                      {own ? (
                        <button
                          type="button"
                          disabled={deletingId === entry.id || savingEdit}
                          onClick={() => void removeWorklog(entry)}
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
                      <div className="grid gap-2 sm:grid-cols-3">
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
                            ariaLabel="Giờ bắt đầu worklog đang sửa"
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
                      </div>
                      {editAdjust === 'new' ? (
                        <label className="label">
                          Remaining mới
                          <input
                            value={editNewEstimate}
                            onChange={(event) => setEditNewEstimate(event.target.value)}
                            placeholder="vd: 2h"
                            className="field mt-1 font-mono"
                          />
                        </label>
                      ) : null}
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
                          onClick={() => setEditingId(null)}
                          className="btn btn-xs btn-ghost"
                        >
                          Hủy
                        </button>
                        <button
                          type="button"
                          disabled={savingEdit}
                          onClick={() => void saveEditWorklog(entry)}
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
            })}
          </ul>
        </section>
      </div>

      <footer className="action-bar flex flex-wrap items-center gap-3 px-4 py-2">
        <label className="check text-xs">
          <input type="checkbox" checked={resetAfter} onChange={(event) => setResetAfter(event.target.checked)} />
          Reset timer sau khi ghi
        </label>
        <button type="submit" disabled={!canSubmit} className={submitPrimary ? 'btn btn-primary ml-auto' : 'btn ml-auto'}>
          {submitting ? 'Đang ghi...' : 'Ghi worklog'}
        </button>
      </footer>

      <ConfirmModal
        open={Boolean(pendingDelete)}
        title="Xóa worklog"
        message={pendingDelete ? `Xóa worklog ${durationLabel(pendingDelete)} của bạn?` : ''}
        confirmLabel="Xóa"
        busy={Boolean(deletingId)}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          if (pendingDelete) void confirmRemoveWorklog(pendingDelete)
        }}
      />
    </form>
  )
}
