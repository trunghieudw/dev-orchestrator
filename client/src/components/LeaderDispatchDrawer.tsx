import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, ExternalLink, FolderKanban, Send, X } from 'lucide-react'
import {
  dispatchLeaderTriageTask,
  errorText,
  getLeaderPriorities,
  getLeaderTaskTransitions,
} from '../api/client'
import type {
  JiraTransition,
  LeaderActionResult,
  LeaderCapabilities,
  LeaderMemberCapacity,
  LeaderPriorityOption,
  LeaderTriageItem,
} from '../types'
import {
  buildStructuredDispatchNote,
  canDispatchLeaderTask,
  canTransitionLeaderTask,
  capacityLevelMeta,
  formatLeaderDuration,
  formatWaitingAge,
  statusBucketTone,
  summarizeLeaderActionResult,
} from '../utils/leader-board'
import { DatePicker } from './DatePicker'
import { StatusBadge } from './StatusBadge'

type Props = {
  item: LeaderTriageItem | null
  members: LeaderMemberCapacity[]
  capabilities: LeaderCapabilities
  onClose: () => void
  onDispatched: (issueKey: string, result: LeaderActionResult) => void
  onOpenWorkspace: (issueKey: string) => void
  onNotify: (message: string, tone: 'ok' | 'err') => void
}

