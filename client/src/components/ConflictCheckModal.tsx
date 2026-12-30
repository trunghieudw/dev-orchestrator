import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  AlertTriangle,
  Check,
  Copy,
  FileWarning,
  GitBranch,
  GitCompareArrows,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Terminal,
  X,
} from 'lucide-react'
import { checkGitConflicts, errorText, evaluatePreStagingGate, getWorkflowPolicy } from '../api/client'
import type { BadgeTone } from '../semantic'
import type { ConflictCheckResponse, ConflictFileDetail, PreStagingGateResult, RepoConflictCheckResult } from '../types'
import { SlidingTabs } from './SlidingTabs'
import { StatusBadge } from './StatusBadge'

export function conflictStatusBadgeMeta(
  repo: Pick<
    RepoConflictCheckResult,
    'status' | 'behindTarget' | 'targetBranch' | 'upstreamBranch' | 'conflictFiles' | 'upstreamConflictFiles' | 'dirtyOverlapFiles'
  >,
): { tone: BadgeTone; label: string; shortLabel: string } {
  switch (repo.status) {
    case 'clean':
      return {
        tone: 'success',
        label: 'Sẵn sàng push · Không conflict',
        shortLabel: 'Không conflict',
      }
    case 'auto_mergeable':
      return {
        tone: 'info',
        label: `Chậm ${repo.behindTarget} commit · Tự merge sạch`,
        shortLabel: `Tự merge sạch (-${repo.behindTarget})`,
      }
    case 'dirty_risk':
      return {
        tone: 'warning',
        label: `Nguy cơ ở ${repo.dirtyOverlapFiles.length} file đang sửa dở`,
        shortLabel: `Nguy cơ ${repo.dirtyOverlapFiles.length} file sửa dở`,
      }
    case 'push_diverged':
      return {
        tone: 'warning',
        label: 'Remote có commit mới · Cần pull',
        shortLabel: 'Cần pull remote',
      }
    case 'conflict': {
      const total = repo.conflictFiles.length + repo.upstreamConflictFiles.length
      const vs = repo.conflictFiles.length > 0 ? repo.targetBranch : repo.upstreamBranch || 'remote'
      return {
        tone: 'danger',
        label: `Conflict ${total} file với ${vs}`,
        shortLabel: `Conflict ${total} file`,
      }
    }
  }
}

function formatCheckedAt(iso: string): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
}

function conflictTypeBadgeLabel(file: ConflictFileDetail): { tone: BadgeTone; text: string } {
  if (file.source === 'dirty_overlap') return { tone: 'warning', text: 'trùng file đang sửa' }
  if (file.conflictType === 'modify/delete' || file.conflictType === 'rename/delete') {
    return { tone: 'danger', text: file.conflictType }
  }
  if (file.conflictType === 'add/add' || file.conflictType === 'rename/rename') {
    return { tone: 'warning', text: file.conflictType }
  }
  return { tone: 'danger', text: file.conflictType || 'content' }
}

