import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Archive,
  Clock,
  GitBranch,
  Loader2,
  RefreshCw,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react'
import {
  deleteWipSnapshot,
  errorText,
  listWipSnapshots,
  restoreWipSnapshot,
  saveWipSnapshot,
} from '../api/client'
import type { WipSnapshot, WipSnapshotListResponse } from '../types'
import { StatusBadge } from './StatusBadge'

type Props = {
  open: boolean
  initialTab?: 'save' | 'restore'
  activeIssueKey: string | null
  onClose: () => void
  onChanged: () => void
  onRestoredTask?: (taskKey: string) => void
  onNotify: (message: string, tone: 'ok' | 'err') => void
}

function formatTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
}

export function ContextSwitchModal({
  open,
  initialTab = 'save',
  activeIssueKey,
  onClose,
  onChanged,
  onRestoredTask,
  onNotify,
}: Props) {
  const [tab, setTab] = useState<'save' | 'restore'>(initialTab)
  const [data, setData] = useState<WipSnapshotListResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [taskKey, setTaskKey] = useState('')
  const [checkpoint, setCheckpoint] = useState('')
  const [selectedRepoIds, setSelectedRepoIds] = useState<string[]>([])
  const [includeUntracked, setIncludeUntracked] = useState(true)
  const [saving, setSaving] = useState(false)
  const [restoringId, setRestoringId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await listWipSnapshots()
      setData(res)
      const validIds = res.liveRepos.filter((repo) => repo.exists && !repo.message).map((repo) => repo.id)
      setSelectedRepoIds((prev) => (prev.length > 0 ? prev.filter((id) => validIds.includes(id)) : validIds))
    } catch (err) {
      setError(errorText(err))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!open) return
    setTab(initialTab)
    setTaskKey(activeIssueKey ?? '')
    setError(null)
    void load()
  }, [activeIssueKey, initialTab, load, open])

  useEffect(() => {
    if (!open) return
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, open])

  if (!open) return null

  const savedSnapshots = (data?.snapshots ?? []).filter((item) => item.status === 'saved')
  const restoredSnapshots = (data?.snapshots ?? []).filter((item) => item.status === 'restored').slice(0, 5)

  function toggleRepo(id: string) {
    setSelectedRepoIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]))
  }

  async function handleSave(event: React.FormEvent) {
    event.preventDefault()
    if (!checkpoint.trim()) {
      onNotify('Hãy ghi 1 dòng checkpoint để lát quay lại nhớ mạch làm việc', 'err')
      return
    }
    if (selectedRepoIds.length === 0) {
      onNotify('Chọn ít nhất 1 repo Git để lưu WIP', 'err')
      return
    }
    setSaving(true)
    setError(null)
    try {
      const snap = await saveWipSnapshot({
        taskKey: taskKey.trim() || null,
        checkpoint: checkpoint.trim(),
        repoIds: selectedRepoIds,
        includeUntracked,
      })
      const stashedCount = snap.repos.filter((r) => r.hadDirtyChanges).length
      onNotify(
        `Đã cất WIP ${snap.taskKey || ''} (${stashedCount} repo stash${snap.pausedTaskTimerKey ? ` · dừng timer ${snap.pausedTaskTimerKey}` : ''})`.trim(),
        'ok',
      )
      setCheckpoint('')
      onChanged()
      await load()
      setTab('restore')
    } catch (err) {
      setError(errorText(err))
    } finally {
      setSaving(false)
    }
  }

  async function handleRestore(snapshot: WipSnapshot) {
    setRestoringId(snapshot.id)
    setError(null)
    try {
      const res = await restoreWipSnapshot(snapshot.id)
      onChanged()
      await load()
      if (!res.ok || res.warnings.length > 0) {
        setError(res.warnings.join(' · ') || 'Khôi phục có cảnh báo — hãy kiểm tra git status.')
        onNotify('Khôi phục WIP có cảnh báo — xem chi tiết trong bảng', 'err')
        return
      }
      const resumeParts = [`Đã quay lại ${snapshot.taskKey || 'WIP'}: “${snapshot.checkpoint}”`]
      if (res.timerResumed) resumeParts.push(`bật lại timer ${res.timerResumed}`)
      onNotify(resumeParts.join(' · '), 'ok')
      if (snapshot.taskKey && onRestoredTask) {
        onRestoredTask(snapshot.taskKey)
      }
      onClose()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setRestoringId(null)
    }
  }

  async function handleDelete(id: string) {
    setDeletingId(id)
    try {
      await deleteWipSnapshot(id)
      onChanged()
      await load()
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setDeletingId(null)
    }
  }

  return createPortal(
    <div className="modal-backdrop z-50" onClick={onClose}>
      <div
        role="dialog"
        aria-label="Emergency Context Switch — Cất & Phục hồi WIP"
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-[640px] flex-col overflow-hidden rounded-[14px] border border-[#EBEBEB] bg-white text-[#111111]"
      >
        {/* Header */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EBEBEB] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#F5F5F5] text-[#111111]">
              <Archive size={16} strokeWidth={1.5} />
            </span>
            <div>
              <h2 className="text-[15px] font-semibold leading-tight text-[#111111]">
                Emergency Context Switch
              </h2>
              <p className="mt-0.5 text-[12px] text-[#71717A]">
                Cất sạch nhánh BE + FE, stash an toàn &amp; tạm dừng timer khi bị gọi fix gấp.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={loading}
              onClick={() => void load()}
              className="btn btn-xs"
              title="Làm mới trạng thái repo"
            >
              <RefreshCw size={12} strokeWidth={1.5} className={loading ? 'animate-spin' : ''} />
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

        {/* Tab Switcher */}
        <div className="flex items-center justify-between gap-2 border-b border-[#F4F4F5] px-5 py-2.5">
          <div className="seg-pill">
            <button type="button" aria-pressed={tab === 'save'} onClick={() => setTab('save')}>
              Tạm cất việc này
            </button>
            <button type="button" aria-pressed={tab === 'restore'} onClick={() => setTab('restore')}>
              Quay lại làm tiếp
              {savedSnapshots.length > 0 ? (
                <span className="ml-1.5 rounded-full bg-[#18181B] px-1.5 py-0.2 text-[10px] font-semibold tabular-nums text-white">
                  {savedSnapshots.length}
                </span>
              ) : null}
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {error ? (
            <div className="mb-4 rounded-[12px] border border-[var(--badge-danger-border)] bg-[var(--badge-danger-bg)] px-3.5 py-2.5 text-[12.5px] text-[var(--badge-danger-text)]">
              {error}
            </div>
          ) : null}

          {tab === 'save' ? (
            <form onSubmit={(event) => void handleSave(event)} className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-[150px_minmax(0,1fr)]">
                <label className="space-y-1">
                  <span className="label">Mã Jira (tùy chọn)</span>
                  <input
                    value={taskKey}
                    onChange={(event) => setTaskKey(event.target.value.toUpperCase())}
                    placeholder="ACME-1042"
                    className="field font-mono uppercase"
                  />
                </label>
                <label className="space-y-1">
                  <span className="label">Điểm dừng (Checkpoint) *</span>
                  <input
                    autoFocus
                    value={checkpoint}
                    onChange={(event) => setCheckpoint(event.target.value)}
                    placeholder="vd: Đang dở bước validate inventory dòng 120"
                    className="field"
                  />
                </label>
              </div>

              <div className="rounded-[14px] bg-[#F5F5F5] p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[12.5px] font-semibold text-[#111111]">Repo sẽ lưu nhánh &amp; stash</span>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11.5px] text-[#52525B]">
                    <input
                      type="checkbox"
                      checked={includeUntracked}
                      onChange={(event) => setIncludeUntracked(event.target.checked)}
                      className="h-3.5 w-3.5 accent-[#18181B]"
                    />
                    <span>Cất luôn file mới chưa track (-u)</span>
                  </label>
                </div>

                {loading && !data ? (
                  <p className="text-[12px] text-[#71717A]">Đang đọc repo...</p>
                ) : (
                  <div className="space-y-1.5">
                    {(data?.liveRepos ?? []).map((repo) => {
                      const disabled = !repo.exists || Boolean(repo.message)
                      const checked = selectedRepoIds.includes(repo.id)
                      return (
                        <label
                          key={repo.id}
                          className={`flex cursor-pointer items-center justify-between gap-2 rounded-[10px] border border-[#EBEBEB] bg-white px-3 py-2 ${
                            disabled ? 'opacity-50' : ''
                          }`}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <input
                              type="checkbox"
                              disabled={disabled}
                              checked={checked}
                              onChange={() => toggleRepo(repo.id)}
                              className="h-4 w-4 shrink-0 accent-[#18181B]"
                            />
                            <div className="min-w-0">
                              <p className="text-[12.5px] font-medium text-[#111111]">{repo.name}</p>
                              <p className="truncate font-mono text-[11px] text-[#71717A]">{repo.branch || '—'}</p>
                            </div>
                          </div>
                          {repo.dirty ? (
                            <StatusBadge tone="warning" surface="white">
                              {repo.dirtyFiles.length} file sẽ stash
                            </StatusBadge>
                          ) : (
                            <StatusBadge tier="neutral" tone="neutral" surface="white">
                              Lưu nhánh (sạch)
                            </StatusBadge>
                          )}
                        </label>
                      )
                    })}
                  </div>
                )}

                {data?.runningTaskTimer || data?.runningNoteTimer ? (
                  <div className="flex items-center gap-2 rounded-[10px] border border-[#EBEBEB] bg-white px-3 py-2 text-[12px] text-[#52525B]">
                    <Clock size={14} strokeWidth={1.5} className="shrink-0 text-[#1D8BF1]" />
                    <span>
                      Sẽ tự tạm dừng timer:{' '}
                      <strong className="font-medium text-[#111111]">
                        {[
                          data.runningTaskTimer ? `Task ${data.runningTaskTimer.key}` : null,
                          data.runningNoteTimer ? `Note “${data.runningNoteTimer.title}”` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </strong>
                    </span>
                  </div>
                ) : null}
              </div>

              <div className="flex justify-end gap-2">
                <button type="button" onClick={onClose} className="btn">
                  Hủy
                </button>
                <button type="submit" disabled={saving} className="btn btn-primary">
                  {saving ? <Loader2 size={14} className="animate-spin" /> : <Archive size={14} strokeWidth={1.5} />}
                  <span>Cất WIP &amp; Giải phóng repo</span>
                </button>
              </div>
            </form>
          ) : (
            <div className="space-y-4">
              {savedSnapshots.length === 0 ? (
                <div className="rounded-[14px] bg-[#F5F5F5] p-6 text-center">
                  <p className="text-[13px] font-medium text-[#111111]">Chưa có WIP Snapshot nào đang tạm cất.</p>
                  <p className="mt-1 text-[12px] text-[#71717A]">
                    Khi cần nhảy gấp sang fix bug Staging, chuyển sang tab “Tạm cất việc này” để lưu trạng thái hiện tại.
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {savedSnapshots.map((snap) => {
                    const busy = restoringId === snap.id
                    return (
                      <div key={snap.id} className="rounded-[14px] bg-[#F5F5F5] p-4 space-y-2.5">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {snap.taskKey ? <span className="key">{snap.taskKey}</span> : null}
                              <StatusBadge tone="info">Đang tạm cất</StatusBadge>
                              <span className="text-[11.5px] tabular-nums text-[#71717A]">
                                {formatTime(snap.createdAt)}
                              </span>
                            </div>
                            <p className="mt-1.5 text-[13.5px] font-medium text-[#111111]">“{snap.checkpoint}”</p>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleRestore(snap)}
                              className="btn btn-xs btn-primary"
                            >
                              {busy ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} strokeWidth={1.5} />}
                              <span>Quay lại làm tiếp</span>
                            </button>
                            <button
                              type="button"
                              disabled={deletingId === snap.id}
                              onClick={() => void handleDelete(snap.id)}
                              aria-label="Xóa bản ghi snapshot"
                              title="Xóa khỏi danh sách (không xóa stash trong Git)"
                              className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[#71717A] hover:bg-[#E4E4E7] hover:text-[#111111]"
                            >
                              <Trash2 size={12} strokeWidth={1.5} />
                            </button>
                          </div>
                        </div>

                        <div className="space-y-1">
                          {snap.repos.map((repo) => (
                            <div
                              key={repo.repoId}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[#EBEBEB] bg-white px-2.5 py-1.5 text-[11.5px]"
                            >
                              <span className="inline-flex min-w-0 items-center gap-1.5">
                                <GitBranch size={12} strokeWidth={1.5} className="shrink-0 text-[#52525B]" />
                                <strong className="font-medium text-[#111111]">{repo.repoName}</strong>
                                <span className="truncate font-mono text-[#71717A]">{repo.branch}</span>
                              </span>
                              <span className="shrink-0 text-[11px] text-[#52525B]">
                                {repo.hadDirtyChanges ? `${repo.dirtyFilesCount || 1} file đã stash` : 'Chỉ đổi nhánh'}
                              </span>
                            </div>
                          ))}
                        </div>

                        {snap.pausedTaskTimerKey || snap.pausedNoteTimerId ? (
                          <p className="text-[11.5px] text-[#52525B]">
                            Sẽ tự chạy tiếp timer: <strong className="font-medium text-[#111111]">{snap.pausedTaskTimerKey || 'Ghi chú'}</strong>
                          </p>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              )}

              {restoredSnapshots.length > 0 ? (
                <div className="border-t border-[#EBEBEB] pt-3 space-y-1.5">
                  <p className="text-[11.5px] font-medium text-[#71717A]">Đã khôi phục gần đây</p>
                  {restoredSnapshots.map((snap) => (
                    <div
                      key={snap.id}
                      className="flex items-center justify-between gap-2 rounded-[10px] border border-[#EBEBEB] bg-[#FAFAFA] px-3 py-2 text-[12px] text-[#71717A]"
                    >
                      <span className="min-w-0 truncate">
                        {snap.taskKey ? <strong className="mr-1.5 font-mono text-[#52525B]">{snap.taskKey}</strong> : null}
                        {snap.checkpoint}
                      </span>
                      <span className="shrink-0 text-[11px] tabular-nums">
                        {snap.restoredAt ? formatTime(snap.restoredAt) : ''}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}
