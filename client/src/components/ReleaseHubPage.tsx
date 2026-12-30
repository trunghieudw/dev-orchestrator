import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  Edit3,
  ExternalLink,
  Layers,
  ListChecks,
  Loader2,
  PackageCheck,
  RefreshCw,
  Rocket,
  Send,
  ShieldAlert,
  ShieldCheck,
  SkipForward,
  X,
  XCircle,
} from 'lucide-react'
import {
  createReleaseBuildSubtasks,
  errorText,
  generateProdDeployPack,
  getReleaseReadiness,
  patchReleaseManifestProd,
  previewReleaseBuildSubtasks,
} from '../api/client'
import type {
  AggregatedReleaseService,
  BuildSubtasksExecutionResult,
  BuildSubtasksPreviewResponse,
  DorStatus,
  ProdDeployPackResult,
  ReleaseCandidateStoryView,
  ReleaseReadinessResponse,
} from '../types'
import { HotfixRollbackTab } from './HotfixRollbackTab'
import { SelectDropdown } from './SelectDropdown'
import { SlidingTabs } from './SlidingTabs'
import { StatusBadge } from './StatusBadge'

type Props = {
  reloadKey: number
  initialTab?: 'release-pack' | 'hotfix'
  onOpenTask: (key: string) => void
  onOpenPlaybookNote?: (noteId: string) => void
  onOpenSettings?: () => void
  onJiraChanged?: () => void
  onNotify: (message: string, tone: 'ok' | 'err') => void
}

type HubTab = 'release-pack' | 'hotfix'

function dorBadgeMeta(status: DorStatus): { tone: 'success' | 'warning' | 'danger'; label: string } {
  if (status === 'ready') return { tone: 'success', label: 'DoR ĐẠT' }
  if (status === 'warning') return { tone: 'warning', label: 'CẢNH BÁO' }
  return { tone: 'danger', label: 'CHƯA ĐẠT' }
}