export function ConflictRepoCard({
  repo,
  copiedCmd,
  onCopyCommand,
  preStagingGate,
}: {
  repo: RepoConflictCheckResult
  copiedCmd: string | null
  onCopyCommand: (command: string, id: string) => void
  preStagingGate?: PreStagingGateResult | null
}) {
  const badge = conflictStatusBadgeMeta(repo)
  const allFlaggedFiles: ConflictFileDetail[] = [
    ...repo.conflictFiles,
    ...repo.upstreamConflictFiles,
    ...repo.dirtyOverlapFiles,
  ]

  return (
    <section className="rounded-[14px] bg-[#F5F5F5] p-4 space-y-3">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <GitBranch size={15} strokeWidth={1.5} className="shrink-0 text-[#52525B]" />
            <h3 className="text-[13.5px] font-semibold text-[#111111]">{repo.repoName}</h3>
            {repo.currentBranch ? (
              <span className="rounded-md border border-[#E4E4E7] bg-white px-1.5 py-0.5 font-mono text-[11px] text-[#3F3F46]">
                {repo.currentBranch}
              </span>
            ) : null}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] tabular-nums text-[#52525B]">
            <span>
              vs <code className="text-[#111111]">{repo.targetBranch}</code>: ↑ {repo.aheadTarget} ahead · ↓ {repo.behindTarget} behind
            </span>
            {repo.hasUpstream ? (
              <span>
                remote <code className="text-[#111111]">{repo.upstreamBranch}</code>: ↑ {repo.aheadUpstream} · ↓ {repo.behindUpstream}
              </span>
            ) : (
              <span className="text-[#71717A]">chưa có upstream tracking</span>
            )}
            {repo.isDirty ? (
              <span className="font-medium text-[#92400E]">{repo.dirtyFileCount} file chưa commit</span>
            ) : null}
          </div>
        </div>
        <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
      </div>

      {/* Warnings / Errors */}
      {repo.fetchWarning ? (
        <div className="flex items-start gap-2 rounded-[10px] border border-[var(--badge-warning-border)] bg-[var(--badge-warning-bg)] px-3 py-2 text-[11.5px] text-[var(--badge-warning-text)]">
          <AlertTriangle size={14} strokeWidth={1.5} className="mt-0.5 shrink-0" />
          <span>{repo.fetchWarning}</span>
        </div>
      ) : null}
      {repo.branchScope?.leakWarning ? (
        <div className="flex items-start gap-2 rounded-[10px] border border-[var(--badge-warning-border)] bg-[var(--badge-warning-bg)] px-3 py-2 text-[11.5px] text-[var(--badge-warning-text)]">
          <AlertTriangle size={14} strokeWidth={1.5} className="mt-0.5 shrink-0" />
          <span>{repo.branchScope.leakWarning}</span>
        </div>
      ) : null}
      {repo.branchScope && repo.branchScope.filesToTargetCount > 0 ? (
        <details className="rounded-[10px] border border-[#EBEBEB] bg-white px-3 py-2 text-[11.5px] text-[#52525B]">
          <summary className="cursor-pointer select-none font-medium text-[#111111] tabular-nums">
            Phạm vi sẽ vào {repo.targetBranch}: {repo.branchScope.commitsToTarget} commit · {repo.branchScope.filesToTargetCount} file
          </summary>
          <ul className="mt-1.5 max-h-36 space-y-0.5 overflow-y-auto border-t border-[#F4F4F5] pt-1.5 font-mono text-[11px] text-[#3F3F46]">
            {repo.branchScope.filesToTarget.map((filePath) => (
              <li key={filePath} className="truncate" title={filePath}>
                {filePath}
              </li>
            ))}
            {repo.branchScope.filesToTargetCount > repo.branchScope.filesToTarget.length ? (
              <li className="text-[#71717A]">
                ... +{repo.branchScope.filesToTargetCount - repo.branchScope.filesToTarget.length} file khác
              </li>
            ) : null}
          </ul>
        </details>
      ) : null}
      {repo.error ? (
        <div className="rounded-[10px] border border-[var(--badge-danger-border)] bg-[var(--badge-danger-bg)] px-3 py-2 text-[11.5px] text-[var(--badge-danger-text)]">
          {repo.error}
        </div>
      ) : null}

      {preStagingGate ? (
        <div
          className={`rounded-[10px] border px-3 py-2 text-[11.5px] ${
            preStagingGate.blocked
              ? 'border-[var(--badge-danger-border)] bg-[var(--badge-danger-bg)] text-[var(--badge-danger-text)]'
              : 'border-emerald-200 bg-emerald-50/70 text-emerald-900'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
            <span>
              Pre-Staging Gatekeeper:{' '}
              {preStagingGate.blocked ? 'Chặn tạo MR Staging' : 'Đạt điều kiện lên Staging'}
            </span>
            <span className="font-mono text-[10.5px]">
              action: {preStagingGate.recommendedAction}
            </span>
          </div>
          {preStagingGate.checks.some((c) => c.severity !== 'pass') ? (
            <ul className="mt-1 space-y-0.5 text-[11px]">
              {preStagingGate.checks
                .filter((c) => c.severity !== 'pass')
                .map((c) => (
                  <li key={c.id}>• {c.label}: {c.message}</li>
                ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {/* Flagged Files & Recent Authors */}
      {allFlaggedFiles.length > 0 ? (
        <div className="space-y-1.5">
          {allFlaggedFiles.map((file, index) => {
            const typeMeta = conflictTypeBadgeLabel(file)
            return (
              <div
                key={`${file.source}-${file.path}-${index}`}
                className="rounded-[10px] border border-[#EBEBEB] bg-white px-3 py-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <FileWarning
                      size={13}
                      strokeWidth={1.5}
                      className={file.source === 'dirty_overlap' ? 'shrink-0 text-[#D97706]' : 'shrink-0 text-[#EF4444]'}
                    />
                    <code className="truncate text-[12px] font-medium text-[#111111]" title={file.path}>
                      {file.path}
                    </code>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {file.source === 'upstream' ? (
                      <StatusBadge tier="neutral" tone="warning" surface="white">
                        upstream
                      </StatusBadge>
                    ) : null}
                    <StatusBadge tier="neutral" tone={typeMeta.tone} surface="white">
                      {typeMeta.text}
                    </StatusBadge>
                  </div>
                </div>
                {file.recentAuthors.length > 0 ? (
                  <ul className="mt-1.5 space-y-0.5 border-t border-[#F4F4F5] pt-1.5 text-[11.5px] text-[#71717A]">
                    {file.recentAuthors.map((commit, cIdx) => (
                      <li key={`${commit.hash}-${cIdx}`} className="truncate">
                        <code className="text-[11px] text-[#52525B]">{commit.hash}</code>
                        <span> · </span>
                        <span className="font-medium text-[#52525B]">{commit.author}</span>
                        <span> · {commit.relativeTime} — </span>
                        <span>{commit.subject}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            )
          })}
        </div>
      ) : null}

      {/* Suggested Safe Commands */}
      {repo.suggestedCommands.length > 0 ? (
        <div className="space-y-1.5 border-t border-[#E5E5E5] pt-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[#52525B]">
              <Terminal size={13} strokeWidth={1.5} />
              <span>Lệnh xử lý gợi ý (copy chạy tay)</span>
            </span>
          </div>
          {repo.suggestedCommands.map((cmd, idx) => {
            const cmdId = `${repo.repoId}-${idx}`
            return (
              <div
                key={cmdId}
                className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#EBEBEB] bg-white px-3 py-2"
              >
                <div className="min-w-0 flex-1">
                  <code className="block truncate text-[11.5px] font-medium text-[#111111]" title={cmd.command}>
                    {cmd.command}
                  </code>
                  <p className="mt-0.5 text-[11px] text-[#71717A]">{cmd.note}</p>
                </div>
                <button
                  type="button"
                  onClick={() => onCopyCommand(cmd.command, cmdId)}
                  className="btn btn-xs btn-soft shrink-0"
                >
                  {copiedCmd === cmdId ? <Check size={12} className="text-[#22C55E]" /> : <Copy size={12} strokeWidth={1.5} />}
                  <span>{copiedCmd === cmdId ? 'Đã copy' : 'Copy'}</span>
                </button>
              </div>
            )
          })}
        </div>
      ) : null}
    </section>
  )
}

type ModalProps = {
  open: boolean
  initialData?: ConflictCheckResponse | null
  repoIds?: string[]
  onClose: () => void
  onChecked?: (result: ConflictCheckResponse) => void
  onNotify: (message: string, tone: 'ok' | 'err') => void
}

export function ConflictCheckModal({
  open,
  initialData = null,
  repoIds,
  onClose,
  onChecked,
  onNotify,
}: ModalProps) {
  const [data, setData] = useState<ConflictCheckResponse | null>(initialData)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [fetchOrigin, setFetchOrigin] = useState(true)
  const [targetBranch, setTargetBranch] = useState<'origin/staging' | 'origin/develop'>('origin/staging')
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null)
  const [preStagingGates, setPreStagingGates] = useState<Record<string, PreStagingGateResult>>({})

  const loadPreStagingGates = useCallback(async (repos: RepoConflictCheckResult[]) => {
    try {
      const policyRes = await getWorkflowPolicy()
      if (!policyRes.policy.enabled) {
        setPreStagingGates({})
        return
      }
      const entries = await Promise.allSettled(
        repos.map(async (repo) => {
          const gate = await evaluatePreStagingGate({
            repoId: repo.repoId,
            branchName: repo.currentBranch ?? undefined,
          })
          return [repo.repoId, gate] as const
        }),
      )
      const next: Record<string, PreStagingGateResult> = {}
      for (const item of entries) {
        if (item.status === 'fulfilled') {
          next[item.value[0]] = item.value[1]
        }
      }
      setPreStagingGates(next)
    } catch {
      setPreStagingGates({})
    }
  }, [])

  const runCheck = useCallback(
    async (shouldFetch: boolean, target: 'origin/staging' | 'origin/develop' = targetBranch) => {
      setLoading(true)
      setError(null)
      try {
        const res = await checkGitConflicts({ repoIds, fetch: shouldFetch, targetBranch: target })
        setData(res)
        onChecked?.(res)
        if (target === 'origin/staging') {
          void loadPreStagingGates(res.repos)
        } else {
          setPreStagingGates({})
        }
      } catch (err) {
        setError(errorText(err))
      } finally {
        setLoading(false)
      }
    },
    [loadPreStagingGates, onChecked, repoIds, targetBranch],
  )

  useEffect(() => {
    if (!open) return
    if (initialData && initialData.repos.length > 0) {
      setData(initialData)
    }
    void runCheck(fetchOrigin, targetBranch)
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, open])

  if (!open) return null

  function handleCopy(command: string, id: string) {
    void navigator.clipboard
      .writeText(command)
      .then(() => {
        setCopiedCmd(id)
        onNotify('Đã copy lệnh Git vào clipboard', 'ok')
        window.setTimeout(() => {
          setCopiedCmd((cur) => (cur === id ? null : cur))
        }, 1800)
      })
      .catch((err) => onNotify(errorText(err), 'err'))
  }

  const hasAnyConflict = (data?.summary.conflict ?? 0) > 0
  const hasAnyRisk = (data?.summary.dirtyRisk ?? 0) > 0 || (data?.summary.pushDiverged ?? 0) > 0

  return createPortal(
    <div className="modal-backdrop z-50" onClick={onClose}>
      <div
        role="dialog"
        aria-label="Kiểm tra Conflict trước khi Push"
        onClick={(event) => event.stopPropagation()}
        className="flex max-h-[88vh] w-full max-w-[700px] flex-col overflow-hidden rounded-[14px] border border-[#EBEBEB] bg-white text-[#111111]"
      >
        {/* Header */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EBEBEB] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#F5F5F5] text-[#111111]">
              <GitCompareArrows size={16} strokeWidth={1.5} />
            </span>
            <div>
              <h2 className="text-[15px] font-semibold leading-tight text-[#111111]">
                Kiểm tra Conflict trước khi Push
              </h2>
              {/* Nhánh đang chọn quyết định lần quét tới; khi đang quét lại, data cũ vẫn mang nhánh trước đó. */}
              <p className="mt-1 text-[12px] font-medium text-[#111111]">
                So sánh với <code className="text-[#111111]">{loading ? targetBranch : data?.targetBranch || targetBranch}</code>
              </p>
              <p className="mt-0.5 text-[12px] text-[#71717A]">
                Nhánh gốc chung cho mọi repo, không phải nhánh gốc riêng của từng repo. Giả lập merge-tree chỉ đọc &amp; remote upstream — không chạm working tree.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <SlidingTabs
              variant="pill"
              value={targetBranch}
              onChange={(branch) => {
                setTargetBranch(branch)
                void runCheck(fetchOrigin, branch)
              }}
              ariaLabel="Nhánh đích MR"
              options={(['origin/staging', 'origin/develop'] as const).map((branch) => ({
                id: branch,
                label: branch.replace(/^origin\//, ''),
                disabled: loading,
              }))}
            />
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[12px] text-[#52525B]">
              <input
                type="checkbox"
                checked={fetchOrigin}
                onChange={(event) => setFetchOrigin(event.target.checked)}
                className="h-3.5 w-3.5 accent-[#18181B]"
              />
              <span>Fetch origin</span>
            </label>
            <button
              type="button"
              disabled={loading}
              onClick={() => void runCheck(fetchOrigin, targetBranch)}
              className="btn btn-xs btn-primary"
            >
              {loading ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} strokeWidth={1.5} />}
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
        <div className="scroll-stable min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4">
          {error ? (
            <div className="rounded-[12px] border border-[var(--badge-danger-border)] bg-[var(--badge-danger-bg)] px-3.5 py-2.5 text-[12.5px] text-[var(--badge-danger-text)]">
              {error}
            </div>
          ) : null}

          {loading && !data ? (
            <div className="flex items-center gap-2 py-10 text-[13px] text-[#71717A]">
              <Loader2 size={15} className="animate-spin" />
              <span>Đang fetch và giả lập merge-tree trên các repo...</span>
            </div>
          ) : data ? (
            <>
              {/* Summary Strip */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-[#EBEBEB] bg-[#FAFAFA] px-3.5 py-2 text-[12px]">
                <div className="flex flex-wrap items-center gap-2">
                  <ShieldCheck
                    size={15}
                    strokeWidth={1.5}
                    className={hasAnyConflict ? 'text-[#EF4444]' : hasAnyRisk ? 'text-[#D97706]' : 'text-[#22C55E]'}
                  />
                  <span className="font-medium text-[#111111]">
                    {hasAnyConflict
                      ? `${data.summary.conflict} repo có conflict cần xử lý`
                      : hasAnyRisk
                        ? 'Chưa có conflict cứng, nhưng có rủi ro cần lưu ý trước khi push'
                        : 'Toàn bộ repo sạch hoặc tự merge an toàn'}
                  </span>
                </div>
                {data.checkedAt ? (
                  <span className="text-[11px] tabular-nums text-[#71717A]">
                    Quét lúc {formatCheckedAt(data.checkedAt)}
                  </span>
                ) : null}
              </div>

              {data.repos.map((repo) => (
                <ConflictRepoCard
                  key={repo.repoId}
                  repo={repo}
                  copiedCmd={copiedCmd}
                  onCopyCommand={handleCopy}
                  preStagingGate={preStagingGates[repo.repoId] ?? null}
                />
              ))}
            </>
          ) : null}
        </div>

        {/* Footer */}
        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-[#EBEBEB] bg-[#FAFAFA] px-5 py-2.5 text-[11.5px] text-[#71717A]">
          <span>Chế độ 100% chỉ đọc (read-only) — không tự chạy merge, rebase hay thay đổi file trên máy bạn.</span>
          <button type="button" onClick={onClose} className="btn btn-xs">
            Đóng
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  )
}