export function LeaderDispatchDrawer({
  item,
  members,
  capabilities,
  onClose,
  onDispatched,
  onOpenWorkspace,
  onNotify,
}: Props) {
  const [assigneeUsername, setAssigneeUsername] = useState('')
  const [priorityName, setPriorityName] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [transitionId, setTransitionId] = useState('')
  const [focusPoint, setFocusPoint] = useState('')
  const [acceptanceNote, setAcceptanceNote] = useState('')
  const [freeNote, setFreeNote] = useState('')

  const [priorities, setPriorities] = useState<LeaderPriorityOption[]>([])
  const [transitions, setTransitions] = useState<JiraTransition[]>([])
  const [loadingMeta, setLoadingMeta] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [lastResult, setLastResult] = useState<LeaderActionResult | null>(null)

  useEffect(() => {
    if (!item) return
    setAssigneeUsername(item.assigneeUsername ?? '')
    setPriorityName(item.priority ?? '')
    setDueDate(item.dueDate ? item.dueDate.slice(0, 10) : '')
    setTransitionId('')
    setFocusPoint('')
    setAcceptanceNote('')
    setFreeNote('')
    setLastResult(null)

    let cancelled = false
    setLoadingMeta(true)
    Promise.allSettled([getLeaderPriorities(), getLeaderTaskTransitions(item.key)])
      .then(([priRes, transRes]) => {
        if (cancelled) return
        if (priRes.status === 'fulfilled') setPriorities(priRes.value.priorities)
        if (transRes.status === 'fulfilled') setTransitions(transRes.value.transitions)
      })
      .finally(() => {
        if (!cancelled) setLoadingMeta(false)
      })
    return () => {
      cancelled = true
    }
  }, [item])

  useEffect(() => {
    if (!item) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !submitting) onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [item, onClose, submitting])

  const sortedMembers = useMemo(() => {
    return [...members].sort((a, b) => a.loadRatio - b.loadRatio || a.inProgressCount - b.inProgressCount)
  }, [members])

  const lightestUsername = sortedMembers.find((m) => m.loadLevel === 'normal')?.username ?? null

  if (!item) return null

  const canDispatch = canDispatchLeaderTask(capabilities)
  const canTransition = canTransitionLeaderTask(capabilities)

  async function handleSubmit() {
    if (!item) return
    if (!assigneeUsername.trim()) {
      onNotify('Hãy chọn 1 thành viên trên Capacity Radar để giao việc', 'err')
      return
    }
    setSubmitting(true)
    setLastResult(null)
    try {
      const note = buildStructuredDispatchNote({ focusPoint, acceptanceNote, freeNote })
      const payload = {
        assigneeUsername: assigneeUsername.trim(),
        priorityName:
          priorityName.trim() && priorityName.trim() !== (item.priority ?? '').trim()
            ? priorityName.trim()
            : undefined,
        dueDate:
          dueDate.trim() && dueDate.trim() !== (item.dueDate ? item.dueDate.slice(0, 10) : '')
            ? dueDate.trim()
            : undefined,
        transitionId: transitionId.trim() || undefined,
        note: note || undefined,
      }
      const result = await dispatchLeaderTriageTask(item.key, payload)
      setLastResult(result)
      const summary = summarizeLeaderActionResult(result, 'Đã giao việc')
      onNotify(summary.message, summary.tone)
      if (result.ok) {
        onDispatched(item.key, result)
      }
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/30 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label={`Giao việc ${item.key}`}
      onClick={() => {
        if (!submitting) onClose()
      }}
    >
      <div
        className="flex h-full w-full max-w-[540px] flex-col border-l border-[#E4E4E7] bg-white dark:border-zinc-800 dark:bg-zinc-950"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#EBEBEB] px-5 py-4 dark:border-zinc-800">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="key">{item.key}</span>
              <StatusBadge tone={statusBucketTone(item.statusBucket)} surface="white">
                {item.statusName}
              </StatusBadge>
              <StatusBadge tone="neutral" tier="neutral" surface="white">
                {item.issueType}
              </StatusBadge>
              <span className="text-[11.5px] tabular-nums text-[#71717A] dark:text-zinc-400">
                {formatWaitingAge(item.waitingHours)}
              </span>
            </div>
            <h2 className="text-[15px] font-semibold leading-snug text-[#111111] dark:text-zinc-100">
              {item.summary}
            </h2>
            <p className="text-[12px] text-[#71717A] dark:text-zinc-400">
              BA tạo: <strong className="font-medium text-[#111111] dark:text-zinc-200">{item.reporterDisplayName || item.reporterUsername || '—'}</strong>
              {item.originalEstimateSeconds > 0
                ? ` · Estimate: ${formatLeaderDuration(item.originalEstimateSeconds)}`
                : ' · Chưa có Estimate'}
            </p>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              title="Mở trong Task Workspace"
              onClick={() => onOpenWorkspace(item.key)}
              className="btn btn-white !h-8 !px-2.5 !text-[12px]"
            >
              <FolderKanban size={14} strokeWidth={1.5} />
              Workspace
            </button>
            <a
              href={item.jiraUrl}
              target="_blank"
              rel="noreferrer"
              title="Mở trên Jira"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#E4E4E7] text-[#52525B] hover:bg-[#F5F5F5] dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-900"
            >
              <ExternalLink size={14} strokeWidth={1.5} />
            </a>
            <button
              type="button"
              aria-label="Đóng"
              disabled={submitting}
              onClick={onClose}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#71717A] hover:bg-[#F5F5F5] hover:text-[#111111] dark:hover:bg-zinc-900 dark:hover:text-zinc-100"
            >
              <X size={16} strokeWidth={1.5} />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {item.missingEstimate || item.missingDueDate ? (
            <div className="flex flex-wrap items-center gap-2 rounded-[12px] border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[12px] text-[#92400E] dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
              <AlertTriangle size={14} strokeWidth={1.6} className="shrink-0" />
              <span>
                Thiếu thông tin đầu vào:{' '}
                {[item.missingEstimate ? 'Chưa Estimate' : '', item.missingDueDate ? 'Chưa Due Date' : '']
                  .filter(Boolean)
                  .join(' · ')}
              </span>
            </div>
          ) : null}

          {!canDispatch ? (
            <div className="flex items-start gap-2 rounded-[12px] border border-[#FECACA] bg-[#FEF2F2] px-3 py-2.5 text-[12.5px] text-[#B91C1C] dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
              <AlertTriangle size={15} strokeWidth={1.6} className="mt-0.5 shrink-0" />
              <span>Jira PAT hiện tại không có quyền ASSIGN_ISSUES trong project này nên nút Giao việc đang tạm khóa.</span>
            </div>
          ) : null}

          {lastResult && !lastResult.ok ? (
            <div className="rounded-[12px] border border-[#FECACA] bg-[#FEF2F2] px-3 py-2.5 text-[12.5px] text-[#B91C1C] dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300">
              {lastResult.warnings.join('; ') || 'Không thể giao việc lên Jira.'}
            </div>
          ) : null}

          {/* Capacity Radar */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[12.5px] font-semibold text-[#111111] dark:text-zinc-100">
                1. Chọn thành viên nhận việc (Capacity Radar)
              </span>
              <span className="text-[11.5px] text-[#71717A] dark:text-zinc-400">
                {sortedMembers.length} thành viên
              </span>
            </div>

            {sortedMembers.length === 0 ? (
              <p className="rounded-[12px] bg-[#F5F5F5] p-3 text-[12.5px] text-[#71717A] dark:bg-zinc-900 dark:text-zinc-400">
                Chưa có danh sách thành viên trong Cấu hình Leader Mode.
              </p>
            ) : (
              <div className="space-y-2">
                {sortedMembers.map((member) => {
                  const selected = assigneeUsername.toLowerCase() === member.username.toLowerCase()
                  const meta = capacityLevelMeta(member.loadLevel)
                  const barPct = Math.min(100, Math.round(member.loadRatio * 100))
                  const isSuggested = lightestUsername === member.username
                  return (
                    <button
                      key={member.username}
                      type="button"
                      onClick={() => setAssigneeUsername(member.username)}
                      className={`w-full rounded-[12px] border p-3 text-left transition-colors ${
                        selected
                          ? 'border-[#1D8BF1] bg-[#EFF6FF]/60 dark:border-[#1D8BF1] dark:bg-blue-950/30'
                          : 'border-[#EBEBEB] bg-[#F5F5F5] hover:bg-[#ECECEC] dark:border-zinc-800 dark:bg-zinc-900 dark:hover:bg-zinc-800/80'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="truncate text-[13px] font-semibold text-[#111111] dark:text-zinc-100">
                            {member.displayName}
                          </span>
                          {member.role ? (
                            <span className="text-[11.5px] text-[#71717A] dark:text-zinc-400">
                              {member.role}
                            </span>
                          ) : null}
                          {isSuggested ? (
                            <StatusBadge tone="info" surface="white">
                              Nhẹ tải
                            </StatusBadge>
                          ) : null}
                        </div>
                        <StatusBadge tone={meta.tone} surface="white">
                          {meta.label}
                        </StatusBadge>
                      </div>

                      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] tabular-nums text-[#52525B] dark:text-zinc-400">
                        <span>In Progress: {member.inProgressCount}</span>
                        <span>Remaining: {formatLeaderDuration(member.remainingSeconds)}</span>
                        <span>Mở: {member.totalOpenCount}</span>
                        {member.overdueCount > 0 ? (
                          <span className="font-medium text-[#B91C1C] dark:text-red-400">
                            Quá hạn: {member.overdueCount}
                          </span>
                        ) : null}
                      </div>

                      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#E4E4E7] dark:bg-zinc-800">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{
                            width: `${Math.max(4, barPct)}%`,
                            backgroundColor: meta.barColor,
                          }}
                        />
                      </div>
                    </button>
                  )
                })}
              </div>
            )}
          </div>

          {/* Priority, Due Date, Transition */}
          <div className="space-y-3 rounded-[14px] bg-[#F5F5F5] p-3.5 dark:bg-zinc-900">
            <p className="text-[12.5px] font-semibold text-[#111111] dark:text-zinc-100">
              2. Điều phối Priority / Due Date / Trạng thái (tùy chọn)
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block space-y-1">
                <span className="block text-[11.5px] text-[#52525B] dark:text-zinc-400">Priority</span>
                <select
                  value={priorityName}
                  disabled={loadingMeta}
                  onChange={(e) => setPriorityName(e.target.value)}
                  className="h-9 w-full rounded-lg border border-[#E2E2E2] bg-white px-2.5 text-[12.5px] text-[#111111] outline-none focus:border-[#1D8BF1] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                >
                  <option value="">Giữ nguyên ({item.priority || 'Mặc định'})</option>
                  {priorities.map((p) => (
                    <option key={p.id} value={p.name}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>

              <div className="space-y-1">
                <span className="block text-[11.5px] text-[#52525B] dark:text-zinc-400">Due Date</span>
                <DatePicker
                  value={dueDate}
                  onChange={setDueDate}
                  variant="field"
                  allowClear
                  placeholder="Giữ nguyên / chọn ngày"
                />
              </div>
            </div>

            <label className="block space-y-1">
              <span className="block text-[11.5px] text-[#52525B] dark:text-zinc-400">
                Chuyển trạng thái ngay sau khi giao (nếu cần)
              </span>
              <select
                value={transitionId}
                disabled={loadingMeta || !canTransition}
                onChange={(e) => setTransitionId(e.target.value)}
                className="h-9 w-full rounded-lg border border-[#E2E2E2] bg-white px-2.5 text-[12.5px] text-[#111111] outline-none focus:border-[#1D8BF1] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              >
                <option value="">Giữ nguyên ({item.statusName})</option>
                {transitions.map((tr) => (
                  <option key={tr.id} value={tr.id}>
                    → {tr.name} {tr.toName && tr.toName !== tr.name ? `(${tr.toName})` : ''}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* Ghi chú bàn giao có cấu trúc */}
          <div className="space-y-2.5 rounded-[14px] bg-[#F5F5F5] p-3.5 dark:bg-zinc-900">
            <p className="text-[12.5px] font-semibold text-[#111111] dark:text-zinc-100">
              3. Ghi chú bàn giao có cấu trúc (đăng comment Jira)
            </p>
            <input
              type="text"
              value={focusPoint}
              onChange={(e) => setFocusPoint(e.target.value)}
              placeholder="Trọng tâm xử lý (VD: Tái sử dụng validator nhập kho)"
              className="h-9 w-full rounded-lg border border-[#E2E2E2] bg-white px-3 text-[12.5px] text-[#111111] outline-none focus:border-[#1D8BF1] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            />
            <input
              type="text"
              value={acceptanceNote}
              onChange={(e) => setAcceptanceNote(e.target.value)}
              placeholder="Lưu ý bàn giao / QA (VD: Verify case 0kg và số âm)"
              className="h-9 w-full rounded-lg border border-[#E2E2E2] bg-white px-3 text-[12.5px] text-[#111111] outline-none focus:border-[#1D8BF1] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            />
            <textarea
              rows={2}
              value={freeNote}
              onChange={(e) => setFreeNote(e.target.value)}
              placeholder="Ghi chú thêm (tùy chọn)..."
              className="w-full rounded-lg border border-[#E2E2E2] bg-white px-3 py-2 text-[12.5px] text-[#111111] outline-none focus:border-[#1D8BF1] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            />
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 border-t border-[#EBEBEB] px-5 py-3.5 dark:border-zinc-800">
          <button type="button" disabled={submitting} onClick={onClose} className="btn btn-white">
            Đóng
          </button>
          <button
            type="button"
            disabled={!canDispatch || !assigneeUsername.trim() || submitting}
            onClick={() => void handleSubmit()}
            className="btn btn-black"
          >
            <Send size={14} strokeWidth={1.5} />
            {submitting
              ? 'Đang giao việc...'
              : assigneeUsername.trim()
                ? `Giao việc cho @${assigneeUsername.trim()}`
                : 'Chọn thành viên để giao'}
          </button>
        </div>
      </div>
    </div>
  )
}
