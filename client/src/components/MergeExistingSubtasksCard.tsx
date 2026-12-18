import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Merge,
  ShieldAlert,
  X,
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import {
  errorText,
  executeMergeExistingSubtasks,
  previewMergeExistingSubtasks,
} from '../api/client'
import { detectSecrets, redactText } from '../notes'
import type {
  AssigneeTarget,
  MergeExistingSubtasksPreviewResponse,
  MergeExistingSubtasksResult,
  SubtaskIssueTypeOption,
} from '../types'
import { jiraStatusTone } from '../semantic'
import { toSafeHttpUrl } from '../utils/safe-url'
import {
  buildMergePreviewDraftText,
  computeSourceKeysForMerge,
} from '../utils/merge-subtasks'
import { exceedsOneDayEstimate } from '../utils/us-breakdown'
import { SelectDropdown } from './SelectDropdown'
import { StatusBadge } from './StatusBadge'

type Props = {
  parentKey: string
  selectedKeys: string[]
  defaultIssueTypeId?: string | null
  subtaskIssueTypes?: readonly SubtaskIssueTypeOption[]
  defaultAssignee?: AssigneeTarget | null
  onClose: () => void
  onOpenTask: (key: string) => void
  onNotify: (message: string, tone: 'ok' | 'err') => void
  onMerged: () => void
}

