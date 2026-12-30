import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertTriangle,
  ArrowDownToLine,
  CheckCircle2,
  FileText,
  Loader2,
  RefreshCw,
  Send,
  Settings,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react'
import {
  errorText,
  getGoogleBacklog,
  pullGoogleTaskSpec,
  syncGoogleTaskResult,
} from '../api/client'
import type {
  GoogleBacklogResponse,
  GoogleBacklogTaskRow,
  GoogleDoRFieldKey,
  PullGoogleSpecResult,
  SyncGoogleResultDryRunResponse,
  SyncGoogleResultExecuteResponse,
} from '../types'
import { SlidingTabs } from '../components/SlidingTabs'

type HubFilter = 'ready' | 'testing' | 'dor_failed' | 'all'

const DOR_LABELS: Record<GoogleDoRFieldKey, string> = {
  objectiveAndNonScope: 'Objective & Non-Scope',
  targetFilesOrModules: 'Target Files / Modules',
  acceptanceCriteriaAndEdgeCases: 'AC & Edge Cases',
  agentMode: 'Agent Mode',
}

type Props = {
  reloadKey: number
  onNotify: (message: string, tone: 'ok' | 'err') => void
  onOpenSettings: () => void
}

export function GoogleBridgePage({ reloadKey, onNotify, onOpenSettings }: Props) {
  const [backlog, setBacklog] = useState<GoogleBacklogResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState<HubFilter>('all')

  const [pullingTaskId, setPullingTaskId] = useState<string | null>(null)
  const [pulledByTask, setPulledByTask] = useState<Record<string, PullGoogleSpecResult>>({})
  const [specPreviewModal, setSpecPreviewModal] = useState<PullGoogleSpecResult | null>(null)

  // Dry-Run & Sync Result Drawer state
  const [syncTarget, setSyncTarget] = useState<GoogleBacklogTaskRow | null>(null)
  const [statusDraft, setStatusDraft] = useState('')
  const [branchPrDraft, setBranchPrDraft] = useState('')
  const [acNotesDraft, setAcNotesDraft] = useState('')
  const [progressDraft, setProgressDraft] = useState('')
  const [appendDocLog, setAppendDocLog] = useState(true)
  const [dryRunLoading, setDryRunLoading] = useState(false)
  const [dryRunResult, setDryRunResult] = useState<SyncGoogleResultDryRunResponse | null>(null)
  const [executingSync, setExecutingSync] = useState(false)
  const [execResult, setExecResult] = useState<SyncGoogleResultExecuteResponse | null>(null)

  const loadBacklog = useCallback(
    async (refresh = false) => {
      setLoading(true)
      setError(null)
      try {
        const res = await getGoogleBacklog({ refresh })
        setBacklog(res)
      } catch (err) {
        const msg = errorText(err)
        setError(msg)
      } finally {
        setLoading(false)
      }
    },
    [],
  )

  useEffect(() => {
    void loadBacklog(false)
  }, [loadBacklog, reloadKey])

  const filteredTasks = useMemo(() => {
    const all = backlog?.tasks ?? []
    switch (filter) {
      case 'ready':
        return all.filter((t) => t.status.trim().toLowerCase() === 'ready')
      case 'testing':
        return all.filter((t) => {
          const st = t.status.trim().toLowerCase()
          return st === 'testing' || st === 'in review'
        })
      case 'dor_failed':
        return all.filter((t) => !t.dor.dorPassed && !t.dor.isNonGoal)
      default:
        return all
    }
  }, [backlog, filter])

  async function handlePullSpec(task: GoogleBacklogTaskRow) {
    if (pullingTaskId) return
    setPullingTaskId(task.taskId)
    try {
      const res = await pullGoogleTaskSpec(task.taskId)
      setPulledByTask((prev) => ({ ...prev, [task.taskId]: res }))
      onNotify(
        res.preservedExecutionNotes
          ? `Đã cập nhật ${res.specPath} (đã bảo toàn ## Execution Notes)`
          : `Đã kéo Spec vào ${res.specPath}`,
        'ok',
      )
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setPullingTaskId(null)
    }
  }

  const runDryRun = useCallback(
    async (
      task: GoogleBacklogTaskRow,
      drafts: {
        status: string
        branchPrTag: string
        acNotes: string
        progressSummary: string
        appendDocLog: boolean
      },
    ) => {
      setDryRunLoading(true)
      try {
        const preview = await syncGoogleTaskResult(task.taskId, {
          dryRun: true,
          status: drafts.status,
          branchPrTag: drafts.branchPrTag,
          acNotes: drafts.acNotes,
          progressSummary: drafts.progressSummary,
          appendDocLog: drafts.appendDocLog,
        })
        setDryRunResult(preview)
      } catch (err) {
        onNotify(errorText(err), 'err')
      } finally {
        setDryRunLoading(false)
      }
    },
    [onNotify],
  )

  function openSyncDrawer(task: GoogleBacklogTaskRow) {
    setSyncTarget(task)
    setStatusDraft(task.status)
    setBranchPrDraft(task.branchPrTag)
    setAcNotesDraft(task.acNotes)
    setProgressDraft('')
    setAppendDocLog(true)
    setDryRunResult(null)
    setExecResult(null)
    void runDryRun(task, {
      status: task.status,
      branchPrTag: task.branchPrTag,
      acNotes: task.acNotes,
      progressSummary: '',
      appendDocLog: true,
    })
  }

  async function handleExecuteSync(skipStepIds?: Array<'sheets_update' | 'docs_append'>) {
    if (!syncTarget || executingSync) return
    setExecutingSync(true)
    try {
      const res = await syncGoogleTaskResult(syncTarget.taskId, {
        dryRun: false,
        status: statusDraft,
        branchPrTag: branchPrDraft,
        acNotes: acNotesDraft,
        progressSummary: progressDraft,
        appendDocLog,
        skipStepIds,
      })
      setExecResult(res)
      if (res.ok) {
        onNotify(`Đã đồng bộ kết quả ${syncTarget.taskId} lên Google Sheets/Docs an toàn`, 'ok')
        await loadBacklog(true)
      } else {
        onNotify(`Đồng bộ một phần (${res.warnings.join(' · ')}) — có thể thử lại bước lỗi`, 'err')
      }
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setExecutingSync(false)
    }
  }

  return (
    <div className="scroll-stable flex h-full flex-col overflow-y-auto bg-white dark:bg-zinc-950">
      <header className="shrink-0 border-b border-[#EBEBEB] px-6 py-4 dark:border-zinc-800">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-[18px] font-semibold tracking-tight text-[#111111] dark:text-zinc-100">
                PO/PM Hub — Google Workspace Bridge
              </h1>
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
                <ShieldCheck size={11.5} />
                Zero-Leak Sanitizer
              </span>
            </div>
            <p className="mt-0.5 text-[12.5px] text-[#71717A] dark:text-zinc-400">
              {backlog
                ? `Sheet: ${backlog.spreadsheetId} (${backlog.sheetTabName}) · ${backlog.totalCount} task`
                : 'Đọc Backlog từ Google Sheets, kiểm tra Cổng DoR 4 trường, kéo Spec Google Docs và đồng bộ kết quả Dry-Run.'}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadBacklog(true)}
              className="btn btn-sm btn-soft"
            >
              <RefreshCw size={13.5} className={loading ? 'animate-spin' : ''} />
              <span>Làm mới Backlog</span>
            </button>
            <button type="button" onClick={onOpenSettings} className="btn btn-sm btn-ghost">
              <Settings size={13.5} />
              <span>Cài đặt Bridge</span>
            </button>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <SlidingTabs
            variant="pill"
            value={filter}
            ariaLabel="Lọc danh sách PO/PM Hub"
            onChange={(val) => setFilter(val as HubFilter)}
            options={[
              { id: 'all', label: `Tất cả (${backlog?.totalCount ?? 0})` },
              { id: 'ready', label: `Ready (${backlog?.readyCount ?? 0})` },
              { id: 'testing', label: `Testing (${backlog?.testingCount ?? 0})` },
              { id: 'dor_failed', label: `Chưa đạt DoR (${backlog?.dorFailedCount ?? 0})` },
            ]}
          />
        </div>
      </header>

      <main className="flex-1 p-6">
        {error ? (
          <div className="rounded-[14px] border border-rose-200 bg-rose-50/80 p-4 text-[13px] text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-200">
            <div className="font-semibold">Không thể tải PO/PM Backlog</div>
            <p className="mt-1 text-[12px] opacity-90">{error}</p>
            <button type="button" onClick={onOpenSettings} className="btn btn-xs btn-soft mt-2.5">
              Kiểm tra cấu hình Google Bridge
            </button>
          </div>
        ) : loading && !backlog ? (
          <div className="flex items-center gap-2 text-[13px] text-[#71717A]">
            <Loader2 size={15} className="animate-spin" />
            <span>Đang tải Backlog từ Google Sheets...</span>
          </div>
        ) : filteredTasks.length === 0 ? (
          <div className="rounded-[14px] border border-dashed border-[#D4D4D8] p-8 text-center text-[13px] text-[#71717A] dark:border-zinc-800">
            Không có task nào khớp bộ lọc hiện tại.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-[14px] border border-[#E4E4E7] dark:border-zinc-800">
            <table className="w-full border-collapse text-left text-[12.5px]">
              <thead>
                <tr className="border-b border-[#E4E4E7] bg-[#FAFAFA] text-[11.5px] font-semibold text-[#52525B] dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
                  <th className="px-3.5 py-2.5">Task</th>
                  <th className="px-3.5 py-2.5">Priority</th>
                  <th className="px-3.5 py-2.5">Trạng thái</th>
                  <th className="px-3.5 py-2.5">Cổng DoR (4 trường)</th>
                  <th className="px-3.5 py-2.5">Agent Mode</th>
                  <th className="px-3.5 py-2.5 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EBEBEB] dark:divide-zinc-800">
                {filteredTasks.map((task) => {
                  const pulled = pulledByTask[task.taskId]
                  const isPulling = pullingTaskId === task.taskId
                  return (
                    <tr key={task.taskId} className="hover:bg-[#FAFAFA] dark:hover:bg-zinc-900/50">
                      <td className="max-w-[340px] px-3.5 py-3 align-top">
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-[12px] font-semibold text-[#111111] dark:text-zinc-100">
                            {task.taskId}
                          </span>
                          <span className="text-[11px] text-[#71717A]">Row #{task.rowNumber}</span>
                        </div>
                        <div className="mt-0.5 font-medium text-[#27272A] dark:text-zinc-200">
                          {task.title}
                        </div>
                        {task.branchPrTag ? (
                          <div className="mt-1 font-mono text-[11px] text-[#52525B] dark:text-zinc-400">
                            {task.branchPrTag}
                          </div>
                        ) : null}
                        {pulled ? (
                          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                            <button
                              type="button"
                              onClick={() => setSpecPreviewModal(pulled)}
                              className="inline-flex items-center gap-1 rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[#111111] hover:underline dark:bg-zinc-800 dark:text-zinc-200"
                            >
                              <FileText size={11} />
                              Xem spec.md
                            </button>
                            {pulled.preservedExecutionNotes ? (
                              <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-medium text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300">
                                Đã giữ ## Execution Notes
                              </span>
                            ) : null}
                          </div>
                        ) : null}
                      </td>

                      <td className="px-3.5 py-3 align-top font-mono font-semibold tabular-nums text-[#111111] dark:text-zinc-100">
                        {task.priorityScore ?? '—'}
                      </td>

                      <td className="px-3.5 py-3 align-top">
                        <span className="inline-flex rounded-full border border-[#E4E4E7] bg-white px-2.5 py-0.5 text-[11.5px] font-medium text-[#27272A] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200">
                          {task.status}
                        </span>
                      </td>

                      <td className="px-3.5 py-3 align-top">
                        {task.dor.dorPassed ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11.5px] font-medium text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">
                            <CheckCircle2 size={12} />
                            4/4 Đạt
                          </span>
                        ) : (
                          <div className="space-y-1">
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-[11.5px] font-medium text-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
                              <AlertTriangle size={12} />
                              Thiếu {task.dor.missingFields.length} trường ({task.dor.passedCount}/4)
                            </span>
                            <div className="text-[11px] text-[#71717A] dark:text-zinc-400">
                              Thiếu: {task.dor.missingFields.map((f) => DOR_LABELS[f]).join(', ')}
                            </div>
                          </div>
                        )}
                      </td>

                      <td className="px-3.5 py-3 align-top">
                        {task.dor.extracted.agentMode ? (
                          <span className="rounded-md border border-[#E4E4E7] bg-[#FAFAFA] px-2 py-0.5 font-mono text-[11px] text-[#27272A] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                            {task.dor.extracted.agentMode}
                          </span>
                        ) : (
                          <span className="text-[11.5px] text-[#71717A]">—</span>
                        )}
                      </td>

                      <td className="px-3.5 py-3 align-top text-right">
                        <div className="inline-flex flex-wrap justify-end gap-1.5">
                          <button
                            type="button"
                            disabled={isPulling}
                            onClick={() => void handlePullSpec(task)}
                            className="btn btn-xs btn-soft"
                          >
                            {isPulling ? (
                              <Loader2 size={12} className="animate-spin" />
                            ) : (
                              <ArrowDownToLine size={12} />
                            )}
                            <span>Kéo Spec → Task Pack</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openSyncDrawer(task)}
                            className="btn btn-xs btn-primary"
                          >
                            <Send size={11.5} />
                            <span>Sync Kết quả</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </main>

      {/* Modal xem nhanh spec.md đã kéo */}
      {specPreviewModal
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              className="fixed inset-0 z-[140] flex items-center justify-center bg-black/45 p-4"
              onClick={() => setSpecPreviewModal(null)}
            >
              <div
                className="flex max-h-[82vh] w-full max-w-[680px] flex-col rounded-[16px] border border-[#E4E4E7] bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-950"
                onClick={(e) => e.stopPropagation()}
              >
                <header className="flex items-center justify-between border-b border-[#EBEBEB] px-4 py-3 dark:border-zinc-800">
                  <div>
                    <h3 className="text-[14px] font-semibold text-[#111111] dark:text-zinc-100">
                      {specPreviewModal.taskId} — spec.md
                    </h3>
                    <p className="font-mono text-[11px] text-[#71717A]">{specPreviewModal.specPath}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSpecPreviewModal(null)}
                    className="icon-btn icon-btn-sm"
                  >
                    <X size={15} />
                  </button>
                </header>
                <pre className="scroll-stable flex-1 overflow-auto whitespace-pre-wrap p-4 font-mono text-[12px] leading-relaxed text-[#27272A] dark:text-zinc-200">
                  {specPreviewModal.specMarkdown}
                </pre>
              </div>
            </div>,
            document.body,
          )
        : null}

      {/* Drawer Dry-Run Preview & Sync Kết quả */}
      {syncTarget
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label={`Dry-Run Sync ${syncTarget.taskId}`}
              className="fixed inset-0 z-[140] flex justify-end bg-black/45"
              onClick={() => setSyncTarget(null)}
            >
              <div
                className="panel-enter flex h-full w-full max-w-[640px] flex-col border-l border-[#E4E4E7] bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-950"
                onClick={(e) => e.stopPropagation()}
              >
                <header className="flex items-center justify-between border-b border-[#EBEBEB] px-4 py-3 dark:border-zinc-800">
                  <div>
                    <h3 className="text-[14.5px] font-semibold text-[#111111] dark:text-zinc-100">
                      Sync Kết quả (Dry-Run Preview) — {syncTarget.taskId}
                    </h3>
                    <p className="text-[11.5px] text-[#71717A] dark:text-zinc-400">
                      Ghi RAW đúng ô chỉ định (không đụng cột công thức Priority Score) sau khi qua Cloud Sanitizer.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSyncTarget(null)}
                    className="icon-btn icon-btn-sm"
                  >
                    <X size={16} />
                  </button>
                </header>

                <div className="scroll-stable flex-1 space-y-4 overflow-y-auto p-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="space-y-1 text-[12px]">
                      <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Trạng thái mới</span>
                      <input
                        value={statusDraft}
                        onChange={(e) => setStatusDraft(e.target.value)}
                        placeholder="Testing / Done"
                        className="field text-[12px]"
                      />
                    </label>
                    <label className="space-y-1 text-[12px]">
                      <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Branch / PR / Tag</span>
                      <input
                        value={branchPrDraft}
                        onChange={(e) => setBranchPrDraft(e.target.value)}
                        placeholder="feat/acme-001 (#24)"
                        className="field font-mono text-[12px]"
                      />
                    </label>
                  </div>

                  <label className="block space-y-1 text-[12px]">
                    <span className="font-medium text-[#3F3F46] dark:text-zinc-300">
                      Ghi chú AC / Kết quả test (cột Notes)
                    </span>
                    <textarea
                      rows={3}
                      value={acNotesDraft}
                      onChange={(e) => setAcNotesDraft(e.target.value)}
                      className="field min-h-[72px] font-mono text-[12px]"
                    />
                  </label>

                  <label className="block space-y-1 text-[12px]">
                    <span className="font-medium text-[#3F3F46] dark:text-zinc-300">
                      Tóm tắt nhật ký nối vào Google Docs
                    </span>
                    <input
                      value={progressDraft}
                      onChange={(e) => setProgressDraft(e.target.value)}
                      placeholder="612/612 tests PASS, verify:zero-leak PASS"
                      className="field text-[12px]"
                    />
                  </label>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] text-[#27272A] dark:text-zinc-200">
                      <input
                        type="checkbox"
                        checked={appendDocLog}
                        onChange={(e) => setAppendDocLog(e.target.checked)}
                      />
                      <span>Ghi kèm dòng tiến độ vào cuối Google Docs</span>
                    </label>

                    <button
                      type="button"
                      disabled={dryRunLoading}
                      onClick={() =>
                        void runDryRun(syncTarget, {
                          status: statusDraft,
                          branchPrTag: branchPrDraft,
                          acNotes: acNotesDraft,
                          progressSummary: progressDraft,
                          appendDocLog,
                        })
                      }
                      className="btn btn-xs btn-soft"
                    >
                      {dryRunLoading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                      <span>Cập nhật Xem trước (Dry-Run)</span>
                    </button>
                  </div>

                  {/* Kết quả Dry-Run Preview */}
                  {dryRunResult ? (
                    <section className="space-y-3 rounded-[12px] border border-[#E4E4E7] bg-[#FAFAFA] p-3.5 dark:border-zinc-800 dark:bg-zinc-900/70">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[12.5px] font-semibold text-[#111111] dark:text-zinc-100">
                          Bản xem trước sau Cloud Sanitizer
                        </span>
                        {dryRunResult.blocked ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2.5 py-0.5 text-[11px] font-semibold text-rose-800 dark:bg-rose-950/60 dark:text-rose-200">
                            <ShieldAlert size={12} />
                            CHẶN GHI ({dryRunResult.residualSecrets.length} residual secret)
                          </span>
                        ) : dryRunResult.redactedCount > 0 ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-medium text-amber-900 dark:bg-amber-950/60 dark:text-amber-200">
                            <ShieldCheck size={12} />
                            Đã tự động che {dryRunResult.redactedCount} mục nhạy cảm
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">
                            <CheckCircle2 size={12} />
                            Sạch 100% (0 secret)
                          </span>
                        )}
                      </div>

                      <div className="space-y-1.5">
                        {dryRunResult.cellDiffs.map((diff) => (
                          <div
                            key={diff.cellRef}
                            className="rounded-lg border border-[#E4E4E7] bg-white p-2 text-[11.5px] dark:border-zinc-800 dark:bg-zinc-950"
                          >
                            <div className="font-mono font-semibold text-[#111111] dark:text-zinc-100">
                              {diff.cellRef} ({diff.field}) · RAW
                            </div>
                            <div className="mt-0.5 font-mono text-[11px] text-[#71717A] line-through">
                              {diff.previousValue || '(trống)'}
                            </div>
                            <div className="mt-0.5 whitespace-pre-wrap font-mono text-[11px] text-emerald-800 dark:text-emerald-300">
                              {diff.nextValue || '(trống)'}
                            </div>
                          </div>
                        ))}
                      </div>

                      {dryRunResult.docAppendPreview ? (
                        <div className="rounded-lg border border-[#E4E4E7] bg-white p-2 text-[11.5px] dark:border-zinc-800 dark:bg-zinc-950">
                          <div className="font-semibold text-[#111111] dark:text-zinc-100">
                            Dòng nối cuối Google Docs:
                          </div>
                          <pre className="mt-1 whitespace-pre-wrap font-mono text-[11px] text-[#27272A] dark:text-zinc-300">
                            {dryRunResult.docAppendPreview}
                          </pre>
                        </div>
                      ) : null}
                    </section>
                  ) : null}

                  {execResult ? (
                    <section className="space-y-2 rounded-[12px] border border-[#E4E4E7] bg-white p-3 text-[12px] dark:border-zinc-800 dark:bg-zinc-950">
                      <div className="font-semibold">
                        Kết quả thực thi: {execResult.ok ? 'Hoàn tất' : 'Thành công một phần (Partial Success)'}
                      </div>
                      {execResult.steps.map((step) => (
                        <div key={step.id} className="flex items-center justify-between gap-2 text-[11.5px]">
                          <span>
                            <strong>{step.label}:</strong> {step.detail}
                          </span>
                          <span
                            className={`rounded px-1.5 py-0.5 font-mono text-[10.5px] ${
                              step.status === 'succeeded'
                                ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                                : step.status === 'failed'
                                  ? 'bg-rose-50 text-rose-800 dark:bg-rose-950/50 dark:text-rose-300'
                                  : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400'
                            }`}
                          >
                            {step.status}
                          </span>
                        </div>
                      ))}
                      {execResult.partialSuccess ? (
                        <button
                          type="button"
                          disabled={executingSync}
                          onClick={() => {
                            const succeededIds = execResult.steps
                              .filter((s) => s.status === 'succeeded')
                              .map((s) => s.id)
                            void handleExecuteSync(succeededIds)
                          }}
                          className="btn btn-xs btn-soft mt-1"
                        >
                          Thử lại riêng bước lỗi
                        </button>
                      ) : null}
                    </section>
                  ) : null}
                </div>

                <footer className="flex items-center justify-end gap-2 border-t border-[#EBEBEB] px-4 py-3 dark:border-zinc-800">
                  <button
                    type="button"
                    onClick={() => setSyncTarget(null)}
                    className="btn btn-sm btn-soft"
                  >
                    Đóng
                  </button>
                  <button
                    type="button"
                    disabled={executingSync || dryRunLoading || Boolean(dryRunResult?.blocked)}
                    onClick={() => void handleExecuteSync()}
                    className="btn btn-sm btn-primary"
                  >
                    {executingSync ? <Loader2 size={13.5} className="animate-spin" /> : <Send size={13.5} />}
                    <span>Thực thi Đồng bộ</span>
                  </button>
                </footer>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}
