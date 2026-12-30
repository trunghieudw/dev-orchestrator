import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ClipboardCopy,
  Clock,
  ExternalLink,
  Flame,
  GitBranch,
  GitMerge,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Snowflake,
  TicketPlus,
  X,
} from 'lucide-react'
import {
  createBackportMr,
  createFollowupRootCauseTicket,
  errorText,
  getHotfixOverview,
  getRollbackCard,
  inspectThreeWayBackport,
  savePostMortemToPlaybook,
  startHotfixSession,
  updateStgFreezeOverride,
} from '../api/client'
import type {
  ActiveHotfixItemView,
  CreateBackportMrResult,
  FollowupRootCauseResult,
  HotfixOverviewResponse,
  HotfixSeverity,
  PostMortemPlaybookResult,
  RollbackRunbookResult,
  ThreeWayBackportInspection,
} from '../types'
import { SelectDropdown } from './SelectDropdown'
import { StatusBadge } from './StatusBadge'

type Props = {
  reloadKey: number
  onOpenTask: (key: string) => void
  onOpenPlaybookNote?: (noteId: string) => void
  onJiraChanged?: () => void
  onNotify: (message: string, tone: 'ok' | 'err') => void
}

function slaBadgeMeta(status: 'on_track' | 'warning' | 'breached'): { tone: 'success' | 'warning' | 'danger'; label: string } {
  if (status === 'on_track') return { tone: 'success', label: 'ĐÚNG SLA' }
  if (status === 'warning') return { tone: 'warning', label: 'SẮP QUÁ HẠN' }
  return { tone: 'danger', label: 'QUÁ HẠN SLA' }
}