export function MergeExistingSubtasksCard({
  parentKey,
  selectedKeys,
  defaultIssueTypeId,
  subtaskIssueTypes = [],
  defaultAssignee = null,
  onClose,
  onOpenTask,
  onNotify,
  onMerged,
}: Props) {
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [preview, setPreview] = useState<MergeExistingSubtasksPreviewResponse | null>(null)

  const [targetMode, setTargetMode] = useState<'existing' | 'new'>('existing')
  const [targetKey, setTargetKey] = useState<string>('')
  const [newIssueTypeId, setNewIssueTypeId] = useState<string>(defaultIssueTypeId ?? '')

  const [mergedSummary, setMergedSummary] = useState('')
  const [mergedDescription, setMergedDescription] = useState('')
  const [mergedEstimate, setMergedEstimate] = useState('')
  const [editedText, setEditedText] = useState(false)

  const [closeSources, setCloseSources] = useState(true)
  const [addCommentToSources, setAddCommentToSources] = useState(true)
  const [linkSources, setLinkSources] = useState(true)
  const [sourceTransitions, setSourceTransitions] = useState<Record<string, string>>({})
  const [excludedKeys, setExcludedKeys] = useState<string[]>([])

  const [submitting, setSubmitting] = useState(false)
  const [result, setResult] = useState<MergeExistingSubtasksResult | null>(null)

  const keysSignature = selectedKeys.join(',')

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setLoadError(null)
    setResult(null)
    setEditedText(false)

    void previewMergeExistingSubtasks(parentKey, selectedKeys)
      .then((data) => {
        if (cancelled) return
        setPreview(data)
        setExcludedKeys([])
        const initialTarget = data.defaultTargetKey ?? data.sources[0]?.key ?? ''
        setTargetKey(initialTarget)
        setTargetMode('existing')
        setMergedSummary(data.suggestedSummary)
        setMergedDescription(data.suggestedDescription)
        setMergedEstimate(data.totalOriginalEstimate ?? '')
        const initialTransitions: Record<string, string> = {}
        for (const s of data.sources) {
          if (s.suggestedCloseTransitionId) {
            initialTransitions[s.key] = s.suggestedCloseTransitionId
          }
        }
        setSourceTransitions(initialTransitions)
      })
      .catch((error) => {
        if (!cancelled) setLoadError(errorText(error))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parentKey, keysSignature])

  const activeSources = useMemo(() => {
    if (!preview) return []
    const excluded = new Set(excludedKeys)
    return preview.sources.filter((s) => !excluded.has(s.key))
  }, [excludedKeys, preview])

  const sourceKeys = useMemo(() => {
    if (activeSources.length === 0) return []
    return computeSourceKeysForMerge(activeSources, targetMode, targetKey)
  }, [activeSources, targetKey, targetMode])

  const sourceItems = useMemo(() => {
    const set = new Set(sourceKeys)
    return activeSources.filter((s) => set.has(s.key))
  }, [activeSources, sourceKeys])

  const sourcesWithWorklogOrAttachment = useMemo(
    () => sourceItems.filter((s) => s.worklogCount > 0 || s.timeSpentSeconds > 0 || s.attachmentCount > 0),
    [sourceItems],
  )

  const dailyTargetHours = preview?.dailyTargetHours && preview.dailyTargetHours > 0 ? preview.dailyTargetHours : 9
  const estimateOverOneDay = exceedsOneDayEstimate(mergedEstimate, dailyTargetHours)

  const secretWarnings = useMemo(() => {
    return detectSecrets(`${mergedSummary}\n${mergedDescription}`)
  }, [mergedDescription, mergedSummary])

  function handleTargetChange(nextMode: 'existing' | 'new', nextTargetKey: string) {
    setTargetMode(nextMode)
    setTargetKey(nextTargetKey)
    if (!editedText && activeSources.length > 0) {
      const nextDraft = buildMergePreviewDraftText(
        activeSources,
        nextMode === 'existing' ? nextTargetKey : null,
      )
      setMergedSummary(nextDraft.summary)
      setMergedDescription(nextDraft.description)
    }
  }

  function handleKeepTwoSubtasks() {
    if (activeSources.length < 3) return
    const candidates = sourceItems.length > 1 ? sourceItems : activeSources
    const extraToKeep = candidates[candidates.length - 1]
    if (!extraToKeep) return
    const nextExcluded = [...excludedKeys, extraToKeep.key]
    const nextActive = activeSources.filter((s) => s.key !== extraToKeep.key)
    setExcludedKeys(nextExcluded)
    if (nextActive.length > 0) {
      const nextDraft = buildMergePreviewDraftText(
        nextActive,
        targetMode === 'existing' ? targetKey : null,
      )
      setMergedSummary(nextDraft.summary)
      setMergedDescription(nextDraft.description)
      const remainingHours = nextActive.reduce(
        (sum, s) => sum + ((s.originalEstimateSeconds ?? 0) > 0 ? (s.originalEstimateSeconds ?? 0) / 3600 : 0),
        0,
      )
      if (remainingHours > 0) {
        const roundedMins = Math.round(remainingHours * 60)
        const hh = Math.floor(roundedMins / 60)
        const mm = roundedMins % 60
        setMergedEstimate(hh > 0 && mm > 0 ? `${hh}h ${mm}m` : hh > 0 ? `${hh}h` : `${mm}m`)
      }
    }
    onNotify(`Đã tách ${extraToKeep.key} ra khỏi lượt gộp để giữ tối thiểu 2 Sub-task`, 'ok')
  }

  function handleMaskSecrets() {
    setMergedSummary((cur) => redactText(cur))
    setMergedDescription((cur) => redactText(cur))
    onNotify('Đã che chuỗi nhạy cảm trong nội dung gộp', 'ok')
  }

  async function handleExecuteMerge() {
    if (submitting || !preview) return
    if (!mergedSummary.trim()) {
      onNotify('Tiêu đề Sub-task sau khi gộp không được để trống', 'err')
      return
    }
    if (targetMode === 'existing' && !targetKey) {
      onNotify('Hãy chọn 1 Sub-task Đích để giữ lại', 'err')
      return
    }
    if (sourceKeys.length === 0) {
      onNotify('Cần ít nhất 1 Sub-task nguồn để gộp', 'err')
      return
    }

    setSubmitting(true)
    try {
      const filteredTransitions: Record<string, string> = {}
      for (const sk of sourceKeys) {
        const tid = sourceTransitions[sk]?.trim()
        if (tid) filteredTransitions[sk] = tid
      }

      const res = await executeMergeExistingSubtasks(parentKey, {
        targetMode,
        targetKey: targetMode === 'existing' ? targetKey : null,
        sourceKeys,
        mergedSummary: mergedSummary.trim(),
        mergedDescription: mergedDescription.trim(),
        mergedOriginalEstimate: mergedEstimate.trim() || null,
        issueTypeId: targetMode === 'new' ? newIssueTypeId || undefined : undefined,
        components: preview.combinedComponents.length > 0 ? preview.combinedComponents : undefined,
        priority: preview.suggestedPriority,
        labels: preview.combinedLabels.length > 0 ? preview.combinedLabels : undefined,
        assignee: targetMode === 'new' ? defaultAssignee : undefined,
        closeSources,
        sourceTransitions: filteredTransitions,
        addCommentToSources,
        linkSources,
      })

      setResult(res)
      onMerged()
      const closedCount = res.sourceResults.filter((r) => r.transitioned).length
      if (res.ok) {
        onNotify(
          `Đã gộp thành công vào ${res.targetKey}${closedCount > 0 ? ` · Đã đóng ${closedCount} Sub-task nguồn` : ''}`,
          'ok',
        )
      } else {
        onNotify(
          `Đã cập nhật ${res.targetKey} nhưng có Sub-task nguồn chưa đóng được — kiểm tra chi tiết bên dưới`,
          'err',
        )
      }
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="space-y-3 rounded-[12px] border border-[var(--line-strong)] bg-[var(--surface)] p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Merge size={15} strokeWidth={1.6} className="text-[var(--text)]" />
          <h3 className="text-[13px] font-semibold text-[var(--text)]">
            Gộp {selectedKeys.length} Sub-task đã có trên {parentKey}
          </h3>
        </div>
        <button
          type="button"
          onClick={onClose}
          disabled={submitting}
          className="btn btn-xs"
        >
          <X size={12} strokeWidth={1.5} />
          <span>Đóng</span>
        </button>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 py-4 text-[12px] text-[var(--muted)]">
          <Loader2 size={14} className="animate-spin" />
          <span>Đang đọc mô tả, estimate, worklog và workflow từ Jira...</span>
        </div>
      ) : loadError ? (
        <div className="callout callout-bad">{loadError}</div>
      ) : preview ? (
        <>
          {preview.warnings.length > 0 ? (
            <div className="space-y-1 rounded-[10px] border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[12px] text-[#92400E] dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200">
              {preview.warnings.map((warn, idx) => (
                <div key={idx} className="flex items-start gap-1.5">
                  <AlertTriangle size={13} strokeWidth={1.6} className="mt-0.5 shrink-0 text-[#D97706] dark:text-amber-400" />
                  <span>{warn}</span>
                </div>
              ))}
            </div>
          ) : null}

          {/* Target selection */}
          <div className="inset space-y-2.5 p-3">
            <div className="label">1. Chọn đích giữ lại sau khi gộp</div>
            <div className="flex flex-wrap items-center gap-3 text-[12px]">
              <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-[var(--text)]">
                <input
                  type="radio"
                  name="mergeTargetMode"
                  checked={targetMode === 'existing'}
                  disabled={submitting || Boolean(result?.ok)}
                  onChange={() => handleTargetChange('existing', targetKey || preview.sources[0]?.key || '')}
                  className="accent-[#111111]"
                />
                <span>Gộp vào 1 Sub-task có sẵn</span>
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-[var(--text)]">
                <input
                  type="radio"
                  name="mergeTargetMode"
                  checked={targetMode === 'new'}
                  disabled={submitting || Boolean(result?.ok)}
                  onChange={() => handleTargetChange('new', '')}
                  className="accent-[#111111]"
                />
                <span>Tạo 1 Sub-task mới để gộp tất cả vào</span>
              </label>
            </div>

            {targetMode === 'existing' ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[12px] text-[var(--muted)]">Sub-task giữ lại:</span>
                <SelectDropdown
                  variant="compact"
                  value={targetKey}
                  disabled={submitting || Boolean(result?.ok)}
                  onChange={(val) => handleTargetChange('existing', val)}
                  ariaLabel="Chọn Sub-task Đích giữ lại"
                  options={activeSources.map((s) => ({
                    value: s.key,
                    label: `${s.key} · ${s.summary.slice(0, 48)}${s.summary.length > 48 ? '…' : ''}`,
                    meta: s.worklogCount > 0 ? 'Đã có worklog' : s.originalEstimate || undefined,
                  }))}
                />
              </div>
            ) : subtaskIssueTypes.length > 1 ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[12px] text-[var(--muted)]">Loại Sub-task mới:</span>
                <SelectDropdown
                  variant="compact"
                  value={newIssueTypeId}
                  disabled={submitting || Boolean(result?.ok)}
                  onChange={setNewIssueTypeId}
                  ariaLabel="Loại Sub-task mới"
                  options={subtaskIssueTypes.map((t) => ({ value: t.id, label: t.name }))}
                />
              </div>
            ) : null}
          </div>

          {/* Merged summary / estimate / description */}
          <div className="space-y-2.5">
            <div className="grid gap-2 md:grid-cols-[1fr_110px]">
              <label className="label block">
                Tiêu đề sau khi gộp
                <input
                  type="text"
                  value={mergedSummary}
                  disabled={submitting || Boolean(result?.ok)}
                  onChange={(event) => {
                    setEditedText(true)
                    setMergedSummary(event.target.value)
                  }}
                  className="field mt-1 text-[12.5px] font-medium"
                />
              </label>
              <label className="label block">
                Estimate tổng
                <input
                  type="text"
                  value={mergedEstimate}
                  disabled={submitting || Boolean(result?.ok)}
                  onChange={(event) => setMergedEstimate(event.target.value)}
                  placeholder="4h"
                  className="field mt-1 text-center font-mono text-[12px] tabular-nums"
                />
              </label>
            </div>

            <label className="label block">
              Mô tả tổng hợp (gửi sang {targetMode === 'new' ? 'Sub-task mới' : targetKey})
              <textarea
                rows={5}
                value={mergedDescription}
                disabled={submitting || Boolean(result?.ok)}
                onChange={(event) => {
                  setEditedText(true)
                  setMergedDescription(event.target.value)
                }}
                className="field mt-1 font-mono text-[11.5px]"
              />
            </label>

            {estimateOverOneDay ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[12px] text-[#92400E] dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200">
                <div className="flex min-w-0 flex-1 items-start gap-1.5">
                  <AlertTriangle size={14} strokeWidth={1.6} className="mt-0.5 shrink-0 text-[#D97706] dark:text-amber-400" />
                  <span>
                    <strong>Quá 1 ngày cấu hình ({dailyTargetHours}h):</strong> Tổng estimate ({mergedEstimate}) vượt 1 ngày — quy tắc khuyến nghị <strong>giữ tối thiểu 2 Sub-task</strong> khi khối lượng &gt; {dailyTargetHours}h.
                  </span>
                </div>
                {activeSources.length >= 3 && !result ? (
                  <button
                    type="button"
                    onClick={handleKeepTwoSubtasks}
                    className="btn btn-xs shrink-0"
                  >
                    Giữ 2 Sub-task (Bỏ bớt 1 nguồn)
                  </button>
                ) : null}
              </div>
            ) : null}

            {sourcesWithWorklogOrAttachment.length > 0 && closeSources ? (
              <div className="flex items-start gap-2 rounded-[10px] border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[12px] text-[#92400E] dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200">
                <AlertTriangle size={14} strokeWidth={1.6} className="mt-0.5 shrink-0 text-[#D97706] dark:text-amber-400" />
                <span>
                  <strong>Cảnh báo nguồn đang có worklog/đính kèm:</strong>{' '}
                  {sourcesWithWorklogOrAttachment.map((s) => s.key).join(', ')} nằm trong danh sách sắp đóng — cân nhắc đổi task có worklog làm <strong>Sub-task Đích</strong> ở Bước 1.
                </span>
              </div>
            ) : null}

            {secretWarnings.length > 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-[12px] text-[#92400E] dark:border-amber-800/60 dark:bg-amber-950/40 dark:text-amber-200">
                <div className="flex items-center gap-1.5">
                  <ShieldAlert size={14} strokeWidth={1.6} className="shrink-0" />
                  <span>Secret Guard phát hiện {secretWarnings.map((w) => w.label).join(', ')}.</span>
                </div>
                <button type="button" onClick={handleMaskSecrets} className="btn btn-xs">
                  Che ngay
                </button>
              </div>
            ) : null}
          </div>

          {/* Cleanup plan for source Sub-tasks */}
          <div className="inset space-y-2 p-3">
            <div className="label">
              2. Dọn {sourceItems.length} Sub-task nguồn ({sourceKeys.join(', ')})
            </div>
            <div className="flex flex-wrap items-center gap-4 text-[12px] text-[var(--text)]">
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={closeSources}
                  disabled={submitting || Boolean(result?.ok)}
                  onChange={(e) => setCloseSources(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-[#111111]"
                />
                <span>Chuyển trạng thái đóng</span>
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={addCommentToSources}
                  disabled={submitting || Boolean(result?.ok)}
                  onChange={(e) => setAddCommentToSources(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-[#111111]"
                />
                <span>Gửi comment &ldquo;Đã gộp vào...&rdquo;</span>
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={linkSources}
                  disabled={submitting || Boolean(result?.ok)}
                  onChange={(e) => setLinkSources(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-[#111111]"
                />
                <span>Gắn liên kết issue (Relates/Duplicate)</span>
              </label>
            </div>

            {closeSources ? (
              <div className="space-y-1.5 pt-1">
                {sourceItems.map((src) => (
                  <div
                    key={src.key}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px]"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="font-mono text-[11.5px] font-semibold text-[var(--text)]">{src.key}</span>
                      <StatusBadge tone={jiraStatusTone(src.status, src.statusCategory)} surface="white">
                        {src.status || 'Open'}
                      </StatusBadge>
                      <span className="truncate text-[var(--muted)]">{src.summary}</span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] text-[var(--faint)]">→</span>
                      {src.transitions.length > 0 ? (
                        <SelectDropdown
                          variant="compact"
                          value={sourceTransitions[src.key] ?? src.suggestedCloseTransitionId ?? ''}
                          disabled={submitting || Boolean(result?.ok)}
                          onChange={(val) =>
                            setSourceTransitions((prev) => ({ ...prev, [src.key]: val }))
                          }
                          ariaLabel={`Transition đóng ${src.key}`}
                          options={src.transitions.map((t) => ({
                            value: t.id,
                            label: t.toName ? `${t.name} (${t.toName})` : t.name,
                          }))}
                        />
                      ) : (
                        <span className="text-[11px] text-bad">Không có transition khả dụng</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
          </div>

          {/* Result summary */}
          {result ? (
            <div className="space-y-2 rounded-[10px] border border-emerald-200 bg-emerald-50/50 p-3 text-[12px] text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/25 dark:text-emerald-200">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-medium">
                  <CheckCircle2 size={15} strokeWidth={1.6} className="shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <span>
                    {result.targetCreated ? 'Đã tạo Sub-task Đích mới' : 'Đã cập nhật Sub-task Đích'}{' '}
                    <strong className="font-mono">{result.targetKey}</strong>
                    {result.estimateApplied ? ` · Estimate ${result.estimateApplied}` : ''}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  {result.targetKey ? (
                    <button
                      type="button"
                      onClick={() => result.targetKey && onOpenTask(result.targetKey)}
                      className="btn btn-xs"
                    >
                      Mở {result.targetKey} →
                    </button>
                  ) : null}
                  {result.targetUrl && toSafeHttpUrl(result.targetUrl) ? (
                    <a
                      href={toSafeHttpUrl(result.targetUrl)}
                      target="_blank"
                      rel="noreferrer"
                      className="icon-btn icon-btn-sm"
                    >
                      <ExternalLink size={11} strokeWidth={1.5} />
                    </a>
                  ) : null}
                </div>
              </div>
              {result.sourceResults.map((sr) => (
                <div key={sr.key} className="text-[11.5px] text-[var(--text)]">
                  • <strong className="font-mono">{sr.key}</strong>:{' '}
                  {sr.error ? (
                    <span className="text-bad">{sr.error}</span>
                  ) : (
                    <span>
                      {sr.transitioned ? `Đã chuyển sang ${sr.targetStatusName || 'đóng'}` : 'Giữ trạng thái'}
                      {sr.commented ? ' · Đã comment' : ''}
                      {sr.linked ? ' · Đã link' : ''}
                    </span>
                  )}
                  {sr.warning ? <span className="ml-1 text-[#B45309] dark:text-amber-300">({sr.warning})</span> : null}
                </div>
              ))}
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={onClose}
                disabled={submitting}
                className="btn"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={submitting || !mergedSummary.trim() || sourceKeys.length === 0}
                onClick={() => void handleExecuteMerge()}
                className="btn btn-primary"
              >
                {submitting ? (
                  <>
                    <Loader2 size={14} className="animate-spin" />
                    <span>Đang gộp trên Jira...</span>
                  </>
                ) : (
                  <>
                    <Merge size={14} strokeWidth={1.5} />
                    <span>
                      {targetMode === 'new'
                        ? `Tạo Sub-task mới & Gộp ${sourceKeys.length} task`
                        : `Xác nhận gộp vào ${targetKey}`}
                    </span>
                  </>
                )}
              </button>
            </div>
          )}
        </>
      ) : null}
    </div>
  )
}
