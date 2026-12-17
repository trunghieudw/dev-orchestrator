import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertTriangle,
  Archive,
  Bell,
  CheckCircle2,
  Clock,
  GitBranch,
  GitCompareArrows,
  Loader2,
  Moon,
  Pause,
  RefreshCw,
  X,
} from 'lucide-react'
import { DevNotesIcon } from './DevNotesIcon'
import { shortDayLabel } from '../../../server/src/utils/daily-report-format'
import {
  checkGitConflicts,
  completeShutdown,
  deferShutdownReminders,
  errorText,
  getShutdownStatus,
  saveWipSnapshot,
  stopShutdownTimers,
} from '../api/client'
import { formatHoursMinutes } from '../notes'
import { dailyBarSegments } from '../semantic'
import type { ConflictCheckResponse, ShutdownStatus } from '../types'
import { countShutdownWarnings, dirtyRepoIdsFromStatus } from '../utils/shutdown-helpers'
import { conflictStatusBadgeMeta } from './ConflictCheckModal'
import { StatusBadge } from './StatusBadge'

type Props = {
  open: boolean
  activeIssueKey: string | null
  onClose: () => void
  onOpenDaily: () => void
  onOpenConflictModal?: () => void
  onConflictChecked?: (result: ConflictCheckResponse) => void
  onFixed?: () => void
  onCompleted: () => void
  onNotify: (message: string, tone: 'ok' | 'err') => void
}

export function shutdownDoneStorageKey(date: string): string {
  return `shutdown-done-${date}`
}