export function ReleaseHubPage({
  reloadKey,
  initialTab = 'release-pack',
  onOpenTask,
  onOpenPlaybookNote,
  onOpenSettings,
  onJiraChanged,
  onNotify,
}: Props) {
  const [tab, setTab] = useState<HubTab>(initialTab)

  useEffect(() => {
    setTab(initialTab)
  }, [initialTab])
  const [readiness, setReadiness] = useState<ReleaseReadinessResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [selectedIssueKeys, setSelectedIssueKeys] = useState<string[]>([])
  const [stagingExpanded, setStagingExpanded] = useState(false)

  // Inline DoR Quick-Fix state
  const [editingService, setEditingService] = useState<AggregatedReleaseService | null>(null)
  const [editStoryKey, setEditStoryKey] = useState<string>('')
  const [editDeployOrder, setEditDeployOrder] = useState<string>('1')
  const [editPrevProdTag, setEditPrevProdTag] = useState<string>('')
  const [editQcTag, setEditQcTag] = useState<string>('')
  const [editBuildProfile, setEditBuildProfile] = useState<string>('')
  const [editDeployTarget, setEditDeployTarget] = useState<string>('')
  const [editDependsOn, setEditDependsOn] = useState<string>('')
  const [editMigrationRollback, setEditMigrationRollback] = useState<string>('')
  const [editNotesInternal, setEditNotesInternal] = useState<string>('')
  const [editNotesUser, setEditNotesUser] = useState<string>('')
  const [savingInline, setSavingInline] = useState(false)

  // Modal 1: Bulk Subtask [Build]
  const [buildModalOpen, setBuildModalOpen] = useState(false)
  const [parentIssueKey, setParentIssueKey] = useState('ACME-1100')
  const [releaseTitleInput, setReleaseTitleInput] = useState('')
  const [issueTypeId, setIssueTypeId] = useState('')
  const [assigneeUsername, setAssigneeUsername] = useState('')
  const [inheritComponents, setInheritComponents] = useState(true)
  const [inheritPriority, setInheritPriority] = useState(true)
  const [buildPreviewLoading, setBuildPreviewLoading] = useState(false)
  const [buildPreview, setBuildPreview] = useState<BuildSubtasksPreviewResponse | null>(null)
  const [buildExecuting, setBuildExecuting] = useState(false)
  const [buildExecResult, setBuildExecResult] = useState<BuildSubtasksExecutionResult | null>(null)

  // Modal 2: [PROD Deploy] Pack
  const [packModalOpen, setPackModalOpen] = useState(false)
  const [packLoading, setPackLoading] = useState(false)
  const [packTitleInput, setPackTitleInput] = useState('')
  const [packPublishKey, setPackPublishKey] = useState('')
  const [packResult, setPackResult] = useState<ProdDeployPackResult | null>(null)

  const loadReadiness = useCallback(
    async (opts?: { refresh?: boolean; issueKeys?: string[] }) => {
      if (opts?.refresh) setRefreshing(true)
      else setLoading(true)
      try {
        const res = await getReleaseReadiness({
          refresh: opts?.refresh,
          issueKeys: opts?.issueKeys,
        })
        setReadiness(res)
        if (!opts?.issueKeys) {
          setSelectedIssueKeys(res.readyForProd.map((s) => s.issueKey))
        }
      } catch (err) {
        onNotify(errorText(err), 'err')
      } finally {
        setLoading(false)
        setRefreshing(false)
      }
    },
    [onNotify],
  )

  useEffect(() => {
    void loadReadiness({ refresh: reloadKey > 0 })
  }, [reloadKey, loadReadiness])

  function toggleStorySelection(issueKey: string) {
    const nextKeys = selectedIssueKeys.includes(issueKey)
      ? selectedIssueKeys.filter((k) => k !== issueKey)
      : [...selectedIssueKeys, issueKey]
    setSelectedIssueKeys(nextKeys)
    void loadReadiness({ issueKeys: nextKeys })
  }

  function openInlineEdit(service: AggregatedReleaseService) {
    const candidates = [...(readiness?.readyForProd ?? []), ...(readiness?.onStagingWatch ?? [])]
    const firstKey = service.issueKeys[0] ?? ''
    const story = candidates.find((s) => s.issueKey === firstKey) ?? null
    const m = story?.manifest ?? null

    setEditingService(service)
    setEditStoryKey(firstKey)
    setEditDeployOrder(service.deployOrder !== null ? String(service.deployOrder) : '')
    setEditPrevProdTag(service.previousProdTag ?? m?.rollbackTag ?? '')
    setEditQcTag(service.qcTag ?? m?.qcTag ?? '')
    setEditBuildProfile(service.buildProfile ?? '')
    setEditDeployTarget(service.deployTarget ?? '')
    setEditDependsOn(service.dependsOn.join(', '))
    setEditMigrationRollback(service.migrations[0]?.rollbackSteps ?? m?.migration.rollbackSteps ?? '')
    setEditNotesInternal(m?.releaseNotesInternal ?? '')
    setEditNotesUser(m?.releaseNotesUser ?? '')
  }

  async function saveInlineEdit() {
    if (!editingService || !editStoryKey || savingInline) return
    setSavingInline(true)
    try {
      const parsedOrder = Number.parseInt(editDeployOrder.trim(), 10)
      const candidates = [...(readiness?.readyForProd ?? []), ...(readiness?.onStagingWatch ?? [])]
      const story = candidates.find((s) => s.issueKey === editStoryKey) ?? null
      const hasMig = Boolean(story?.manifest?.migration.hasMigration || editMigrationRollback.trim())
      const res = await patchReleaseManifestProd(editStoryKey, {
        previousProdTag: editPrevProdTag.trim() || null,
        qcTag: editQcTag.trim() || null,
        releaseNotesInternal: editNotesInternal,
        releaseNotesUser: editNotesUser,
        migration: hasMig ? { rollbackSteps: editMigrationRollback } : undefined,
        servicePatch: {
          serviceName: editingService.serviceName,
          repoId: editingService.repoId,
          deployOrder: Number.isInteger(parsedOrder) && parsedOrder >= 1 ? parsedOrder : null,
          buildProfile: editBuildProfile.trim(),
          deployTarget: editDeployTarget.trim(),
          dependsOn: editDependsOn
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
          previousProdTag: editPrevProdTag.trim() || null,
          qcTag: editQcTag.trim() || null,
        },
      })
      setReadiness(res.readiness)
      setEditingService(null)
      onNotify(`Đã cập nhật thông số PROD DoR cho ${editStoryKey} (${editingService.serviceName})`, 'ok')
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setSavingInline(false)
    }
  }

  async function openBuildSubtasksModal() {
    setBuildModalOpen(true)
    setBuildExecResult(null)
    if (parentIssueKey.trim()) {
      await loadBuildPreview(parentIssueKey.trim())
    }
  }

  async function loadBuildPreview(targetParentKey: string) {
    if (!targetParentKey.trim()) {
      onNotify('Nhập mã ticket Release cha (vd: ACME-1100)', 'err')
      return
    }
    setBuildPreviewLoading(true)
    setBuildExecResult(null)
    try {
      const res = await previewReleaseBuildSubtasks({
        parentIssueKey: targetParentKey.trim(),
        issueKeys: selectedIssueKeys,
        releaseTitle: releaseTitleInput.trim() || undefined,
      })
      setBuildPreview(res)
      if (!issueTypeId && res.meta.defaultIssueTypeId) {
        setIssueTypeId(res.meta.defaultIssueTypeId)
      }
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setBuildPreviewLoading(false)
    }
  }

  async function runCreateBuildSubtasks(retryServiceNames?: string[]) {
    if (!parentIssueKey.trim() || buildExecuting) return
    setBuildExecuting(true)
    try {
      const res = await createReleaseBuildSubtasks({
        parentIssueKey: parentIssueKey.trim(),
        issueKeys: selectedIssueKeys,
        serviceNames: retryServiceNames,
        issueTypeId: issueTypeId || undefined,
        assigneeUsername: assigneeUsername.trim() || undefined,
        inheritComponents,
        inheritPriority,
        releaseTitle: releaseTitleInput.trim() || undefined,
      })
      setBuildExecResult(res)
      if (res.ok) {
        onNotify(`Đã tạo ${res.createdCount} Subtask [Build] (bỏ qua ${res.skippedCount} dòng trùng).`, 'ok')
      } else if (res.partialSuccess) {
        onNotify(`Tạo ${res.createdCount} OK, lỗi ${res.failedCount} dòng — bấm "Thử lại" để chạy tiếp.`, 'err')
      } else {
        onNotify(`Không tạo được Subtask [Build] (${res.failedCount} lỗi).`, 'err')
      }
      if (res.createdCount > 0) {
        onJiraChanged?.()
      }
      const nextPreview = await previewReleaseBuildSubtasks({
        parentIssueKey: parentIssueKey.trim(),
        issueKeys: selectedIssueKeys,
        releaseTitle: releaseTitleInput.trim() || undefined,
      }).catch(() => null)
      if (nextPreview) setBuildPreview(nextPreview)
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setBuildExecuting(false)
    }
  }

  async function openProdPackModal(publishKey?: string | null) {
    setPackModalOpen(true)
    setPackLoading(true)
    try {
      const res = await generateProdDeployPack({
        issueKeys: selectedIssueKeys,
        releaseTitle: packTitleInput.trim() || undefined,
        publishToIssueKey: publishKey?.trim() || undefined,
      })
      setPackResult(res)
      if (res.publishedIssueKey) {
        onNotify(`Đã đăng gói [PROD Deploy] lên ${res.publishedIssueKey}`, 'ok')
        onJiraChanged?.()
      }
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setPackLoading(false)
    }
  }

  const allServicesReady = useMemo(
    () => Boolean(readiness && readiness.services.length > 0 && readiness.summary.blockedServicesCount === 0),
    [readiness],
  )
  const retryFailedServices = useMemo(
    () => buildExecResult?.items.filter((i) => i.status === 'failed' && i.retryable).map((i) => i.serviceName) ?? [],
    [buildExecResult],
  )
  const newToCreateCount = useMemo(
    () => buildPreview?.items.filter((i) => !i.alreadyExists).length ?? 0,
    [buildPreview],
  )

  function renderStoryCard(story: ReleaseCandidateStoryView) {
    const checked = selectedIssueKeys.includes(story.issueKey)
    const meta = dorBadgeMeta(story.dor.status)
    return (
      <label
        key={story.issueKey}
        className={`flex cursor-pointer items-start justify-between gap-3 rounded-[10px] border px-3 py-2.5 text-[12px] transition-colors ${
          checked
            ? 'border-[#18181B] bg-white dark:border-zinc-400 dark:bg-zinc-900'
            : 'border-[#E4E4E7] bg-[#FAFAFA] opacity-80 dark:border-zinc-800 dark:bg-zinc-900/50'
        }`}
      >
        <div className="flex min-w-0 items-start gap-2.5">
          <input
            type="checkbox"
            checked={checked}
            onChange={() => toggleStorySelection(story.issueKey)}
            className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[#111111] dark:accent-zinc-100"
          />
          <div className="min-w-0 space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault()
                  onOpenTask(story.issueKey)
                }}
                className="font-mono text-[12px] font-semibold text-[#111111] hover:underline dark:text-zinc-100"
              >
                {story.issueKey}
              </button>
              <StatusBadge tone={meta.tone}>
                {meta.label} ({story.dor.score}%)
              </StatusBadge>
              <span className="rounded bg-[#F4F4F5] px-1.5 py-0.5 text-[10.5px] text-[#52525B] dark:bg-zinc-800 dark:text-zinc-300">
                {story.manifest?.services.length ?? 0} svc
              </span>
              {story.manifest?.migration.hasMigration ? (
                <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                  DB Migration
                </span>
              ) : null}
            </div>
            <p className="truncate text-[12px] text-[#3F3F46] dark:text-zinc-300" title={story.summary}>
              {story.summary}
            </p>
          </div>
        </div>
        <div className="shrink-0 text-right text-[11px] text-[#71717A] dark:text-zinc-400">
          <div>{story.status}</div>
          {story.assigneeName ? <div className="mt-0.5">{story.assigneeName}</div> : null}
        </div>
      </label>
    )
  }

  return (
    <div className="scroll-stable flex h-full min-h-0 flex-col overflow-y-auto px-5 py-5">
      <div className="mx-auto w-full max-w-[1320px] space-y-4">
        {/* Page Header + SlidingTabs */}
        <header className="flex flex-wrap items-end justify-between gap-3 border-b border-[#EBEBEB] pb-3 dark:border-zinc-800">
          <div>
            <div className="flex items-center gap-2">
              <Rocket size={18} strokeWidth={1.6} className="text-[#111111] dark:text-zinc-100" />
              <h1 className="text-[18px] font-semibold tracking-tight text-[#111111] dark:text-zinc-100">
                Release &amp; Hotfix Hub
              </h1>
              {readiness?.schedule.stgFreezeActive ? (
                <StatusBadge tone="danger">
                  STG Freeze{readiness.schedule.stgFreezeReason ? `: ${readiness.schedule.stgFreezeReason}` : ''}
                </StatusBadge>
              ) : null}
            </div>
            <p className="mt-0.5 text-[12.5px] text-[#71717A] dark:text-zinc-400">
              {readiness?.sprintName ? `Sprint: ${readiness.sprintName} · ` : ''}
              Khung giờ Release: {readiness?.schedule.releaseWindow ?? 'Thứ Năm 21:00–23:00'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={refreshing || loading}
              onClick={() => void loadReadiness({ refresh: true })}
              className="btn btn-xs btn-soft inline-flex items-center gap-1.5"
            >
              <RefreshCw size={12.5} className={refreshing ? 'animate-spin' : ''} />
              <span>Làm mới (JQL gộp)</span>
            </button>
            {onOpenSettings ? (
              <button type="button" onClick={onOpenSettings} className="btn btn-xs btn-ghost">
                Policy &amp; Lịch Release
              </button>
            ) : null}
          </div>
        </header>

        <SlidingTabs
          variant="underline"
          value={tab}
          ariaLabel="Chế độ Release Hub"
          onChange={(next) => setTab(next as HubTab)}
          options={[
            { id: 'release-pack', label: 'Release Pack (PROD)' },
            { id: 'hotfix', label: 'Hotfix & Rollback' },
          ]}
        />

        {tab === 'hotfix' ? (
          <HotfixRollbackTab
            reloadKey={reloadKey}
            onOpenTask={onOpenTask}
            onOpenPlaybookNote={onOpenPlaybookNote}
            onJiraChanged={onJiraChanged}
            onNotify={onNotify}
          />
        ) : loading && !readiness ? (
          <div className="panel flex items-center gap-2 p-6 text-[13px] text-[#52525B] dark:text-zinc-400">
            <Loader2 size={16} className="animate-spin" />
            <span>Đang quét 1 câu JQL gộp và tổng hợp DoR Production từ release-manifests.json...</span>
          </div>
        ) : readiness ? (
          <>
            {readiness.warnings.length > 0 ? (
              <div className="space-y-1 rounded-[12px] border border-amber-200 bg-amber-50/75 px-3.5 py-2.5 text-[12px] text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/35 dark:text-amber-200">
                {readiness.warnings.map((w) => (
                  <p key={w}>{w}</p>
                ))}
              </div>
            ) : null}

            {/* Vùng 1: Top Strip 4 Metrics + 2 CTA 1-click */}
            <section className="panel flex flex-wrap items-center justify-between gap-3 p-3.5">
              <div className="flex flex-wrap items-center gap-4 text-[12px]">
                <div>
                  <div className="text-[11px] text-[#71717A] dark:text-zinc-400">Ready for Prod</div>
                  <div className="text-[16px] font-semibold tabular-nums text-[#111111] dark:text-zinc-100">
                    {readiness.summary.readyForProdCount} US
                  </div>
                </div>
                <div className="h-7 w-px bg-[#EBEBEB] dark:bg-zinc-800" />
                <div>
                  <div className="text-[11px] text-[#71717A] dark:text-zinc-400">On Staging</div>
                  <div className="text-[16px] font-semibold tabular-nums text-[#52525B] dark:text-zinc-300">
                    {readiness.summary.onStagingCount} US
                  </div>
                </div>
                <div className="h-7 w-px bg-[#EBEBEB] dark:bg-zinc-800" />
                <div>
                  <div className="text-[11px] text-[#71717A] dark:text-zinc-400">Service đạt DoR</div>
                  <div className="text-[16px] font-semibold tabular-nums text-emerald-700 dark:text-emerald-300">
                    {readiness.summary.readyServicesCount}/{readiness.services.length}
                  </div>
                </div>
                <div className="h-7 w-px bg-[#EBEBEB] dark:bg-zinc-800" />
                <div>
                  <div className="text-[11px] text-[#71717A] dark:text-zinc-400">Chặn / Cảnh báo</div>
                  <div
                    className={`text-[16px] font-semibold tabular-nums ${
                      readiness.summary.blockedServicesCount > 0 || readiness.dependencyIssues.some((d) => d.severity === 'fail')
                        ? 'text-rose-700 dark:text-rose-300'
                        : 'text-[#111111] dark:text-zinc-100'
                    }`}
                  >
                    {readiness.summary.blockedServicesCount} chặn · {readiness.summary.warningServicesCount} lưu ý
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={readiness.services.length === 0}
                  onClick={() => void openProdPackModal(null)}
                  className="btn btn-sm btn-soft inline-flex items-center gap-1.5"
                >
                  <PackageCheck size={14} />
                  <span>Xuất gói [PROD Deploy]</span>
                </button>
                <button
                  type="button"
                  disabled={readiness.services.length === 0}
                  onClick={() => void openBuildSubtasksModal()}
                  className="btn btn-sm btn-primary inline-flex items-center gap-1.5"
                >
                  <ListChecks size={14} />
                  <span>Tạo hàng loạt Subtask [Build]</span>
                </button>
              </div>
            </section>

            {/* Vùng 2: Gom User Story theo đợt */}
            <section className="grid gap-3 lg:grid-cols-2">
              <div className="panel space-y-2.5 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-[13px] font-semibold text-[#111111] dark:text-zinc-100">
                    Sẵn sàng PROD ({readiness.readyForProd.length})
                  </h2>
                  <span className="text-[11px] text-[#71717A] dark:text-zinc-400">
                    Tick chọn US đưa vào đợt Release
                  </span>
                </div>
                {readiness.readyForProd.length === 0 ? (
                  <p className="py-3 text-[12px] text-[#71717A] dark:text-zinc-400">
                    Chưa có US nào ở trạng thái Ready for Prod hoặc Manifest cục bộ.
                  </p>
                ) : (
                  <div className="space-y-2">{readiness.readyForProd.map(renderStoryCard)}</div>
                )}
              </div>

              <div className="panel space-y-2.5 p-3.5">
                <button
                  type="button"
                  onClick={() => setStagingExpanded((v) => !v)}
                  className="flex w-full items-center justify-between gap-2 text-left"
                >
                  <div className="flex items-center gap-1.5">
                    {stagingExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    <h2 className="text-[13px] font-semibold text-[#111111] dark:text-zinc-100">
                      Đang trên Staging ({readiness.onStagingWatch.length})
                    </h2>
                  </div>
                  <span className="text-[11px] text-[#71717A] dark:text-zinc-400">
                    Thu gọn mặc định — bấm để kiểm tra hoặc đưa tạm vào đợt
                  </span>
                </button>
                {stagingExpanded ? (
                  readiness.onStagingWatch.length === 0 ? (
                    <p className="py-2 text-[12px] text-[#71717A] dark:text-zinc-400">
                      Không có US nào đang kẹt trên Staging.
                    </p>
                  ) : (
                    <div className="space-y-2">{readiness.onStagingWatch.map(renderStoryCard)}</div>
                  )
                ) : (
                  <p className="text-[11.5px] text-[#71717A] dark:text-zinc-400">
                    {readiness.onStagingWatch.length > 0
                      ? `Có ${readiness.onStagingWatch.length} US chưa chốt QC trên Staging (${readiness.onStagingWatch.map((s) => s.issueKey).join(', ')}).`
                      : 'Không có US nào đang chờ trên Staging.'}
                  </p>
                )}
              </div>
            </section>

            {/* Vùng 3: Ma trận DoR & Dịch vụ triển khai */}
            <section className="panel space-y-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Layers size={15} strokeWidth={1.6} />
                  <h2 className="text-[13.5px] font-semibold text-[#111111] dark:text-zinc-100">
                    Ma trận DoR Production &amp; Thứ tự Deploy ({readiness.services.length} Services)
                  </h2>
                  {allServicesReady ? <StatusBadge tone="success">100% READY</StatusBadge> : null}
                </div>
                <span className="text-[11.5px] text-[#71717A] dark:text-zinc-400">
                  Sắp xếp tăng dần theo deployOrder · 1 Service = 1 Subtask [Build]
                </span>
              </div>

              {readiness.dependencyIssues.length > 0 ? (
                <div className="space-y-1.5 rounded-[10px] border border-rose-200 bg-rose-50/75 p-3 text-[12px] text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/35 dark:text-rose-200">
                  <div className="flex items-center gap-1.5 font-semibold">
                    <ShieldAlert size={14} />
                    <span>Cảnh báo Dependency / Thứ tự Deploy</span>
                  </div>
                  <ul className="list-disc space-y-0.5 pl-5 text-[11.5px]">
                    {readiness.dependencyIssues.map((dep, idx) => (
                      <li key={`${dep.type}-${idx}`}>{dep.message}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-[12px]">
                  <thead>
                    <tr className="border-b border-[#EBEBEB] text-[11px] uppercase tracking-wide text-[#71717A] dark:border-zinc-800 dark:text-zinc-400">
                      <th className="py-2 pr-3">#</th>
                      <th className="py-2 pr-3">Service &amp; US</th>
                      <th className="py-2 pr-3">Commit &amp; QC Tag</th>
                      <th className="py-2 pr-3">Prev PROD Tag</th>
                      <th className="py-2 pr-3">Migration (Up / Rollback)</th>
                      <th className="py-2 pr-3">Dependency</th>
                      <th className="py-2 pr-3">DoR</th>
                      <th className="py-2 text-right">Thao tác</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F4F4F5] dark:divide-zinc-800">
                    {readiness.services.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="py-6 text-center text-[#71717A] dark:text-zinc-400">
                          Chưa có service nào trong các US được chọn.
                        </td>
                      </tr>
                    ) : (
                      readiness.services.map((svc) => {
                        const meta = dorBadgeMeta(svc.dor.status)
                        const failedChecks = svc.dor.checks.filter((c) => c.severity !== 'pass')
                        return (
                          <tr key={svc.serviceKey} className="align-top">
                            <td className="py-2.5 pr-3 font-mono font-semibold tabular-nums text-[#111111] dark:text-zinc-100">
                              {svc.deployOrder ?? '—'}
                            </td>
                            <td className="py-2.5 pr-3">
                              <div className="font-semibold text-[#111111] dark:text-zinc-100">{svc.serviceName}</div>
                              <div className="mt-0.5 font-mono text-[11px] text-[#71717A] dark:text-zinc-400">
                                {svc.issueKeys.join(', ')}
                              </div>
                              {svc.buildProfile || svc.deployTarget ? (
                                <div className="mt-0.5 text-[11px] text-[#52525B] dark:text-zinc-400">
                                  {svc.buildProfile || '—'} → {svc.deployTarget || '—'}
                                </div>
                              ) : null}
                            </td>
                            <td className="py-2.5 pr-3 font-mono text-[11px]">
                              <div>{svc.commitHash ? svc.commitHash.slice(0, 7) : 'thiếu commit'}</div>
                              <div className="text-[#52525B] dark:text-zinc-400">{svc.qcTag ?? 'thiếu qcTag'}</div>
                            </td>
                            <td className="py-2.5 pr-3 font-mono text-[11px]">
                              {svc.previousProdTag ? (
                                <span className="text-[#111111] dark:text-zinc-200">{svc.previousProdTag}</span>
                              ) : (
                                <span className="text-rose-600 dark:text-rose-400">thiếu tag lùi</span>
                              )}
                            </td>
                            <td className="py-2.5 pr-3 text-[11.5px]">
                              {svc.migrations.length === 0 ? (
                                <span className="text-[#71717A] dark:text-zinc-400">Không có</span>
                              ) : (
                                <div className="space-y-1">
                                  {svc.migrations.map((m) => (
                                    <div key={m.issueKey} className="space-y-0.5">
                                      <div className="font-mono text-[11px]">
                                        Up: {m.scripts.join(', ') || 'thiếu'}
                                      </div>
                                      <div
                                        className={`font-mono text-[11px] ${
                                          m.rollbackSteps.trim()
                                            ? 'text-emerald-700 dark:text-emerald-300'
                                            : 'font-semibold text-rose-700 dark:text-rose-300'
                                        }`}
                                      >
                                        RB: {m.rollbackSteps.trim() || 'THIẾU ROLLBACK SCRIPT'}
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 pr-3 text-[11px] text-[#52525B] dark:text-zinc-300">
                              {svc.dependsOn.length > 0 ? svc.dependsOn.join(', ') : '—'}
                            </td>
                            <td className="py-2.5 pr-3">
                              <StatusBadge tone={meta.tone}>
                                {meta.label} ({svc.dor.score}%)
                              </StatusBadge>
                              {failedChecks.length > 0 ? (
                                <ul className="mt-1 space-y-0.5 text-[10.5px] text-[#71717A] dark:text-zinc-400">
                                  {failedChecks.slice(0, 3).map((fc) => (
                                    <li key={fc.id}>• {fc.label}</li>
                                  ))}
                                </ul>
                              ) : null}
                            </td>
                            <td className="py-2.5 text-right">
                              <button
                                type="button"
                                onClick={() => openInlineEdit(svc)}
                                className="btn btn-xs btn-soft inline-flex items-center gap-1"
                              >
                                <Edit3 size={11.5} />
                                <span>Chỉnh nhanh</span>
                              </button>
                            </td>
                          </tr>
                        )
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {/* Inline Quick-Fix Panel */}
              {editingService ? (
                <div className="panel-enter space-y-3 rounded-[12px] border border-[#18181B]/25 bg-[#FAFAFA] p-3.5 dark:border-zinc-700 dark:bg-zinc-900/90">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[12.5px] font-semibold text-[#111111] dark:text-zinc-100">
                      Chỉnh nhanh thông số PROD DoR — {editingService.serviceName} ({editStoryKey})
                    </span>
                    <button
                      type="button"
                      onClick={() => setEditingService(null)}
                      className="icon-btn icon-btn-sm"
                      aria-label="Đóng chỉnh nhanh"
                    >
                      <X size={14} />
                    </button>
                  </div>

                  {editingService.issueKeys.length > 1 ? (
                    <div className="max-w-[260px]">
                      <SelectDropdown
                        value={editStoryKey}
                        ariaLabel="Chọn US cần cập nhật Manifest"
                        options={editingService.issueKeys.map((k) => ({ value: k, label: `Manifest ${k}` }))}
                        onChange={(k) => setEditStoryKey(k)}
                      />
                    </div>
                  ) : null}

                  <div className="grid gap-2.5 sm:grid-cols-3">
                    <label className="space-y-1 text-[11.5px]">
                      <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Thứ tự Deploy (deployOrder)</span>
                      <input
                        type="number"
                        min={1}
                        max={99}
                        value={editDeployOrder}
                        onChange={(e) => setEditDeployOrder(e.target.value)}
                        className="field font-mono"
                      />
                    </label>
                    <label className="space-y-1 text-[11.5px]">
                      <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Previous PROD Tag (Rollback)</span>
                      <input
                        value={editPrevProdTag}
                        onChange={(e) => setEditPrevProdTag(e.target.value)}
                        placeholder="v2026.12.10"
                        className="field font-mono"
                      />
                    </label>
                    <label className="space-y-1 text-[11.5px]">
                      <span className="font-medium text-[#3F3F46] dark:text-zinc-300">QC Tag</span>
                      <input
                        value={editQcTag}
                        onChange={(e) => setEditQcTag(e.target.value)}
                        placeholder="qc-v1.4.2"
                        className="field font-mono"
                      />
                    </label>
                    <label className="space-y-1 text-[11.5px]">
                      <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Build Profile</span>
                      <input
                        value={editBuildProfile}
                        onChange={(e) => setEditBuildProfile(e.target.value)}
                        placeholder="production"
                        className="field font-mono"
                      />
                    </label>
                    <label className="space-y-1 text-[11.5px]">
                      <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Deploy Target</span>
                      <input
                        value={editDeployTarget}
                        onChange={(e) => setEditDeployTarget(e.target.value)}
                        placeholder="prod/acme-billing-worker"
                        className="field font-mono"
                      />
                    </label>
                    <label className="space-y-1 text-[11.5px]">
                      <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Depends On (phẩy phân cách)</span>
                      <input
                        value={editDependsOn}
                        onChange={(e) => setEditDependsOn(e.target.value)}
                        placeholder="acme-core-api"
                        className="field font-mono"
                      />
                    </label>
                  </div>

                  <div className="grid gap-2.5 sm:grid-cols-3">
                    <label className="space-y-1 text-[11.5px]">
                      <span className="font-medium text-[#3F3F46] dark:text-zinc-300">
                        Migration Rollback Steps (nếu có DB Migration)
                      </span>
                      <input
                        value={editMigrationRollback}
                        onChange={(e) => setEditMigrationRollback(e.target.value)}
                        placeholder="DROP TABLE IF EXISTS billing_ledger_sync;"
                        className="field font-mono"
                      />
                    </label>
                    <label className="space-y-1 text-[11.5px]">
                      <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Release Notes (Nội bộ)</span>
                      <input
                        value={editNotesInternal}
                        onChange={(e) => setEditNotesInternal(e.target.value)}
                        className="field"
                      />
                    </label>
                    <label className="space-y-1 text-[11.5px]">
                      <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Release Notes (End-user)</span>
                      <input
                        value={editNotesUser}
                        onChange={(e) => setEditNotesUser(e.target.value)}
                        className="field"
                      />
                    </label>
                  </div>

                  <div className="flex items-center justify-end gap-2">
                    <button type="button" onClick={() => setEditingService(null)} className="btn btn-xs btn-ghost">
                      Hủy
                    </button>
                    <button
                      type="button"
                      disabled={savingInline}
                      onClick={() => void saveInlineEdit()}
                      className="btn btn-xs btn-primary"
                    >
                      {savingInline ? 'Đang lưu...' : 'Lưu & Chấm lại DoR'}
                    </button>
                  </div>
                </div>
              ) : null}
            </section>
          </>
        ) : null}
      </div>

      {/* Modal 1: Bulk Subtask [Build] Dry-Run & Execute */}
      {buildModalOpen
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Tạo hàng loạt Subtask [Build]"
              className="fixed inset-0 z-[140] flex items-center justify-center bg-black/50 p-4"
              onClick={() => setBuildModalOpen(false)}
            >
              <div
                onClick={(e) => e.stopPropagation()}
                className="flex max-h-[90vh] w-full max-w-[780px] flex-col overflow-hidden rounded-[14px] border border-[#E4E4E7] bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-950"
              >
                <header className="flex items-center justify-between border-b border-[#EBEBEB] px-4 py-3 dark:border-zinc-800">
                  <div>
                    <h3 className="text-[14.5px] font-semibold text-[#111111] dark:text-zinc-100">
                      Tạo hàng loạt Subtask [Build] trên Jira
                    </h3>
                    <p className="text-[11.5px] text-[#71717A] dark:text-zinc-400">
                      1 Service = 1 Subtask [Build] · tự chống tạo trùng &amp; lọc Secret Guard · Demo test Partial Success: nhập <code className="font-mono">ACME-1199</code>.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setBuildModalOpen(false)}
                    className="icon-btn icon-btn-sm"
                    aria-label="Đóng"
                  >
                    <X size={16} />
                  </button>
                </header>

                <div className="scroll-stable min-h-0 flex-1 space-y-3.5 overflow-y-auto p-4 text-[12px]">
                  <div className="grid gap-2.5 sm:grid-cols-3">
                    <label className="space-y-1">
                      <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Mã ticket Release cha</span>
                      <div className="flex gap-1.5">
                        <input
                          value={parentIssueKey}
                          onChange={(e) => setParentIssueKey(e.target.value.toUpperCase())}
                          placeholder="ACME-1100"
                          className="field font-mono"
                        />
                        <button
                          type="button"
                          disabled={buildPreviewLoading}
                          onClick={() => void loadBuildPreview(parentIssueKey)}
                          className="btn btn-xs btn-soft shrink-0"
                        >
                          {buildPreviewLoading ? '...' : 'Quét'}
                        </button>
                      </div>
                    </label>
                    <label className="space-y-1">
                      <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Tên đợt Release (tùy chọn)</span>
                      <input
                        value={releaseTitleInput}
                        onChange={(e) => setReleaseTitleInput(e.target.value)}
                        placeholder="Sprint 42 Production"
                        className="field"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Assignee (tùy chọn)</span>
                      <input
                        value={assigneeUsername}
                        onChange={(e) => setAssigneeUsername(e.target.value)}
                        placeholder="username (vd: devops.an)"
                        className="field font-mono"
                      />
                    </label>
                  </div>

                  {buildPreview ? (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#E4E4E7] bg-[#FAFAFA] px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900/60">
                        <div className="text-[11.5px]">
                          <span className="font-semibold text-[#111111] dark:text-zinc-100">
                            {buildPreview.meta.parentKey}
                          </span>
                          {' · '}
                          <span className="text-[#52525B] dark:text-zinc-400">
                            {buildPreview.meta.parentSummary}
                          </span>
                        </div>
                        {buildPreview.meta.subtaskIssueTypes.length > 0 ? (
                          <div className="w-[180px]">
                            <SelectDropdown
                              value={issueTypeId || buildPreview.meta.defaultIssueTypeId || ''}
                              ariaLabel="Loại Sub-task Jira"
                              options={buildPreview.meta.subtaskIssueTypes.map((t) => ({ value: t.id, label: t.name }))}
                              onChange={setIssueTypeId}
                            />
                          </div>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap gap-4 text-[11.5px] text-[#3F3F46] dark:text-zinc-300">
                        <label className="inline-flex items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={inheritComponents}
                            onChange={(e) => setInheritComponents(e.target.checked)}
                            className="h-3.5 w-3.5 accent-[#111111] dark:accent-zinc-100"
                          />
                          <span>Kế thừa Components</span>
                        </label>
                        <label className="inline-flex items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={inheritPriority}
                            onChange={(e) => setInheritPriority(e.target.checked)}
                            className="h-3.5 w-3.5 accent-[#111111] dark:accent-zinc-100"
                          />
                          <span>Kế thừa Priority</span>
                        </label>
                      </div>

                      {buildPreview.meta.warning ? (
                        <div className="rounded-[10px] border border-amber-200 bg-amber-50 p-2.5 text-[11.5px] text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/35 dark:text-amber-200">
                          {buildPreview.meta.warning}
                        </div>
                      ) : null}

                      <div className="space-y-1.5">
                        {buildPreview.items.map((item) => (
                          <div
                            key={item.serviceKey}
                            className={`rounded-[10px] border p-2.5 ${
                              item.alreadyExists
                                ? 'border-[#E4E4E7] bg-[#F4F4F5]/75 opacity-75 dark:border-zinc-800 dark:bg-zinc-900/40'
                                : 'border-[#E4E4E7] bg-white dark:border-zinc-800 dark:bg-zinc-900'
                            }`}
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <span className="font-mono font-semibold text-[#111111] dark:text-zinc-100">
                                  {item.summary}
                                </span>
                                <StatusBadge tone={dorBadgeMeta(item.dorStatus).tone}>
                                  {dorBadgeMeta(item.dorStatus).label}
                                </StatusBadge>
                              </div>
                              {item.alreadyExists ? (
                                <span className="inline-flex items-center gap-1 rounded-full bg-zinc-200 px-2 py-0.5 font-mono text-[10.5px] text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                                  <SkipForward size={11} />
                                  Đã tồn tại ({item.existingKey})
                                </span>
                              ) : (
                                <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
                                  Sẽ tạo mới (#{item.deployOrder ?? '—'})
                                </span>
                              )}
                            </div>
                            <p className="mt-1 font-mono text-[11px] text-[#71717A] dark:text-zinc-400">
                              US: {item.issueKeys.join(', ')} · QC: {item.qcTag ?? '—'} · Prev PROD: {item.previousProdTag ?? '—'}
                            </p>
                          </div>
                        ))}
                      </div>
                    </>
                  ) : null}

                  {buildExecResult ? (
                    <div
                      className={`space-y-2 rounded-[10px] border p-3 ${
                        buildExecResult.ok
                          ? 'border-emerald-200 bg-emerald-50/75 dark:border-emerald-900/60 dark:bg-emerald-950/30'
                          : 'border-amber-200 bg-amber-50/80 dark:border-amber-900/60 dark:bg-amber-950/30'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 font-semibold text-[#111111] dark:text-zinc-100">
                        <span>
                          Kết quả: Tạo {buildExecResult.createdCount} · Bỏ qua trùng {buildExecResult.skippedCount} · Lỗi{' '}
                          {buildExecResult.failedCount}
                        </span>
                        {retryFailedServices.length > 0 ? (
                          <button
                            type="button"
                            disabled={buildExecuting}
                            onClick={() => void runCreateBuildSubtasks(retryFailedServices)}
                            className="btn btn-xs bg-amber-600 text-white hover:bg-amber-700"
                          >
                            Thử lại {retryFailedServices.length} dòng lỗi
                          </button>
                        ) : null}
                      </div>
                      <ul className="space-y-1">
                        {buildExecResult.items.map((it) => (
                          <li key={it.serviceName} className="flex items-center justify-between gap-2 text-[11.5px]">
                            <div className="flex items-center gap-1.5">
                              {it.status === 'created' ? (
                                <CheckCircle2 size={13.5} className="text-emerald-600" />
                              ) : it.status === 'skipped' ? (
                                <SkipForward size={13.5} className="text-zinc-500" />
                              ) : (
                                <XCircle size={13.5} className="text-rose-600" />
                              )}
                              <span className="font-mono">{it.summary}</span>
                              {it.error ? (
                                <span className="text-rose-700 dark:text-rose-300">— {it.error}</span>
                              ) : null}
                            </div>
                            {it.issueKey ? (
                              <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold">
                                {it.issueKey}
                                {it.url ? <ExternalLink size={11} /> : null}
                              </span>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>

                <footer className="flex items-center justify-between border-t border-[#EBEBEB] px-4 py-3 dark:border-zinc-800">
                  <span className="text-[11px] text-[#71717A] dark:text-zinc-400">
                    Bọc active-submission &amp; gọi recordLocalMutation chống cảnh báo giả Live Sync.
                  </span>
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={() => setBuildModalOpen(false)} className="btn btn-xs btn-soft">
                      Đóng
                    </button>
                    {retryFailedServices.length > 0 ? (
                      <button
                        type="button"
                        disabled={buildExecuting}
                        onClick={() => void runCreateBuildSubtasks(retryFailedServices)}
                        className="btn btn-xs bg-amber-600 text-white hover:bg-amber-700"
                      >
                        {buildExecuting ? 'Đang thử lại...' : `Thử lại ${retryFailedServices.length} dòng lỗi`}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={buildExecuting || !buildPreview || !buildPreview.meta.canCreate || newToCreateCount === 0}
                        onClick={() => void runCreateBuildSubtasks()}
                        className="btn btn-xs btn-primary"
                      >
                        {buildExecuting ? 'Đang tạo...' : `Tạo ${newToCreateCount} Subtask [Build]`}
                      </button>
                    )}
                  </div>
                </footer>
              </div>
            </div>,
            document.body,
          )
        : null}

      {/* Modal 2: [PROD Deploy] Pack & Jira Comment */}
      {packModalOpen
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Xuất gói [PROD Deploy]"
              className="fixed inset-0 z-[140] flex items-center justify-center bg-black/50 p-4"
              onClick={() => setPackModalOpen(false)}
            >
              <div
                onClick={(e) => e.stopPropagation()}
                className="flex max-h-[90vh] w-full max-w-[820px] flex-col overflow-hidden rounded-[14px] border border-[#E4E4E7] bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-950"
              >
                <header className="flex items-center justify-between border-b border-[#EBEBEB] px-4 py-3 dark:border-zinc-800">
                  <div className="flex items-center gap-2">
                    <ShieldCheck size={16} className="text-emerald-600" />
                    <div>
                      <h3 className="text-[14.5px] font-semibold text-[#111111] dark:text-zinc-100">
                        Gói [PROD Deploy] &amp; Release Notes (Secret Guard Filtered)
                      </h3>
                      <p className="text-[11.5px] text-[#71717A] dark:text-zinc-400">
                        Copy 1-click hoặc đăng thẳng thành Jira Comment lên ticket Release.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPackModalOpen(false)}
                    className="icon-btn icon-btn-sm"
                    aria-label="Đóng"
                  >
                    <X size={16} />
                  </button>
                </header>

                <div className="scroll-stable min-h-0 flex-1 space-y-3 overflow-y-auto p-4 text-[12px]">
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <label className="space-y-1">
                      <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Tiêu đề gói Release (tùy chọn)</span>
                      <div className="flex gap-1.5">
                        <input
                          value={packTitleInput}
                          onChange={(e) => setPackTitleInput(e.target.value)}
                          placeholder="[PROD Deploy] Sprint 42 Production Release"
                          className="field"
                        />
                        <button
                          type="button"
                          disabled={packLoading}
                          onClick={() => void openProdPackModal(null)}
                          className="btn btn-xs btn-soft shrink-0"
                        >
                          Dựng lại
                        </button>
                      </div>
                    </label>
                    <label className="space-y-1">
                      <span className="font-medium text-[#3F3F46] dark:text-zinc-300">
                        Đăng Jira Comment lên ticket (tùy chọn)
                      </span>
                      <div className="flex gap-1.5">
                        <input
                          value={packPublishKey}
                          onChange={(e) => setPackPublishKey(e.target.value.toUpperCase())}
                          placeholder="ACME-1100"
                          className="field font-mono"
                        />
                        <button
                          type="button"
                          disabled={packLoading || !packPublishKey.trim()}
                          onClick={() => void openProdPackModal(packPublishKey)}
                          className="btn btn-xs btn-primary inline-flex shrink-0 items-center gap-1"
                        >
                          <Send size={12} />
                          <span>Gửi Jira</span>
                        </button>
                      </div>
                    </label>
                  </div>

                  {packResult?.redactedCount ? (
                    <div className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                      <AlertTriangle size={12} />
                      <span>Secret Guard đã che {packResult.redactedCount} chuỗi nhạy cảm.</span>
                    </div>
                  ) : null}

                  {packLoading && !packResult ? (
                    <div className="flex items-center gap-2 py-8 text-[#71717A]">
                      <Loader2 size={15} className="animate-spin" />
                      <span>Đang tổng hợp bảng Thứ tự Deploy, Migration &amp; Rollback Checklist...</span>
                    </div>
                  ) : packResult ? (
                    <textarea
                      readOnly
                      rows={18}
                      value={packResult.markdown}
                      className="field min-h-[340px] font-mono text-[11.5px] leading-relaxed"
                    />
                  ) : null}
                </div>

                <footer className="flex items-center justify-between border-t border-[#EBEBEB] px-4 py-3 dark:border-zinc-800">
                  <span className="text-[11px] text-[#71717A] dark:text-zinc-400">
                    {packResult?.publishedIssueKey
                      ? `Đã đăng comment lên ${packResult.publishedIssueKey}`
                      : '100% lọc Secret Guard trước khi hiển thị & gửi Jira.'}
                  </span>
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={() => setPackModalOpen(false)} className="btn btn-xs btn-soft">
                      Đóng
                    </button>
                    <button
                      type="button"
                      disabled={!packResult?.markdown}
                      onClick={() => {
                        if (!packResult?.markdown) return
                        void navigator.clipboard
                          .writeText(packResult.markdown)
                          .then(() => onNotify('Đã copy gói [PROD Deploy] vào clipboard', 'ok'))
                          .catch((err) => onNotify(errorText(err), 'err'))
                      }}
                      className="btn btn-xs btn-primary inline-flex items-center gap-1.5"
                    >
                      <ClipboardCopy size={12.5} />
                      <span>Copy Markdown 1-click</span>
                    </button>
                  </div>
                </footer>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  )
}
