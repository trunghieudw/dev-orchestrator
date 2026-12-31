import { useCallback, useEffect, useState } from 'react'
import {
  AlertTriangle,
  BookCheck,
  Bot,
  CalendarClock,
  Check,
  CheckCircle2,
  ClipboardCopy,
  FileCheck2,
  FolderGit2,
  GitBranch,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Settings,
  ShieldAlert,
  Trash2,
  XCircle,
} from 'lucide-react'
import {
  approveMcpLesson,
  cleanupMcpWorktree,
  createMcpSchedule,
  deleteMcpSchedule,
  dismissMcpLesson,
  errorText,
  getMcpConfig,
  getMcpReadyTasks,
  listMcpWorktrees,
  prepareMcpWorktree,
  runMcpScheduleNow,
} from '../api/client'
import { SlidingTabs } from '../components/SlidingTabs'
import type {
  McpInspectedWorktree,
  McpManagedWorktreeRecord,
  McpOrchestratorState,
  McpReadyTasksResponse,
  PrepareMcpWorktreeResponse,
} from '../types'

type HubTab = 'worktrees' | 'scheduler' | 'lessons' | 'reports'

type Props = {
  reloadKey: number
  onNotify: (message: string, tone: 'ok' | 'err') => void
  onOpenSettings: () => void
  onPlaybookApproved?: (noteId: string) => void
}