export function HotfixRollbackTab({
  reloadKey,
  onOpenTask,
  onOpenPlaybookNote,
  onJiraChanged,
  onNotify,
}: Props) {
  const [overview, setOverview] = useState<HotfixOverviewResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [freezeBusy, setFreezeBusy] = useState(false)
  const [freezeReasonDraft, setFreezeReasonDraft] = useState('')

  // Hotfix Mandatory Form state (4 required fields locked)
  const [formOpen, setFormOpen] = useState(false)
  const [hfIssueKey, setHfIssueKey] = useState('ACME-1099')
  const [hfSeverity, setHfSeverity] = useState<HotfixSeverity>('critical')
  const [hfRepoId, setHfRepoId] = useState('')
  const [hfCreateBranch, setHfCreateBranch] = useState(true)
  const [hfReason, setHfReason] = useState('')
  const [hfImpact, setHfImpact] = useState('')
  const [hfLinkedBug, setHfLinkedBug] = useState('')
  const [hfExpeditedReason, setHfExpeditedReason] = useState('')
  const [startingHotfix, setStartingHotfix] = useState(false)

  // 3-Way Backport Tracker state
  const [bpIssueKey, setBpIssueKey] = useState('ACME-1099')
  const [bpRepoId, setBpRepoId] = useState('')
  const [bpSourceBranch, setBpSourceBranch] = useState('hotfix/ACME-1099-null-guard')
  const [bpLoading, setBpLoading] = useState(false)
  const [bpResult, setBpResult] = useState<ThreeWayBackportInspection | null>(null)
  const [bpMrBusyKey, setBpMrBusyKey] = useState<'staging' | 'develop' | null>(null)
  const [bpLastMr, setBpLastMr] = useState<CreateBackportMrResult | null>(null)

  // Emergency Rollback Card & Post-Mortem state
  const [selectedRollbackKey, setSelectedRollbackKey] = useState('')
  const [rollbackLoading, setRollbackLoading] = useState(false)
  const [rollbackCard, setRollbackCard] = useState<RollbackRunbookResult | null>(null)
  const [followupModalOpen, setFollowupModalOpen] = useState(false)
  const [fuHotfixKey, setFuHotfixKey] = useState('ACME-1099')
  const [fuSummary, setFuSummary] = useState('')
  const [fuDescription, setFuDescription] = useState('')
  const [fuPriority, setFuPriority] = useState('High')
  const [fuCreating, setFuCreating] = useState(false)
  const [fuResult, setFuResult] = useState<FollowupRootCauseResult | null>(null)
  const [pmSaving, setPmSaving] = useState(false)
  const [pmResult, setPmResult] = useState<PostMortemPlaybookResult | null>(null)

  const loadOverview = useCallback(async () => {
    setLoading(true)
    try {
      const res = await getHotfixOverview()
      setOverview(res)
      setFreezeReasonDraft(res.effectiveStgFreeze.reason ?? '')
      if (!hfRepoId && res.repos[0]) setHfRepoId(res.repos[0].id)
      if (!bpRepoId && res.repos[0]) setBpRepoId(res.repos[0].id)
      if (res.activeHotfixes[0]) {
        const firstHf = res.activeHotfixes[0]
        setBpIssueKey((cur) => cur || firstHf.issueKey)
        setFuHotfixKey((cur) => cur || firstHf.issueKey)
      }
      if (!selectedRollbackKey && res.rollbackCandidates[0]) {
        setSelectedRollbackKey(res.rollbackCandidates[0].issueKey)
      }
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setLoading(false)
    }
  }, [bpRepoId, hfRepoId, onNotify, selectedRollbackKey])

  useEffect(() => {
    void loadOverview()
  }, [reloadKey, loadOverview])

  useEffect(() => {
    if (!selectedRollbackKey) {
      setRollbackCard(null)
      return
    }
    let active = true
    setRollbackLoading(true)
    void getRollbackCard(selectedRollbackKey)
      .then((card) => {
        if (active) setRollbackCard(card)
      })
      .catch((err) => {
        if (active) onNotify(errorText(err), 'err')
      })
      .finally(() => {
        if (active) setRollbackLoading(false)
      })
    return () => {
      active = false
    }
  }, [selectedRollbackKey, onNotify])

  async function applyFreezePatch(patch: { manualOverride?: boolean; manualUnfreezeOverride?: boolean }) {
    if (freezeBusy) return
    setFreezeBusy(true)
    try {
      const res = await updateStgFreezeOverride({
        ...patch,
        reason: freezeReasonDraft.trim(),
      })
      window.dispatchEvent(new CustomEvent('stg-freeze-updated', { detail: res.effectiveStgFreeze }))
      await loadOverview()
      onNotify(
        res.effectiveStgFreeze.active ? 'Đã bật khóa STG Freeze' : 'Đã gỡ khóa STG Freeze',
        'ok',
      )
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setFreezeBusy(false)
    }
  }

  const missingMandatoryFields = useMemo(() => {
    const missing: string[] = []
    if (!hfReason.trim()) missing.push('Lý do sự cố')
    if (!hfImpact.trim()) missing.push('Phạm vi ảnh hưởng PROD')
    if (!hfLinkedBug.trim()) missing.push('Linked Bug / Incident')
    if (!hfExpeditedReason.trim()) missing.push('Lý do đẩy gấp')
    return missing
  }, [hfExpeditedReason, hfImpact, hfLinkedBug, hfReason])

  async function handleStartHotfix() {
    if (startingHotfix || missingMandatoryFields.length > 0 || !hfIssueKey.trim()) return
    setStartingHotfix(true)
    try {
      const res = await startHotfixSession({
        issueKey: hfIssueKey.trim().toUpperCase(),
        severity: hfSeverity,
        repoId: hfRepoId || undefined,
        createBranch: hfCreateBranch,
        hotfixMeta: {
          reason: hfReason.trim(),
          impact: hfImpact.trim(),
          linkedBug: hfLinkedBug.trim().toUpperCase(),
          expeditedReason: hfExpeditedReason.trim(),
        },
      })
      onNotify(
        res.branchResult
          ? `Đã khởi tạo Hotfix ${res.issueKey} & nhánh ${res.branchResult.branchName}`
          : `Đã lưu đủ 4 trường bắt buộc cho Hotfix ${res.issueKey}`,
        'ok',
      )
      setFormOpen(false)
      await loadOverview()
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setStartingHotfix(false)
    }
  }

  async function handleInspectBackport() {
    if (bpLoading) return
    setBpLoading(true)
    setBpLastMr(null)
    try {
      const res = await inspectThreeWayBackport({
        repoId: bpRepoId || overview?.repos[0]?.id,
        issueKey: bpIssueKey.trim().toUpperCase() || undefined,
        branchName: bpSourceBranch.trim() || undefined,
      })
      setBpResult(res)
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setBpLoading(false)
    }
  }

  async function handleCreateBackportMr(targetBranchKey: 'staging' | 'develop') {
    if (bpMrBusyKey || !bpIssueKey.trim()) return
    setBpMrBusyKey(targetBranchKey)
    try {
      const res = await createBackportMr({
        repoId: bpRepoId || overview?.repos[0]?.id,
        issueKey: bpIssueKey.trim().toUpperCase(),
        sourceBranch: bpSourceBranch.trim() || `hotfix/${bpIssueKey.trim().toUpperCase()}`,
        targetBranchKey,
        commitHash: bpResult?.commitHash ?? undefined,
      })
      setBpLastMr(res)
      if (res.mr) {
        onNotify(`Đã tạo Backport MR !${res.mr.iid} → ${res.targetBranch}`, 'ok')
        await handleInspectBackport()
      } else {
        onNotify('Chưa cấu hình GitLab PAT — đã tạo lệnh git cherry-pick gợi ý bên dưới.', 'ok')
      }
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setBpMrBusyKey(null)
    }
  }

  function openFollowupDryRun(hotfix?: ActiveHotfixItemView) {
    const key = hotfix?.issueKey || overview?.activeHotfixes[0]?.issueKey || selectedRollbackKey || 'ACME-1099'
    const summaryText = hotfix?.summary || `Root cause & regression test cho ${key}`
    setFuHotfixKey(key)
    setFuSummary(`[Root Cause] ${key} — ${summaryText}`)
    setFuDescription(
      [
        `Follow-up xử lý triệt để nguyên nhân gốc sau sự cố Hotfix ${key}.`,
        hotfix?.hotfixMeta?.reason ? `- Nguyên nhân tạm ghi nhận: ${hotfix.hotfixMeta.reason}` : null,
        hotfix?.hotfixMeta?.impact ? `- Phạm vi ảnh hưởng PROD: ${hotfix.hotfixMeta.impact}` : null,
        '- Hành động cần làm: bổ sung unit/integration test, cảnh báo monitoring và rà soát edge cases.',
      ]
        .filter(Boolean)
        .join('\n'),
    )
    setFuResult(null)
    setFollowupModalOpen(true)
  }

  async function handleCreateFollowup() {
    if (fuCreating || !fuHotfixKey.trim() || !fuSummary.trim()) return
    setFuCreating(true)
    try {
      const res = await createFollowupRootCauseTicket({
        hotfixIssueKey: fuHotfixKey.trim().toUpperCase(),
        summary: fuSummary.trim(),
        description: fuDescription.trim(),
        priorityName: fuPriority,
        linkToHotfix: true,
      })
      setFuResult(res)
      onNotify(
        res.partialSuccess
          ? `Đã tạo ${res.createdKey} nhưng chưa gắn được link (${res.linkWarning})`
          : `Đã tạo Follow-up Ticket ${res.createdKey} và liên kết với ${res.hotfixIssueKey}`,
        res.partialSuccess ? 'err' : 'ok',
      )
      onJiraChanged?.()
      await loadOverview()
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setFuCreating(false)
    }
  }

  async function handleSavePostMortem() {
    if (pmSaving) return
    const firstHf = overview?.activeHotfixes[0]
    const key = firstHf?.issueKey || selectedRollbackKey || 'ACME-1099'
    setPmSaving(true)
    try {
      const res = await savePostMortemToPlaybook({
        hotfixIssueKey: key,
        summary: firstHf?.summary || `Production Incident ${key}`,
        hotfixMeta: firstHf?.hotfixMeta ?? undefined,
        followupIssueKey: fuResult?.createdKey ?? firstHf?.hotfixMeta?.followupIssueKey ?? undefined,
      })
      setPmResult(res)
      onNotify(`Đã lưu Post-Mortem "${res.title}" vào Sổ tay Playbook`, 'ok')
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setPmSaving(false)
    }
  }

  if (loading && !overview) {
    return (
      <div className="panel flex items-center gap-2 p-6 text-[13px] text-[#52525B] dark:text-zinc-400">
        <Loader2 size={15} className="animate-spin" />
        <span>Đang tải Hotfix Command Center, STG Freeze &amp; Rollback Runbooks...</span>
      </div>
    )
  }

  const freeze = overview?.effectiveStgFreeze

  return (
    <div className="space-y-4">
      {/* Khối 1: Bảng điều khiển STG Freeze (Đồng bộ qua Jira Live Sync + Override) */}
      <section
        className={`panel space-y-3 p-4 ${
          freeze?.active
            ? 'border-rose-300 bg-rose-50/50 dark:border-rose-900/70 dark:bg-rose-950/25'
            : ''
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Snowflake size={16} className={freeze?.active ? 'text-rose-600 dark:text-rose-400' : 'text-[#52525B]'} />
              <h2 className="text-[13.5px] font-semibold text-[#111111] dark:text-zinc-100">
                STG Freeze Control (Đồng bộ qua Jira Live Sync)
              </h2>
              <StatusBadge tone={freeze?.active ? 'danger' : 'success'}>
                {freeze?.active ? 'STG FREEZE ĐANG BẬT' : 'STAGING ĐANG MỞ'}
              </StatusBadge>
              {freeze?.source && freeze.source !== 'none' ? (
                <span className="rounded-full border border-[#E4E4E7] bg-white px-2 py-0.5 text-[11px] font-medium text-[#3F3F46] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                  Nguồn:{' '}
                  {freeze.source === 'jira_live_sync'
                    ? 'Tự động từ Jira Live Sync'
                    : freeze.source === 'manual'
                      ? 'Thủ công'
                      : 'Thủ công + Live Sync'}
                </span>
              ) : null}
            </div>
            <p className="text-[12px] text-[#52525B] dark:text-zinc-400">
              {freeze?.reason || 'Không có Hotfix đang mở — môi trường Staging cho phép tạo MR bình thường.'}
            </p>
            {freeze && freeze.activeHotfixKeys.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <span className="text-[11px] text-[#71717A] dark:text-zinc-400">Hotfix đang mở:</span>
                {freeze.activeHotfixKeys.map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => onOpenTask(k)}
                    className="rounded-full border border-rose-200 bg-white px-2 py-0.5 font-mono text-[11px] font-semibold text-rose-700 hover:bg-rose-50 dark:border-rose-900 dark:bg-zinc-900 dark:text-rose-300"
                  >
                    {k}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              value={freezeReasonDraft}
              onChange={(e) => setFreezeReasonDraft(e.target.value)}
              placeholder="Lý do bật/tắt Override..."
              className="field h-8 w-[240px] text-[12px]"
            />
            {freeze?.active ? (
              <button
                type="button"
                disabled={freezeBusy}
                onClick={() =>
                  void applyFreezePatch({
                    manualOverride: false,
                    manualUnfreezeOverride: freeze.activeHotfixKeys.length > 0,
                  })
                }
                className="btn btn-xs btn-soft"
              >
                {freezeBusy ? 'Đang lưu...' : 'Mở khóa Override (Tech Lead)'}
              </button>
            ) : (
              <button
                type="button"
                disabled={freezeBusy}
                onClick={() =>
                  void applyFreezePatch({
                    manualOverride: true,
                    manualUnfreezeOverride: false,
                  })
                }
                className="btn btn-xs bg-rose-700 text-white hover:bg-rose-800"
              >
                {freezeBusy ? 'Đang lưu...' : 'Bật STG Freeze thủ công'}
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Khối 2: Hotfix Command Center + 3-Way Backport Tracker */}
      <section className="grid gap-4 lg:grid-cols-2">
        {/* 2A: Active Hotfixes & 4 Mandatory Fields */}
        <div className="panel space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Flame size={15} className="text-rose-600 dark:text-rose-400" />
              <h2 className="text-[13.5px] font-semibold text-[#111111] dark:text-zinc-100">
                Hotfix Command Center ({overview?.activeHotfixes.length ?? 0})
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setFormOpen((v) => !v)}
              className="btn btn-xs btn-primary"
            >
              {formOpen ? 'Đóng form' : 'Khởi tạo / Cập nhật Hotfix'}
            </button>
          </div>

          {overview?.activeHotfixes && overview.activeHotfixes.length > 0 ? (
            <div className="space-y-2">
              {overview.activeHotfixes.map((hf) => {
                const slaMeta = slaBadgeMeta(hf.sla.status)
                return (
                  <div
                    key={hf.issueKey}
                    className="space-y-1.5 rounded-[10px] border border-[#E4E4E7] bg-[#FAFAFA] p-3 text-[12px] dark:border-zinc-800 dark:bg-zinc-900/60"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => onOpenTask(hf.issueKey)}
                          className="font-mono font-semibold text-[#111111] hover:underline dark:text-zinc-100"
                        >
                          {hf.issueKey}
                        </button>
                        <StatusBadge tone={slaMeta.tone}>
                          <Clock size={10.5} className="mr-1 inline" />
                          {hf.severity.toUpperCase()} ·{' '}
                          {hf.sla.remainingMinutes > 0
                            ? `còn ${hf.sla.remainingMinutes}m / ${hf.sla.targetMinutes}m`
                            : `quá ${Math.abs(hf.sla.remainingMinutes)}m`}
                        </StatusBadge>
                      </div>
                      <button
                        type="button"
                        onClick={() => openFollowupDryRun(hf)}
                        className="btn btn-xs btn-ghost inline-flex items-center gap-1"
                      >
                        <TicketPlus size={12} />
                        <span>Follow-up</span>
                      </button>
                    </div>
                    <p className="text-[#3F3F46] dark:text-zinc-300">{hf.summary}</p>
                    {!hf.mandatoryValidation.valid ? (
                      <p className="text-[11px] text-amber-700 dark:text-amber-300">
                        Chưa điền đủ 4 trường bắt buộc ({hf.mandatoryValidation.missingFields.join(', ')}) — bấm &quot;Khởi tạo / Cập nhật Hotfix&quot;.
                      </p>
                    ) : (
                      <p className="text-[11px] text-emerald-700 dark:text-emerald-300">
                        Đã đủ 4 trường bắt buộc · Linked Bug: {hf.hotfixMeta?.linkedBug}
                      </p>
                    )}
                  </div>
                )
              })}
            </div>
          ) : (
            <p className="text-[12px] text-[#71717A] dark:text-zinc-400">
              Không có ticket Hotfix nào đang mở.
            </p>
          )}

          {formOpen ? (
            <div className="space-y-2.5 rounded-[12px] border border-[#E4E4E7] bg-white p-3 text-[12px] dark:border-zinc-800 dark:bg-zinc-950">
              <div className="font-semibold text-[#111111] dark:text-zinc-100">
                Khóa cứng 4 trường Hotfix bắt buộc (ADR-013)
              </div>
              <div className="grid gap-2 sm:grid-cols-3">
                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-[#52525B] dark:text-zinc-400">Mã Hotfix</span>
                  <input
                    value={hfIssueKey}
                    onChange={(e) => setHfIssueKey(e.target.value.toUpperCase())}
                    placeholder="ACME-1099"
                    className="field font-mono"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-[#52525B] dark:text-zinc-400">Mức độ SLA</span>
                  <SelectDropdown
                    value={hfSeverity}
                    ariaLabel="Chọn mức độ Hotfix"
                    options={[
                      { value: 'critical', label: 'Critical (120m)' },
                      { value: 'high', label: 'High (240m)' },
                    ]}
                    onChange={(v) => setHfSeverity(v as HotfixSeverity)}
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] font-medium text-[#52525B] dark:text-zinc-400">Linked Bug / Incident *</span>
                  <input
                    value={hfLinkedBug}
                    onChange={(e) => setHfLinkedBug(e.target.value.toUpperCase())}
                    placeholder="ACME-1098"
                    className="field font-mono"
                  />
                </label>
              </div>
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-[#52525B] dark:text-zinc-400">1. Lý do sự cố (reason) *</span>
                <input
                  value={hfReason}
                  onChange={(e) => setHfReason(e.target.value)}
                  placeholder="VD: NullPointerException khi đơn hàng có dòng thuế 0%"
                  className="field"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-[#52525B] dark:text-zinc-400">2. Phạm vi ảnh hưởng PROD (impact) *</span>
                <input
                  value={hfImpact}
                  onChange={(e) => setHfImpact(e.target.value)}
                  placeholder="VD: ~5% phiếu nhập kho không chốt được công nợ"
                  className="field"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-[11px] font-medium text-[#52525B] dark:text-zinc-400">3. Lý do đẩy gấp (expeditedReason) *</span>
                <input
                  value={hfExpeditedReason}
                  onChange={(e) => setHfExpeditedReason(e.target.value)}
                  placeholder="VD: Chặn chốt sổ cuối ngày, không thể đợi đợt Release Thứ 5"
                  className="field"
                />
              </label>
              <label className="inline-flex cursor-pointer items-center gap-2 text-[11.5px]">
                <input
                  type="checkbox"
                  checked={hfCreateBranch}
                  onChange={(e) => setHfCreateBranch(e.target.checked)}
                  className="h-3.5 w-3.5 accent-[#111111] dark:accent-zinc-100"
                />
                <span>Tạo nhánh `hotfix/...` sạch từ Previous PROD Tag trên repo cục bộ</span>
              </label>
              {missingMandatoryFields.length > 0 ? (
                <p className="text-[11px] text-rose-700 dark:text-rose-300">
                  Còn thiếu bắt buộc: {missingMandatoryFields.join(', ')}.
                </p>
              ) : null}
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setFormOpen(false)} className="btn btn-xs btn-ghost">
                  Hủy
                </button>
                <button
                  type="button"
                  disabled={startingHotfix || missingMandatoryFields.length > 0 || !hfIssueKey.trim()}
                  onClick={() => void handleStartHotfix()}
                  className="btn btn-xs btn-primary"
                >
                  {startingHotfix ? 'Đang khởi tạo...' : 'Xác nhận & Khởi tạo Hotfix'}
                </button>
              </div>
            </div>
          ) : null}
        </div>

        {/* 2B: 3-Way Backport Tracker */}
        <div className="panel space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <GitBranch size={15} />
              <h2 className="text-[13.5px] font-semibold text-[#111111] dark:text-zinc-100">
                3-Way Backport Tracker (PROD → STG → DEV)
              </h2>
            </div>
            <button
              type="button"
              disabled={bpLoading}
              onClick={() => void handleInspectBackport()}
              className="btn btn-xs btn-soft inline-flex items-center gap-1"
            >
              <RefreshCw size={12} className={bpLoading ? 'animate-spin' : ''} />
              <span>Kiểm tra 3 nhánh</span>
            </button>
          </div>

          <div className="grid gap-2 sm:grid-cols-3 text-[12px]">
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-[#52525B] dark:text-zinc-400">Repo</span>
              <SelectDropdown
                value={bpRepoId || overview?.repos[0]?.id || ''}
                ariaLabel="Chọn repo kiểm tra Backport"
                options={(overview?.repos ?? []).map((r) => ({ value: r.id, label: r.name }))}
                onChange={setBpRepoId}
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-[#52525B] dark:text-zinc-400">Mã Hotfix</span>
              <input
                value={bpIssueKey}
                onChange={(e) => setBpIssueKey(e.target.value.toUpperCase())}
                placeholder="ACME-1099"
                className="field font-mono"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] font-medium text-[#52525B] dark:text-zinc-400">Source Branch</span>
              <input
                value={bpSourceBranch}
                onChange={(e) => setBpSourceBranch(e.target.value)}
                placeholder="hotfix/ACME-1099-null-guard"
                className="field font-mono"
              />
            </label>
          </div>

          {bpResult ? (
            <div className="grid gap-2 sm:grid-cols-3">
              {bpResult.branches.map((br) => (
                <div
                  key={br.key}
                  className={`space-y-2 rounded-[10px] border p-2.5 text-[11.5px] ${
                    br.merged
                      ? 'border-emerald-200 bg-emerald-50/70 dark:border-emerald-900/60 dark:bg-emerald-950/30'
                      : 'border-amber-200 bg-amber-50/70 dark:border-amber-900/60 dark:bg-amber-950/25'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1 font-semibold uppercase">
                    <span>{br.key}</span>
                    {br.merged ? (
                      <CheckCircle2 size={14} className="text-emerald-600" />
                    ) : (
                      <AlertTriangle size={14} className="text-amber-600" />
                    )}
                  </div>
                  <div className="truncate font-mono text-[11px] text-[#52525B] dark:text-zinc-400">{br.ref}</div>
                  {br.merged ? (
                    <div className="text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                      Đã vào ({br.detectionMethod === 'cherry_pick_key' ? 'cherry-pick' : 'ancestor'})
                    </div>
                  ) : br.openMr ? (
                    <a
                      href={br.openMr.webUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-[#111111] underline dark:text-zinc-100"
                    >
                      <span>MR !{br.openMr.iid} ({br.openMr.state})</span>
                      <ExternalLink size={11} />
                    </a>
                  ) : br.key !== 'production' ? (
                    <button
                      type="button"
                      disabled={bpMrBusyKey === br.key}
                      onClick={() => void handleCreateBackportMr(br.key as 'staging' | 'develop')}
                      className="btn btn-xs btn-primary w-full inline-flex items-center justify-center gap-1"
                    >
                      <GitMerge size={11.5} />
                      <span>{bpMrBusyKey === br.key ? 'Đang tạo...' : `Tạo MR ${br.key}`}</span>
                    </button>
                  ) : (
                    <span className="text-[11px] text-rose-700 dark:text-rose-300">Chưa có trên production</span>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className="text-[12px] text-[#71717A] dark:text-zinc-400">
              Bấm <strong>Kiểm tra 3 nhánh</strong> để đối chiếu commit Hotfix trên <code>production</code> → <code>staging</code> → <code>develop</code> (nhận diện cả merge trực tiếp lẫn cherry-pick).
            </p>
          )}

          {bpLastMr?.fallbackCommand ? (
            <div className="rounded-[8px] border border-[#E4E4E7] bg-[#FAFAFA] p-2 font-mono text-[11px] dark:border-zinc-800 dark:bg-zinc-900">
              {bpLastMr.fallbackCommand}
            </div>
          ) : null}
        </div>
      </section>

      {/* Khối 3: Thẻ Rollback Khẩn Cấp & Post-Mortem */}
      <section className="panel space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <RotateCcw size={15} />
            <h2 className="text-[13.5px] font-semibold text-[#111111] dark:text-zinc-100">
              Thẻ Rollback Khẩn Cấp &amp; Post-Mortem (Zero-Typing)
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="w-[210px]">
              <SelectDropdown
                value={selectedRollbackKey}
                ariaLabel="Chọn US / Release để xem Thẻ Rollback"
                options={(overview?.rollbackCandidates ?? []).map((c) => ({
                  value: c.issueKey,
                  label: `${c.issueKey} (${c.servicesCount} svc)`,
                }))}
                onChange={setSelectedRollbackKey}
              />
            </div>
            <button
              type="button"
              disabled={!rollbackCard?.markdown}
              onClick={() => {
                if (!rollbackCard?.markdown) return
                void navigator.clipboard
                  .writeText(rollbackCard.markdown)
                  .then(() => onNotify(`Đã copy Runbook Rollback ${rollbackCard.issueKey}`, 'ok'))
                  .catch((err) => onNotify(errorText(err), 'err'))
              }}
              className="btn btn-xs btn-soft inline-flex items-center gap-1"
            >
              <ClipboardCopy size={12} />
              <span>Copy Runbook Rollback</span>
            </button>
            <button
              type="button"
              onClick={() => openFollowupDryRun(overview?.activeHotfixes[0])}
              className="btn btn-xs btn-soft inline-flex items-center gap-1"
            >
              <TicketPlus size={12} />
              <span>Tạo Follow-up Root Cause</span>
            </button>
            <button
              type="button"
              disabled={pmSaving}
              onClick={() => void handleSavePostMortem()}
              className="btn btn-xs btn-primary inline-flex items-center gap-1"
            >
              <BookOpen size={12} />
              <span>{pmSaving ? 'Đang lưu...' : 'Lưu Post-Mortem vào Playbook'}</span>
            </button>
          </div>
        </div>

        {pmResult ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-emerald-200 bg-emerald-50/75 px-3 py-2 text-[12px] text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200">
            <div className="flex items-center gap-1.5">
              <ShieldCheck size={14} />
              <span>
                Đã lưu <strong>{pmResult.title}</strong> vào Sổ tay Playbook ({pmResult.mdRelativePath ?? pmResult.noteId}).
              </span>
            </div>
            {onOpenPlaybookNote ? (
              <button
                type="button"
                onClick={() => onOpenPlaybookNote(pmResult.noteId)}
                className="btn btn-xs btn-soft"
              >
                Mở trong Sổ tay
              </button>
            ) : null}
          </div>
        ) : null}

        {rollbackLoading && !rollbackCard ? (
          <div className="flex items-center gap-2 py-4 text-[12px] text-[#71717A]">
            <Loader2 size={14} className="animate-spin" />
            <span>Đang dựng Thẻ Rollback ngược deployOrder...</span>
          </div>
        ) : rollbackCard ? (
          <div className="space-y-3">
            {rollbackCard.missingPreviousProdTags.length > 0 || rollbackCard.missingMigrationRollbacks.length > 0 ? (
              <div className="rounded-[10px] border border-rose-200 bg-rose-50/75 p-2.5 text-[12px] text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/35 dark:text-rose-200">
                <div className="flex items-center gap-1.5 font-semibold">
                  <ShieldAlert size={14} />
                  <span>Cảnh báo thiếu dữ liệu Rollback</span>
                </div>
                {rollbackCard.missingPreviousProdTags.length > 0 ? (
                  <p className="mt-0.5 text-[11.5px]">
                    Thiếu Previous PROD Tag: {rollbackCard.missingPreviousProdTags.join(', ')}
                  </p>
                ) : null}
                {rollbackCard.missingMigrationRollbacks.length > 0 ? (
                  <p className="mt-0.5 text-[11.5px]">
                    Thiếu script DB Migration Rollback: {rollbackCard.missingMigrationRollbacks.join(', ')}
                  </p>
                ) : null}
              </div>
            ) : null}

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-[12px]">
                <thead>
                  <tr className="border-b border-[#EBEBEB] text-[11px] uppercase tracking-wide text-[#71717A] dark:border-zinc-800 dark:text-zinc-400">
                    <th className="py-2 pr-3">Bước hạ</th>
                    <th className="py-2 pr-3">Deploy #</th>
                    <th className="py-2 pr-3">Service</th>
                    <th className="py-2 pr-3">Tag hiện tại</th>
                    <th className="py-2 pr-3">Hạ về (Prev PROD Tag)</th>
                    <th className="py-2">DB Migration Rollback</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F4F4F5] dark:divide-zinc-800">
                  {rollbackCard.servicesOrderedForRollback.map((row) => (
                    <tr key={`${row.serviceName}-${row.rollbackOrder}`}>
                      <td className="py-2 pr-3 font-mono font-semibold text-[#111111] dark:text-zinc-100">
                        #{row.rollbackOrder}
                      </td>
                      <td className="py-2 pr-3 font-mono text-[#71717A] dark:text-zinc-400">
                        {row.deployOrder ?? '—'}
                      </td>
                      <td className="py-2 pr-3 font-semibold text-[#111111] dark:text-zinc-100">
                        {row.serviceName}
                      </td>
                      <td className="py-2 pr-3 font-mono text-[11px]">{row.currentTag ?? '—'}</td>
                      <td className="py-2 pr-3 font-mono text-[11px]">
                        {row.previousProdTag ? (
                          <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                            {row.previousProdTag}
                          </span>
                        ) : (
                          <span className="font-semibold text-rose-600 dark:text-rose-400">THIẾU TAG</span>
                        )}
                      </td>
                      <td className="py-2 font-mono text-[11px]">
                        {!row.hasMigration ? (
                          <span className="text-[#71717A] dark:text-zinc-400">Không có</span>
                        ) : row.migrationRollback ? (
                          <span className="text-[#111111] dark:text-zinc-200">{row.migrationRollback}</span>
                        ) : (
                          <span className="font-semibold text-rose-600 dark:text-rose-400">THIẾU SCRIPT</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <p className="text-[12px] text-[#71717A] dark:text-zinc-400">
            Chọn một US / Release đã có Manifest để dựng Thẻ Rollback khẩn cấp.
          </p>
        )}
      </section>

      {/* Modal Dry-Run Follow-up Root Cause Ticket */}
      {followupModalOpen
        ? createPortal(
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Tạo Follow-up Root Cause Ticket"
              className="fixed inset-0 z-[140] flex items-center justify-center bg-black/50 p-4"
              onClick={() => setFollowupModalOpen(false)}
            >
              <div
                onClick={(e) => e.stopPropagation()}
                className="flex max-h-[88vh] w-full max-w-[660px] flex-col overflow-hidden rounded-[14px] border border-[#E4E4E7] bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-950"
              >
                <header className="flex items-center justify-between border-b border-[#EBEBEB] px-4 py-3 dark:border-zinc-800">
                  <div>
                    <h3 className="text-[14.5px] font-semibold text-[#111111] dark:text-zinc-100">
                      Dry-Run — Tạo Follow-up Root Cause Ticket
                    </h3>
                    <p className="text-[11.5px] text-[#71717A] dark:text-zinc-400">
                      Liên kết tự động với {fuHotfixKey}, lọc qua Secret Guard &amp; bọc active-submission.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setFollowupModalOpen(false)}
                    className="icon-btn icon-btn-sm"
                    aria-label="Đóng"
                  >
                    <X size={16} />
                  </button>
                </header>

                <div className="scroll-stable min-h-0 flex-1 space-y-3 overflow-y-auto p-4 text-[12px]">
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <label className="space-y-1">
                      <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Ticket Hotfix liên kết</span>
                      <input
                        value={fuHotfixKey}
                        onChange={(e) => setFuHotfixKey(e.target.value.toUpperCase())}
                        className="field font-mono"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Priority</span>
                      <SelectDropdown
                        value={fuPriority}
                        ariaLabel="Chọn Priority Follow-up Ticket"
                        options={[
                          { value: 'Highest', label: 'Highest' },
                          { value: 'High', label: 'High' },
                          { value: 'Medium', label: 'Medium' },
                        ]}
                        onChange={setFuPriority}
                      />
                    </label>
                  </div>

                  <label className="block space-y-1">
                    <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Tiêu đề Ticket</span>
                    <input
                      value={fuSummary}
                      onChange={(e) => setFuSummary(e.target.value)}
                      className="field"
                    />
                  </label>

                  <label className="block space-y-1">
                    <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Mô tả (lọc Secret Guard khi gửi)</span>
                    <textarea
                      rows={6}
                      value={fuDescription}
                      onChange={(e) => setFuDescription(e.target.value)}
                      className="field font-mono text-[11.5px]"
                    />
                  </label>

                  {fuResult ? (
                    <div
                      className={`rounded-[10px] border p-2.5 text-[12px] ${
                        fuResult.partialSuccess
                          ? 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/35 dark:text-amber-200'
                          : 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200'
                      }`}
                    >
                      <div className="font-semibold">
                        Đã tạo {fuResult.createdKey} {fuResult.linked ? `(đã liên kết ${fuResult.hotfixIssueKey})` : ''}
                      </div>
                      {fuResult.linkWarning ? <p className="mt-0.5 text-[11.5px]">{fuResult.linkWarning}</p> : null}
                    </div>
                  ) : null}
                </div>

                <footer className="flex items-center justify-end gap-2 border-t border-[#EBEBEB] px-4 py-3 dark:border-zinc-800">
                  <button type="button" onClick={() => setFollowupModalOpen(false)} className="btn btn-xs btn-soft">
                    Đóng
                  </button>
                  <button
                    type="button"
                    disabled={fuCreating || !fuSummary.trim() || !fuHotfixKey.trim()}
                    onClick={() => void handleCreateFollowup()}
                    className="btn btn-xs btn-primary"
                  >
                    {fuCreating ? 'Đang tạo...' : 'Tạo Follow-up Ticket trên Jira'}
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