export function ShutdownCheckModal({
  open,
  activeIssueKey,
  onClose,
  onOpenDaily,
  onOpenConflictModal,
  onConflictChecked,
  onFixed,
  onCompleted,
  onNotify,
}: Props) {
  const [status, setStatus] = useState<ShutdownStatus | null>(null)
  const [loading, setLoading] = useState(false)
  const [conflictBusy, setConflictBusy] = useState(false)
  const [fixBusy, setFixBusy] = useState<'timers' | 'wip' | 'reminders' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [nextTitle, setNextTitle] = useState('')
  const [linkedKey, setLinkedKey] = useState<string | null>(null)
  const [stopTimers, setStopTimers] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [expandedRepoId, setExpandedRepoId] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const data = await getShutdownStatus()
      setStatus(data)
      if (data.existingCheckpoint) {
        setNextTitle((prev) => (prev.trim() ? prev : data.existingCheckpoint!.title))
        setLinkedKey((prev) => prev ?? data.existingCheckpoint!.linkedIssueKey)
      }
    } catch (err) {
      setError(errorText(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    setExpandedRepoId(null)
    setLinkedKey(activeIssueKey)
    void load()
  }, [activeIssueKey, load, open])

  useEffect(() => {
    if (!open) return
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, open])

  if (!open) return null

  const reposClean = status ? status.dirtyRepoCount === 0 && status.unpushedRepoCount === 0 : false
  const dirtyRepoIds = dirtyRepoIdsFromStatus(status)
  const pendingReminders = status?.pendingReminders ?? []
  const barSegs = status
    ? dailyBarSegments(status.logwork.loggedSeconds, 0, status.logwork.targetSeconds)
    : null
  const warningCount = countShutdownWarnings(status)

  async function handleStopAllTimers() {
    if (fixBusy) return
    setFixBusy('timers')
    try {
      const res = await stopShutdownTimers()
      onNotify(
        res.stoppedCount > 0 ? `Đã dừng ${res.stoppedCount} timer đang chạy` : 'Không còn timer nào đang chạy',
        'ok',
      )
      onFixed?.()
      await load()
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setFixBusy(null)
    }
  }

  async function handleQuickWipSnapshot() {
    if (fixBusy || dirtyRepoIds.length === 0) return
    setFixBusy('wip')
    try {
      const checkpoint =
        nextTitle.trim() ||
        (activeIssueKey ? `Tạm cất cuối ngày cho ${activeIssueKey}` : 'Tạm cất cuối ngày trước khi đóng máy')
      const snap = await saveWipSnapshot({
        taskKey: activeIssueKey,
        checkpoint,
        repoIds: dirtyRepoIds,
        includeUntracked: true,
      })
      onNotify(`Đã tạo WIP Snapshot (${snap.repos.length} repo) kèm Breadcrumb Note`, 'ok')
      onFixed?.()
      await load()
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setFixBusy(null)
    }
  }

  async function handleDeferReminders() {
    if (fixBusy) return
    setFixBusy('reminders')
    try {
      const res = await deferShutdownReminders()
      onNotify(
        res.deferredCount > 0
          ? `Đã dời ${res.deferredCount} nhắc việc sang 09:00 ngày ${shortDayLabel(res.nextWorkDay)}`
          : 'Không có nhắc việc tồn trong ngày',
        'ok',
      )
      onFixed?.()
      await load()
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setFixBusy(null)
    }
  }

  async function handleComplete() {
    if (!status) return
    setSubmitting(true)
    try {
      const hasNewTitle =
        nextTitle.trim().length > 0 && nextTitle.trim() !== (status.existingCheckpoint?.title ?? '')
      const res = await completeShutdown({
        nextMorningTitle: hasNewTitle ? nextTitle.trim() : undefined,
        linkedIssueKey: linkedKey,
        stopRunningTimers: stopTimers,
      })
      localStorage.setItem(shutdownDoneStorageKey(status.date), '1')
      const parts: string[] = ['Đã hoàn tất nghi thức đóng máy']
      if (res.stoppedCount > 0) parts.push(`dừng ${res.stoppedCount} timer`)
      if (res.checkpointNote) parts.push(`ghim việc sáng ${shortDayLabel(res.nextWorkDay)}`)
      onNotify(parts.join(' · '), 'ok')
      onCompleted()
      onClose()
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setSubmitting(false)
    }
  }

  return createPortal(
    <div className="modal-backdrop z-50" onClick={onClose}>
      <div
        role="dialog"
        aria-label="Đóng máy về nhà"
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-[600px] flex-col overflow-hidden rounded-[14px] border border-[#EBEBEB] bg-white text-[#111111] dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100"
      >
        {/* Header */}
        <header className="flex items-center justify-between gap-3 border-b border-[#EBEBEB] px-5 py-4 dark:border-zinc-800">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#F5F5F5] text-[#111111] dark:bg-zinc-900 dark:text-zinc-100">
              <Moon size={16} strokeWidth={1.5} />
            </span>
            <div>
              <h2 className="text-[15px] font-semibold leading-tight text-[#111111] dark:text-zinc-50">Đóng máy về nhà</h2>
              <p className="mt-0.5 text-[12px] text-[#71717A] dark:text-zinc-400">
                Checklist 5 giây trước khi rời bàn — xử lý nhanh 1-click ngay trong hộp thoại.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={loading}
              onClick={() => void load()}
              className="btn btn-xs"
              title="Quét lại trạng thái"
            >
              <RefreshCw size={12} strokeWidth={1.5} className={loading ? 'animate-spin' : ''} />
              <span>Quét lại</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Đóng"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#71717A] hover:bg-[#F5F5F5] hover:text-[#111111]"
            >
              <X size={16} strokeWidth={1.5} />
            </button>
          </div>
        </header>

        {/* Body */}
        <div className="scroll-stable min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {error ? (
            <div className="rounded-[12px] border border-[var(--badge-danger-border)] bg-[var(--badge-danger-bg)] px-3.5 py-2.5 text-[12.5px] text-[var(--badge-danger-text)]">
              {error}
            </div>
          ) : null}

          {loading && !status ? (
            <div className="flex items-center gap-2 py-8 text-[13px] text-[#71717A]">
              <Loader2 size={15} className="animate-spin" />
              <span>Đang kiểm tra Git, Logwork và Dev Notes...</span>
            </div>
          ) : status ? (
            <>
              {/* Step 1: Git Repos */}
              <section className="space-y-2.5 rounded-[14px] bg-[#F5F5F5] p-4 dark:bg-zinc-900">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <GitBranch size={15} strokeWidth={1.5} className="text-[#52525B] dark:text-zinc-400" />
                    <h3 className="text-[13px] font-semibold text-[#111111] dark:text-zinc-100">1. Kiểm tra Git repos</h3>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {reposClean ? (
                      <StatusBadge tone="success">Sạch &amp; đã push</StatusBadge>
                    ) : (
                      <StatusBadge tone="danger">
                        {[
                          status.dirtyRepoCount > 0 ? `${status.dirtyRepoCount} chưa commit` : null,
                          status.unpushedRepoCount > 0 ? `${status.unpushedRepoCount} chưa push` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </StatusBadge>
                    )}
                    {dirtyRepoIds.length > 0 ? (
                      <button
                        type="button"
                        disabled={fixBusy !== null}
                        onClick={() => void handleQuickWipSnapshot()}
                        className="btn btn-xs btn-primary"
                        title="Cất nhanh thay đổi vào WIP Snapshot & sinh kèm Breadcrumb Note"
                      >
                        {fixBusy === 'wip' ? (
                          <Loader2 size={12} className="animate-spin" />
                        ) : (
                          <Archive size={12} strokeWidth={1.5} />
                        )}
                        <span>Tạo WIP Snapshot / Stash nhanh</span>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      disabled={conflictBusy}
                      onClick={() => {
                        setConflictBusy(true)
                        void checkGitConflicts({ fetch: true })
                          .then((res) => {
                            onConflictChecked?.(res)
                            const byId = new Map(res.repos.map((item) => [item.repoId, item]))
                            setStatus((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    repos: prev.repos.map((r) => ({
                                      ...r,
                                      lastConflict: byId.get(r.id) ?? r.lastConflict ?? null,
                                    })),
                                  }
                                : prev,
                            )
                            onNotify(
                              res.summary.conflict > 0
                                ? `Phát hiện conflict ở ${res.summary.conflict} repo`
                                : 'Đã quét Conflict cho các repo',
                              res.summary.conflict > 0 ? 'err' : 'ok',
                            )
                          })
                          .catch((err) => onNotify(errorText(err), 'err'))
                          .finally(() => setConflictBusy(false))
                      }}
                      className="btn btn-xs btn-soft"
                    >
                      {conflictBusy ? <Loader2 size={12} className="animate-spin" /> : <GitCompareArrows size={12} strokeWidth={1.5} />}
                      <span>Quét Conflict</span>
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  {status.repos.map((repo) => {
                    const hasAhead = (repo.aheadCount ?? 0) > 0
                    const repoOk = repo.exists && !repo.dirty && !hasAhead
                    const expanded = expandedRepoId === repo.id
                    const conflictMeta = repo.lastConflict ? conflictStatusBadgeMeta(repo.lastConflict) : null
                    return (
                      <div key={repo.id} className="rounded-[10px] border border-[#EBEBEB] bg-white px-3 py-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0">
                            <p className="text-[12.5px] font-medium text-[#111111]">{repo.name}</p>
                            <p className="truncate font-mono text-[11px] text-[#71717A]">{repo.branch || '—'}</p>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {conflictMeta ? (
                              onOpenConflictModal && repo.lastConflict?.status !== 'clean' ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    onClose()
                                    onOpenConflictModal()
                                  }}
                                  className="cursor-pointer"
                                  title={`${conflictMeta.label} — bấm xem chi tiết`}
                                >
                                  <StatusBadge tone={conflictMeta.tone} surface="white">
                                    {conflictMeta.shortLabel}
                                  </StatusBadge>
                                </button>
                              ) : (
                                <StatusBadge tone={conflictMeta.tone} surface="white" title={conflictMeta.label}>
                                  {conflictMeta.shortLabel}
                                </StatusBadge>
                              )
                            ) : null}
                            {!repo.exists ? (
                              <StatusBadge tone="danger" surface="white">
                                Không thấy .git
                              </StatusBadge>
                            ) : repoOk ? (
                              <StatusBadge tone="success" surface="white">
                                An toàn
                              </StatusBadge>
                            ) : (
                              <>
                                {repo.dirty ? (
                                  <button
                                    type="button"
                                    onClick={() => setExpandedRepoId(expanded ? null : repo.id)}
                                    className="cursor-pointer"
                                    title="Xem danh sách file chưa commit"
                                  >
                                    <StatusBadge tone="danger" surface="white">
                                      {repo.dirtyFiles.length} file chưa commit
                                    </StatusBadge>
                                  </button>
                                ) : null}
                                {hasAhead ? (
                                  <StatusBadge tone="warning" surface="white">
                                    {repo.aheadCount} commit chưa push
                                    {repo.hasUpstream === false ? ' (chưa track)' : ''}
                                  </StatusBadge>
                                ) : null}
                              </>
                            )}
                          </div>
                        </div>
                        {expanded && repo.dirtyFiles.length > 0 ? (
                          <pre className="mt-2 max-h-28 overflow-y-auto rounded-lg bg-[#F5F5F5] px-2.5 py-1.5 font-mono text-[11px] text-[#3F3F46]">
                            {repo.dirtyFiles.slice(0, 12).join('\n')}
                            {repo.dirtyFiles.length > 12 ? `\n... +${repo.dirtyFiles.length - 12} file` : ''}
                          </pre>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              </section>

              {/* Step 2: Logwork 9h & Timers */}
              <section className="space-y-2.5 rounded-[14px] bg-[#F5F5F5] p-4 dark:bg-zinc-900">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Clock size={15} strokeWidth={1.5} className="text-[#52525B] dark:text-zinc-400" />
                    <h3 className="text-[13px] font-semibold text-[#111111] dark:text-zinc-100">2. Tiến độ Logwork &amp; Timer</h3>
                  </div>
                  {!status.logwork.ok ? (
                    <StatusBadge tone="warning">Chưa đọc được Jira</StatusBadge>
                  ) : status.logwork.complete ? (
                    <StatusBadge tone="success">
                      Đủ {formatHoursMinutes(status.logwork.loggedSeconds)} / {formatHoursMinutes(status.logwork.targetSeconds)}
                    </StatusBadge>
                  ) : (
                    <StatusBadge tone="warning">
                      Thiếu {formatHoursMinutes(status.logwork.missingSeconds)}
                    </StatusBadge>
                  )}
                </div>

                {status.logwork.ok && barSegs ? (
                  <div className="space-y-1.5">
                    <div className="meter">
                      {barSegs.loggedPct > 0 ? (
                        <span
                          className={barSegs.loggedTone === 'ok' ? 'fill-ok' : 'fill-progress'}
                          style={{ width: `${barSegs.loggedPct}%` }}
                        />
                      ) : null}
                      {barSegs.otPct > 0 ? <span className="fill-warn" style={{ width: `${barSegs.otPct}%` }} /> : null}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#52525B]">
                      <span className="tabular-nums">
                        Đã ghi <strong className="font-medium text-[#111111]">{formatHoursMinutes(status.logwork.loggedSeconds)}</strong> /{' '}
                        {formatHoursMinutes(status.logwork.targetSeconds)}
                      </span>
                      {!status.logwork.complete ? (
                        <button
                          type="button"
                          onClick={() => {
                            onClose()
                            onOpenDaily()
                          }}
                          className="btn btn-xs btn-primary"
                        >
                          Mở nhanh Mục B Logwork 9h
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : status.logwork.error ? (
                  <p className="text-[12px] text-[#71717A]">{status.logwork.error}</p>
                ) : null}

                {status.runningTimers.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-2 rounded-[10px] border border-[#EBEBEB] bg-white px-3 py-2 text-[12px] text-[#3F3F46] dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300">
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                      <input
                        type="checkbox"
                        checked={stopTimers}
                        onChange={(event) => setStopTimers(event.target.checked)}
                        className="h-3.5 w-3.5 accent-[#18181B]"
                      />
                      <span className="min-w-0 flex-1">
                        Đang chạy {status.runningTimers.length} timer:{' '}
                        <strong className="font-medium text-[#111111] dark:text-zinc-100">
                          {status.runningTimers.map((t) => t.label).join(', ')}
                        </strong>
                      </span>
                    </label>
                    <button
                      type="button"
                      disabled={fixBusy !== null}
                      onClick={() => void handleStopAllTimers()}
                      className="btn btn-xs btn-soft shrink-0"
                    >
                      {fixBusy === 'timers' ? <Loader2 size={12} className="animate-spin" /> : <Pause size={12} strokeWidth={1.5} />}
                      <span>Dừng tất cả Timer</span>
                    </button>
                  </div>
                ) : null}
              </section>

              {/* Step 3: Pending Reminders Today */}
              <section className="space-y-2 rounded-[14px] bg-[#F5F5F5] p-4 dark:bg-zinc-900">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Bell size={15} strokeWidth={1.5} className="text-[#52525B] dark:text-zinc-400" />
                    <h3 className="text-[13px] font-semibold text-[#111111] dark:text-zinc-100">
                      3. Nhắc việc chưa xong trong ngày
                    </h3>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {pendingReminders.length === 0 ? (
                      <StatusBadge tone="success">Không còn nhắc việc tồn</StatusBadge>
                    ) : (
                      <>
                        <StatusBadge tone="warning">{pendingReminders.length} nhắc việc</StatusBadge>
                        <button
                          type="button"
                          disabled={fixBusy !== null}
                          onClick={() => void handleDeferReminders()}
                          className="btn btn-xs btn-primary"
                        >
                          {fixBusy === 'reminders' ? (
                            <Loader2 size={12} className="animate-spin" />
                          ) : (
                            <Clock size={12} strokeWidth={1.5} />
                          )}
                          <span>Dời sang 09:00 sáng mai</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
                {pendingReminders.length > 0 ? (
                  <ul className="space-y-1">
                    {pendingReminders.slice(0, 4).map((rem) => (
                      <li
                        key={rem.id}
                        className="flex items-center justify-between gap-2 rounded-[10px] border border-[#EBEBEB] bg-white px-3 py-1.5 text-[12px] dark:border-zinc-800 dark:bg-zinc-950"
                      >
                        <span className="min-w-0 flex-1 truncate font-medium text-[#111111] dark:text-zinc-100">
                          {rem.title}
                        </span>
                        {rem.linkedIssueKey ? (
                          <span className="shrink-0 font-mono text-[10.5px] text-[#71717A]">#{rem.linkedIssueKey}</span>
                        ) : null}
                        <span className="shrink-0 tabular-nums text-[11px] text-[#71717A]">
                          {rem.remindAt.slice(11, 16) || rem.remindAt}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </section>

              {/* Step 4: Next Morning Focus Note */}
              <section className="space-y-2.5 rounded-[14px] bg-[#F5F5F5] p-4 dark:bg-zinc-900">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <DevNotesIcon size={15} strokeWidth={1.5} className="text-[#52525B] dark:text-zinc-400" />
                    <h3 className="text-[13px] font-semibold text-[#111111] dark:text-zinc-100">
                      4. Việc đầu tiên sáng mai ({shortDayLabel(status.nextWorkDay)})
                    </h3>
                  </div>
                  {status.existingCheckpoint ? (
                    <StatusBadge tone="success">Đã có ghi chú ghim</StatusBadge>
                  ) : null}
                </div>
                <input
                  value={nextTitle}
                  onChange={(event) => setNextTitle(event.target.value)}
                  placeholder="vd: Tiếp tục fix validate inventory & gửi MR cho Sam..."
                  className="field text-[12.5px]"
                />
                <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[#71717A]">
                  <span>Tự ghim lên Dev Notes vào ngày làm việc kế tiếp ({shortDayLabel(status.nextWorkDay)}).</span>
                  {activeIssueKey ? (
                    <button
                      type="button"
                      onClick={() => setLinkedKey((cur) => (cur === activeIssueKey ? null : activeIssueKey))}
                      className={`ml-auto rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                        linkedKey === activeIssueKey
                          ? 'border-[#18181B] bg-[#18181B] text-white'
                          : 'border-[#E2E2E2] bg-white text-[#52525B] hover:text-[#111111]'
                      }`}
                    >
                      {linkedKey === activeIssueKey ? `✓ #${activeIssueKey}` : `+ #${activeIssueKey}`}
                    </button>
                  ) : null}
                </div>
              </section>
            </>
          ) : null}
        </div>

        {/* Footer */}
        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-[#EBEBEB] bg-[#FAFAFA] px-5 py-3 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex items-center gap-1.5 text-[12px]">
            {status && warningCount === 0 ? (
              <>
                <CheckCircle2 size={15} strokeWidth={1.75} className="text-[#22C55E]" />
                <span className="font-medium text-[#166534]">Mọi thứ gọn gàng — sẵn sàng tắt máy!</span>
              </>
            ) : status ? (
              <>
                <AlertTriangle size={15} strokeWidth={1.5} className="text-[#D97706]" />
                <span className="text-[#92400E]">Còn {warningCount} mục nên xem trước khi rời bàn.</span>
              </>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="btn">
              Để sau
            </button>
            <button
              type="button"
              disabled={submitting || !status}
              onClick={() => void handleComplete()}
              className="btn btn-primary"
            >
              {submitting ? <Loader2 size={14} className="animate-spin" /> : <Moon size={14} strokeWidth={1.5} />}
              <span>Chốt &amp; Đóng máy</span>
            </button>
          </div>
        </footer>
      </div>
    </div>,
    document.body,
  )
}