export function OrchestratorHubPage({
  reloadKey,
  onNotify,
  onOpenSettings,
  onPlaybookApproved,
}: Props) {
  const [tab, setTab] = useState<HubTab>('worktrees')
  const [state, setState] = useState<McpOrchestratorState | null>(null)
  const [readyTasks, setReadyTasks] = useState<McpReadyTasksResponse | null>(null)
  const [managedWorktrees, setManagedWorktrees] = useState<McpInspectedWorktree[]>([])
  const [worktreeRecords, setWorktreeRecords] = useState<McpManagedWorktreeRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [lastDispatch, setLastDispatch] = useState<PrepareMcpWorktreeResponse | null>(null)

  // Scheduler form
  const [schedTaskId, setSchedTaskId] = useState('ACME-001')
  const [schedAt, setSchedAt] = useState(() => new Date(Date.now() + 15 * 60_000).toISOString().slice(0, 16))

  const loadAll = useCallback(
    async (refreshTasks = false) => {
      setLoading(true)
      try {
        const [cfg, wtRes, readyRes] = await Promise.all([
          getMcpConfig(),
          listMcpWorktrees(),
          getMcpReadyTasks({ refresh: refreshTasks }).catch(() => null),
        ])
        setState(cfg)
        setManagedWorktrees(wtRes.managed)
        setWorktreeRecords(wtRes.records)
        if (readyRes) setReadyTasks(readyRes)
      } catch (err) {
        onNotify(errorText(err), 'err')
      } finally {
        setLoading(false)
      }
    },
    [onNotify],
  )

  useEffect(() => {
    void loadAll(false)
  }, [loadAll, reloadKey])

  async function handlePrepareWorktree(taskId: string, title?: string) {
    if (busyKey) return
    setBusyKey(`prep:${taskId}`)
    try {
      const res = await prepareMcpWorktree({ taskId, title })
      setLastDispatch(res)
      onNotify(
        res.reused
          ? `Đã sẵn sàng dùng lại worktree ${res.worktreePath}`
          : `Đã tạo worktree cô lập ${res.branchName} cho ${res.taskId}`,
        'ok',
      )
      await loadAll(false)
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setBusyKey(null)
    }
  }

  async function handleCopyDispatchPrompt(taskId: string, customPrompt?: string) {
    const prompt =
      customPrompt ||
      (lastDispatch?.taskId === taskId
        ? lastDispatch.dispatchPrompt
        : `Thực thi ${taskId} qua MCP dev-orchestrator (get_task_context -> prepare_worktree -> 4 cổng -> report_task_result). Không push main, không --force, không merge PR.`)
    try {
      await navigator.clipboard.writeText(prompt)
      onNotify(`Đã copy Dispatch Prompt cho ${taskId}`, 'ok')
    } catch {
      onNotify('Không copy được clipboard', 'err')
    }
  }

  async function handleCleanupWorktree(taskId: string, repoId?: string) {
    if (busyKey) return
    setBusyKey(`rm:${taskId}`)
    try {
      const res = await cleanupMcpWorktree(taskId, repoId)
      onNotify(
        res.removed ? `Đã dọn sạch worktree của ${taskId}` : `Worktree ${taskId} đã không còn tồn tại`,
        'ok',
      )
      await loadAll(false)
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setBusyKey(null)
    }
  }

  async function handleCreateSchedule() {
    if (!schedTaskId.trim() || busyKey) return
    setBusyKey('sched:create')
    try {
      const iso = schedAt ? new Date(schedAt).toISOString() : new Date().toISOString()
      await createMcpSchedule({ taskId: schedTaskId.trim().toUpperCase(), scheduledAt: iso })
      onNotify(`Đã hẹn giờ chuẩn bị cho ${schedTaskId.trim().toUpperCase()}`, 'ok')
      await loadAll(false)
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setBusyKey(null)
    }
  }

  async function handleRunScheduleNow(id: string) {
    if (busyKey) return
    setBusyKey(`sched:run:${id}`)
    try {
      const res = await runMcpScheduleNow(id)
      onNotify(
        res.status === 'ready_for_dispatch'
          ? `${res.taskId}: Ready for Dispatch`
          : `${res.taskId}: ${res.message || res.status}`,
        res.status === 'ready_for_dispatch' ? 'ok' : 'err',
      )
      await loadAll(false)
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setBusyKey(null)
    }
  }

  async function handleDeleteSchedule(id: string) {
    if (busyKey) return
    setBusyKey(`sched:del:${id}`)
    try {
      await deleteMcpSchedule(id)
      await loadAll(false)
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setBusyKey(null)
    }
  }

  async function handleApproveLesson(id: string) {
    if (busyKey) return
    setBusyKey(`lesson:ok:${id}`)
    try {
      const res = await approveMcpLesson(id)
      onNotify(`Đã duyệt lưu Playbook note "${res.note.title}"`, 'ok')
      await loadAll(false)
      onPlaybookApproved?.(res.note.id)
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setBusyKey(null)
    }
  }

  async function handleDismissLesson(id: string) {
    if (busyKey) return
    setBusyKey(`lesson:no:${id}`)
    try {
      await dismissMcpLesson(id)
      onNotify('Đã bỏ qua bài học đề xuất', 'ok')
      await loadAll(false)
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setBusyKey(null)
    }
  }

  const pendingLessons = (state?.pendingLessons ?? []).filter((l) => l.status === 'pending')
  const archivedLessons = (state?.pendingLessons ?? []).filter((l) => l.status !== 'pending')
  const schedules = state?.schedules ?? []
  const reports = state?.lastReports ?? []

  return (
    <div className="scroll-stable h-full overflow-y-auto px-6 py-5">
      <div className="mx-auto max-w-6xl space-y-4">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#18181B] text-white dark:bg-zinc-100 dark:text-zinc-900">
              <Bot size={18} />
            </div>
            <div>
              <h1 className="text-[18px] font-semibold tracking-tight text-[#111111] dark:text-zinc-100">
                Agent Loop &amp; Worktree Orchestrator
              </h1>
              <p className="text-[12.5px] text-[#71717A] dark:text-zinc-400">
                Điều phối Antigravity MCP Bridge, Git worktree cô lập (PORT=0), lịch hẹn DoR và duyệt bài học chống nhiễm bẩn bộ nhớ.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadAll(true)}
              disabled={loading}
              className="btn btn-sm btn-soft"
            >
              <RefreshCw size={13.5} className={loading ? 'animate-spin' : ''} />
              <span>Làm mới</span>
            </button>
            <button type="button" onClick={onOpenSettings} className="btn btn-sm btn-ghost">
              <Settings size={13.5} />
              <span>Cài đặt MCP</span>
            </button>
          </div>
        </header>

        <SlidingTabs
          value={tab}
          onChange={(next) => setTab(next as HubTab)}
          options={[
            { id: 'worktrees', label: `Worktrees & Dispatch (${worktreeRecords.length})` },
            { id: 'scheduler', label: `Lịch chuẩn bị (${schedules.length})` },
            { id: 'lessons', label: `Duyệt Bài học (${pendingLessons.length})` },
            { id: 'reports', label: `Báo cáo gần đây (${reports.length})` },
          ]}
        />

        {tab === 'worktrees' ? (
          <div className="space-y-4">
            {lastDispatch ? (
              <section className="panel space-y-2 border-emerald-200 bg-emerald-50/40 p-4 dark:border-emerald-900/60 dark:bg-emerald-950/20">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-emerald-900 dark:text-emerald-200">
                    <CheckCircle2 size={15} />
                    <span>
                      Worktree đã sẵn sàng cho {lastDispatch.taskId} ({lastDispatch.branchName})
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopyDispatchPrompt(lastDispatch.taskId, lastDispatch.dispatchPrompt)}
                    className="btn btn-xs btn-primary"
                  >
                    <ClipboardCopy size={12.5} />
                    <span>Copy Dispatch Prompt</span>
                  </button>
                </div>
                <p className="font-mono text-[11.5px] text-emerald-800 dark:text-emerald-300">
                  {lastDispatch.worktreePath} · {lastDispatch.runtimeHints.envCommandHint}
                </p>
              </section>
            ) : null}

            {/* Hàng đợi Task Ready + Cổng DoR & Supervised Autonomy */}
            <section className="panel space-y-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-[13.5px] font-semibold text-[#111111] dark:text-zinc-100">
                    Hàng đợi Task sẵn sàng (DoR &amp; Agent Mode)
                  </h2>
                  <p className="text-[11.5px] text-[#71717A] dark:text-zinc-400">
                    {readyTasks?.note
                      ? readyTasks.note
                      : 'Chỉ task đạt 4/4 DoR mới được mở worktree. Task supervised / supervised-strict luôn chờ 1-Click Dispatch.'}
                  </p>
                </div>
                {readyTasks ? (
                  <span className="rounded-full bg-[#F4F4F5] px-2.5 py-0.5 text-[11.5px] font-medium text-[#52525B] dark:bg-zinc-800 dark:text-zinc-300">
                    Provider: {readyTasks.provider} · Ready: {readyTasks.readyCount} · Auto-safe: {readyTasks.autoSafeReadyCount}
                  </span>
                ) : null}
              </div>

              {readyTasks && readyTasks.tasks.length > 0 ? (
                <div className="divide-y divide-[#EBEBEB] dark:divide-zinc-800">
                  {readyTasks.tasks.map((task) => (
                    <div key={task.taskId} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-[12px] font-semibold text-[#111111] dark:text-zinc-100">
                            {task.taskId}
                          </span>
                          <span className="rounded bg-[#F4F4F5] px-1.5 py-0.5 text-[10.5px] font-medium text-[#52525B] dark:bg-zinc-800 dark:text-zinc-300">
                            {task.status}
                          </span>
                          {task.dor.dorPassed ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10.5px] font-medium text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">
                              <Check size={10.5} />
                              DoR 4/4
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[10.5px] font-medium text-amber-800 dark:bg-amber-950/50 dark:text-amber-200">
                              <AlertTriangle size={10.5} />
                              Thiếu DoR ({task.dor.passedCount}/4)
                            </span>
                          )}
                          {task.agentMode === 'auto-safe' ? (
                            <span className="rounded-full bg-sky-50 px-2 py-0.5 text-[10.5px] font-medium text-sky-800 dark:bg-sky-950/50 dark:text-sky-300">
                              auto-safe
                            </span>
                          ) : (
                            <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10.5px] font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                              {task.agentMode || 'unspecified'} · 1-Click Dispatch
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 truncate text-[12.5px] text-[#3F3F46] dark:text-zinc-300">
                          {task.title}
                        </p>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <button
                          type="button"
                          disabled={!task.dor.dorPassed || busyKey !== null}
                          onClick={() => void handlePrepareWorktree(task.taskId, task.title)}
                          className="btn btn-xs btn-primary"
                          title={
                            task.dor.dorPassed
                              ? 'Tạo Git worktree cô lập bên ngoài repo chính'
                              : `Chặn mở worktree vì thiếu: ${task.dor.missingFields.join(', ')}`
                          }
                        >
                          {busyKey === `prep:${task.taskId}` ? (
                            <Loader2 size={12.5} className="animate-spin" />
                          ) : (
                            <FolderGit2 size={12.5} />
                          )}
                          <span>Chuẩn bị Worktree (1-Click)</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="py-3 text-[12.5px] text-[#71717A] dark:text-zinc-400">
                  Chưa có task nào trong hàng đợi từ nguồn Provider hiện tại. Bạn vẫn có thể hẹn giờ hoặc tạo worktree theo mã task ở tab Lịch chuẩn bị.
                </p>
              )}
            </section>

            {/* Danh sách Git Worktrees cô lập */}
            <section className="panel space-y-3 p-4">
              <h2 className="text-[13.5px] font-semibold text-[#111111] dark:text-zinc-100">
                Git Worktrees đang quản lý (Cô lập ngoài repo chính)
              </h2>

              {worktreeRecords.length === 0 && managedWorktrees.length === 0 ? (
                <p className="py-3 text-[12.5px] text-[#71717A] dark:text-zinc-400">
                  Chưa có worktree cô lập nào được tạo.
                </p>
              ) : (
                <div className="divide-y divide-[#EBEBEB] dark:divide-zinc-800">
                  {(worktreeRecords.length > 0
                    ? worktreeRecords.map((rec) => {
                        const live = managedWorktrees.find(
                          (m) => m.taskId === rec.taskId && m.repoId === rec.repoId,
                        )
                        return {
                          taskId: rec.taskId,
                          repoId: rec.repoId,
                          repoName: rec.repoName,
                          branchName: rec.branchName,
                          worktreePath: rec.worktreePath,
                          dispatchMode: rec.dispatchMode,
                          dirty: live?.dirty ?? false,
                        }
                      })
                    : managedWorktrees.map((m) => ({
                        taskId: m.taskId || 'TASK',
                        repoId: m.repoId,
                        repoName: m.repoName,
                        branchName: m.branch || 'HEAD',
                        worktreePath: m.path,
                        dispatchMode: 'supervised_1click_only' as const,
                        dirty: m.dirty,
                      }))
                  ).map((item) => (
                    <div
                      key={`${item.repoId}:${item.taskId}`}
                      className="flex flex-wrap items-center justify-between gap-3 py-2.5"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-[12.5px] font-semibold text-[#111111] dark:text-zinc-100">
                            {item.taskId}
                          </span>
                          <span className="inline-flex items-center gap-1 rounded bg-[#F4F4F5] px-1.5 py-0.5 font-mono text-[11px] text-[#3F3F46] dark:bg-zinc-800 dark:text-zinc-300">
                            <GitBranch size={11} />
                            {item.branchName}
                          </span>
                          <span className="text-[11px] text-[#71717A] dark:text-zinc-400">
                            {item.repoName}
                          </span>
                          {item.dirty ? (
                            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10.5px] font-medium text-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
                              Dirty (chặn xóa)
                            </span>
                          ) : null}
                        </div>
                        <p className="truncate font-mono text-[11px] text-[#71717A] dark:text-zinc-400">
                          {item.worktreePath}
                        </p>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleCopyDispatchPrompt(item.taskId)}
                          className="btn btn-xs btn-soft"
                        >
                          <ClipboardCopy size={12.5} />
                          <span>Copy Dispatch Prompt</span>
                        </button>
                        <button
                          type="button"
                          disabled={item.dirty || busyKey !== null}
                          onClick={() => void handleCleanupWorktree(item.taskId, item.repoId)}
                          className="btn btn-xs btn-ghost text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                          title={
                            item.dirty
                              ? 'Không thể xóa worktree đang có thay đổi chưa commit'
                              : 'Xóa sạch worktree (không dùng --force)'
                          }
                        >
                          {busyKey === `rm:${item.taskId}` ? (
                            <Loader2 size={12.5} className="animate-spin" />
                          ) : (
                            <Trash2 size={12.5} />
                          )}
                          <span>Dọn Worktree sạch</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        ) : tab === 'scheduler' ? (
          <div className="space-y-4">
            <section className="panel space-y-3 p-4">
              <h2 className="text-[13.5px] font-semibold text-[#111111] dark:text-zinc-100">
                Hẹn giờ chuẩn bị Task Pack &amp; Worktree (Execution Scheduler)
              </h2>
              <div className="flex flex-wrap items-end gap-3">
                <label className="space-y-1 text-[12px]">
                  <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Mã Task</span>
                  <input
                    value={schedTaskId}
                    onChange={(e) => setSchedTaskId(e.target.value)}
                    placeholder="ACME-001"
                    className="field w-40 font-mono text-[12px]"
                  />
                </label>
                <label className="space-y-1 text-[12px]">
                  <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Khung giờ hẹn</span>
                  <input
                    type="datetime-local"
                    value={schedAt}
                    onChange={(e) => setSchedAt(e.target.value)}
                    className="field text-[12px]"
                  />
                </label>
                <button
                  type="button"
                  disabled={busyKey !== null || !schedTaskId.trim()}
                  onClick={() => void handleCreateSchedule()}
                  className="btn btn-sm btn-primary"
                >
                  <Plus size={13.5} />
                  <span>Thêm lịch hẹn</span>
                </button>
              </div>
            </section>

            <section className="panel divide-y divide-[#EBEBEB] p-4 dark:divide-zinc-800">
              {schedules.length === 0 ? (
                <p className="py-3 text-[12.5px] text-[#71717A] dark:text-zinc-400">
                  Chưa có lịch hẹn nào trong `data/mcp-orchestrator.json`.
                </p>
              ) : (
                schedules.map((item) => (
                  <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <CalendarClock size={13.5} className="text-[#52525B] dark:text-zinc-400" />
                        <span className="font-mono text-[12.5px] font-semibold text-[#111111] dark:text-zinc-100">
                          {item.taskId}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                            item.status === 'ready_for_dispatch'
                              ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                              : item.status === 'dor_blocked' || item.status === 'error'
                                ? 'bg-rose-50 text-rose-800 dark:bg-rose-950/50 dark:text-rose-300'
                                : 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300'
                          }`}
                        >
                          {item.status}
                        </span>
                        <span className="text-[11px] text-[#71717A] dark:text-zinc-400">
                          {new Date(item.scheduledAt).toLocaleString()}
                        </span>
                      </div>
                      {item.message ? (
                        <p className="text-[12px] text-[#52525B] dark:text-zinc-300">{item.message}</p>
                      ) : null}
                      {item.missingFields.length > 0 ? (
                        <p className="text-[11.5px] text-rose-600 dark:text-rose-400">
                          Thiếu trường DoR: {item.missingFields.join(', ')}
                        </p>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() => void handleRunScheduleNow(item.id)}
                        className="btn btn-xs btn-soft"
                      >
                        {busyKey === `sched:run:${item.id}` ? (
                          <Loader2 size={12.5} className="animate-spin" />
                        ) : (
                          <Play size={12.5} />
                        )}
                        <span>Chạy thử ngay</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() => void handleDeleteSchedule(item.id)}
                        className="btn btn-xs btn-ghost text-rose-600 dark:text-rose-400"
                      >
                        <Trash2 size={12.5} />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </section>
          </div>
        ) : tab === 'lessons' ? (
          <div className="space-y-4">
            <section className="panel space-y-3 p-4">
              <div className="flex items-start gap-2">
                <ShieldAlert size={16} className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" />
                <div>
                  <h2 className="text-[13.5px] font-semibold text-[#111111] dark:text-zinc-100">
                    Hàng đợi Bài học chờ duyệt (Anti-Memory Poisoning · DO-039)
                  </h2>
                  <p className="text-[12px] text-[#71717A] dark:text-zinc-400">
                    AI Agent chỉ được đề xuất vào hàng đợi này khi <code>verificationStatus === &quot;PASS&quot;</code>, PASS 100% test và <code>verify:zero-leak</code>. Không tự ghi thẳng vào Sổ tay.
                  </p>
                </div>
              </div>

              {pendingLessons.length === 0 ? (
                <p className="py-3 text-[12.5px] text-[#71717A] dark:text-zinc-400">
                  Không có bài học nào đang chờ duyệt.
                </p>
              ) : (
                <div className="space-y-3">
                  {pendingLessons.map((lesson) => (
                    <div
                      key={lesson.id}
                      className="rounded-[12px] border border-[#E4E4E7] bg-[#FAFAFA] p-3.5 dark:border-zinc-800 dark:bg-zinc-900/60"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-[11.5px] font-semibold text-[#111111] dark:text-zinc-100">
                              {lesson.taskId}
                            </span>
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10.5px] font-medium text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">
                              <FileCheck2 size={10.5} />
                              PASS · Tests {lesson.testsPassed}/{lesson.testsTotal} · Zero-Leak
                            </span>
                            <span className="font-mono text-[11px] text-[#71717A] dark:text-zinc-400">
                              #{lesson.commitSha.slice(0, 8)}
                            </span>
                          </div>
                          <h3 className="text-[13.5px] font-semibold text-[#111111] dark:text-zinc-100">
                            {lesson.title}
                          </h3>
                          <p className="whitespace-pre-wrap text-[12px] leading-relaxed text-[#3F3F46] dark:text-zinc-300">
                            {lesson.body}
                          </p>
                        </div>

                        <div className="flex shrink-0 items-center gap-2">
                          <button
                            type="button"
                            disabled={busyKey !== null}
                            onClick={() => void handleApproveLesson(lesson.id)}
                            className="btn btn-xs btn-primary"
                          >
                            {busyKey === `lesson:ok:${lesson.id}` ? (
                              <Loader2 size={12.5} className="animate-spin" />
                            ) : (
                              <BookCheck size={12.5} />
                            )}
                            <span>Duyệt lưu Sổ tay (1-click)</span>
                          </button>
                          <button
                            type="button"
                            disabled={busyKey !== null}
                            onClick={() => void handleDismissLesson(lesson.id)}
                            className="btn btn-xs btn-ghost"
                          >
                            <XCircle size={12.5} />
                            <span>Bỏ qua</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {archivedLessons.length > 0 ? (
              <section className="panel space-y-2 p-4">
                <h3 className="text-[12.5px] font-semibold text-[#52525B] dark:text-zinc-400">
                  Lịch sử đã xử lý ({archivedLessons.length})
                </h3>
                <div className="divide-y divide-[#EBEBEB] text-[12px] dark:divide-zinc-800">
                  {archivedLessons.map((item) => (
                    <div key={item.id} className="flex items-center justify-between gap-2 py-2">
                      <span className="truncate text-[#27272A] dark:text-zinc-300">
                        <strong className="font-mono">{item.taskId}</strong> · {item.title}
                      </span>
                      <span className="shrink-0 rounded bg-[#F4F4F5] px-2 py-0.5 text-[11px] text-[#52525B] dark:bg-zinc-800 dark:text-zinc-300">
                        {item.status === 'approved' ? 'Đã lưu Playbook' : 'Đã bỏ qua'}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            ) : null}
          </div>
        ) : (
          <section className="panel divide-y divide-[#EBEBEB] p-4 dark:divide-zinc-800">
            {reports.length === 0 ? (
              <p className="py-3 text-[12.5px] text-[#71717A] dark:text-zinc-400">
                Chưa có báo cáo `report_task_result` nào được ghi nhận.
              </p>
            ) : (
              reports.map((rpt) => (
                <div key={rpt.id} className="space-y-1 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[12.5px] font-semibold text-[#111111] dark:text-zinc-100">
                        {rpt.taskId}
                      </span>
                      <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10.5px] font-medium text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">
                        {rpt.verificationStatus} · {rpt.testsPassed}/{rpt.testsTotal} · ZeroLeak={String(rpt.zeroLeakPassed)}
                      </span>
                      <span className="font-mono text-[11px] text-[#71717A] dark:text-zinc-400">
                        #{rpt.commitSha.slice(0, 8)}
                      </span>
                    </div>
                    <span className="rounded bg-[#F4F4F5] px-2 py-0.5 text-[11px] text-[#52525B] dark:bg-zinc-800 dark:text-zinc-300">
                      Sheets: {rpt.sheetSyncStatus}
                      {rpt.redactedCount > 0 ? ` · Che ${rpt.redactedCount} mục nhạy cảm` : ''}
                    </span>
                  </div>
                  {rpt.summary ? (
                    <p className="text-[12px] text-[#3F3F46] dark:text-zinc-300">{rpt.summary}</p>
                  ) : null}
                </div>
              ))
            )}
          </section>
        )}
      </div>
    </div>
  )
}
