import {
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Copy,
  ExternalLink,
  FileCode2,
  FileText,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  Link2,
  Loader2,
  Play,
  RotateCcw,
  ShieldAlert,
  Trash2,
} from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import {
  cleanupTaskLocalBranch,
  errorText,
  getTaskAuditDetail,
  verifyTaskStaging,
} from '../api/client'
import { jiraStatusTone } from '../semantic'
import type { CheckResult, CheckState, TaskAuditDetail } from '../types'
import { toSafeHttpUrl } from '../utils/safe-url'
import { ConfirmModal } from './ConfirmModal'
import { StatusBadge } from './StatusBadge'

type Props = {
  taskKey: string
  onNotify: (message: string, tone: 'ok' | 'err') => void
  onCopy: (text: string, successMessage?: string) => void
  onAuditUpdated?: (detail: TaskAuditDetail) => void
  onOpenApiStaging: () => void
  onReopenWork: (suggestBugfix: boolean) => void
}

function checkTone(state: CheckState): 'success' | 'warning' | 'danger' | 'neutral' {
  if (state === 'pass') return 'success'
  if (state === 'warn') return 'warning'
  if (state === 'fail') return 'danger'
  return 'neutral'
}

function checkShortBadge(state: CheckState): string {
  if (state === 'pass') return 'Đạt'
  if (state === 'warn') return 'Cần xem'
  if (state === 'fail') return 'Thiếu / Lỗi'
  return 'N/A'
}

function formatCheckedTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

export function TaskAuditPanel({
  taskKey,
  onNotify,
  onCopy,
  onAuditUpdated,
  onOpenApiStaging,
  onReopenWork,
}: Props) {
  const [detail, setDetail] = useState<TaskAuditDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [verifying, setVerifying] = useState(false)
  const [pendingDeleteBranch, setPendingDeleteBranch] = useState<{
    repoId: string
    repoName: string
    branchName: string
  } | null>(null)
  const [deletingBranch, setDeletingBranch] = useState(false)

  const loadDetail = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    try {
      const data = await getTaskAuditDetail(taskKey)
      setDetail(data)
      onAuditUpdated?.(data)
    } catch (error) {
      setLoadError(errorText(error))
    } finally {
      setLoading(false)
    }
  }, [taskKey, onAuditUpdated])

  useEffect(() => {
    void loadDetail()
  }, [loadDetail])

  async function handleVerifyStaging() {
    setVerifying(true)
    try {
      const updated = await verifyTaskStaging(taskKey)
      setDetail(updated)
      onAuditUpdated?.(updated)
      const warnings = updated.repos.map((r) => r.fetchWarning).filter(Boolean)
      if (warnings.length > 0) {
        onNotify(`Đã kiểm tra Staging (có cảnh báo fetch: ${warnings[0]})`, 'err')
      } else {
        onNotify(`Staging: ${updated.checks.staging.label} — ${updated.checks.staging.detail}`, 'ok')
      }
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setVerifying(false)
    }
  }

  async function handleConfirmDeleteBranch() {
    if (!pendingDeleteBranch) return
    setDeletingBranch(true)
    try {
      const res = await cleanupTaskLocalBranch(taskKey, {
        repoId: pendingDeleteBranch.repoId,
        branchName: pendingDeleteBranch.branchName,
      })
      setDetail(res.audit)
      onAuditUpdated?.(res.audit)
      setPendingDeleteBranch(null)
      onNotify(res.message, 'ok')
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setDeletingBranch(false)
    }
  }

  if (loading && !detail) {
    return (
      <div className="pane">
        <div className="flex flex-1 items-center justify-center gap-2 p-8 text-xs text-[var(--muted)]">
          <Loader2 className="h-4 w-4 animate-spin" />
          Đang tổng hợp 4 điểm chốt soát nhanh cho {taskKey}...
        </div>
      </div>
    )
  }

  if (loadError && !detail) {
    return (
      <div className="pane p-4">
        <div className="callout callout-bad items-center justify-between">
          <span>{loadError}</span>
          <button type="button" onClick={() => void loadDetail()} className="btn btn-xs shrink-0">
            Thử lại
          </button>
        </div>
      </div>
    )
  }

  if (!detail) return null

  const cards: Array<{
    step: string
    title: string
    icon: JSX.Element
    check: CheckResult
  }> = [
    {
      step: '1',
      title: 'Lên Staging',
      icon: <GitMerge size={15} strokeWidth={1.5} className="text-[#52525B]" />,
      check: detail.checks.staging,
    },
    {
      step: '2',
      title: 'Logwork',
      icon: <Clock size={15} strokeWidth={1.5} className="text-[#52525B]" />,
      check: detail.checks.logwork,
    },
    {
      step: '3',
      title: 'Bàn giao QA',
      icon: <ClipboardCheck size={15} strokeWidth={1.5} className="text-[#52525B]" />,
      check: detail.checks.qa,
    },
    {
      step: '4',
      title: 'API Test',
      icon: <CheckCircle2 size={15} strokeWidth={1.5} className="text-[#52525B]" />,
      check: detail.checks.apiTest,
    },
  ]

  const activeRepos = detail.repos.filter(
    (repo) =>
      repo.stagingCommits.length > 0 ||
      repo.unmergedLocalCommits.length > 0 ||
      repo.localBranches.length > 0 ||
      repo.files.length > 0,
  )

  return (
    <div className="pane">
      <div className="pane-body space-y-4 p-4">
        {/* Header & 3 Re-verify Actions */}
        <section className="panel space-y-3 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                {toSafeHttpUrl(detail.url) ? (
                  <a
                    href={toSafeHttpUrl(detail.url)}
                    target="_blank"
                    rel="noreferrer"
                    className="key link inline-flex items-center gap-1"
                  >
                    {detail.key}
                    <ExternalLink size={12} strokeWidth={1.5} />
                  </a>
                ) : (
                  <span className="key">{detail.key}</span>
                )}
                <StatusBadge
                  tone={jiraStatusTone(detail.statusName, detail.statusCategory)}
                  surface="white"
                >
                  {detail.statusName || '—'}
                </StatusBadge>
                {detail.issueType ? (
                  <StatusBadge tier="neutral" tone="neutral" dot={false}>
                    {detail.issueType}
                  </StatusBadge>
                ) : null}
                <span
                  className="meta"
                  title="Đối chiếu với nhánh gốc chung, không phải nhánh gốc riêng của từng repo"
                >
                  So sánh với <code className="text-[#111111]">{detail.targetBranch}</code>
                </span>
                <span className="meta tabular-nums">
                  Quét lúc {formatCheckedTime(detail.checkedAt)}
                  {detail.fetched ? ' (đã fetch origin)' : ' (local)'}
                </span>
              </div>
              <h1 className="text-[15px] font-semibold leading-snug text-[#111111]" title={detail.summary}>
                {detail.summary}
              </h1>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={verifying}
                onClick={() => void handleVerifyStaging()}
                className="btn"
                title={`Chạy git fetch origin --prune và so sánh lại với ${detail.targetBranch} (nhánh gốc chung)`}
              >
                {verifying ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <GitMerge size={14} strokeWidth={1.5} />
                )}
                <span>{verifying ? 'Đang quét...' : 'Kiểm tra vào Staging'}</span>
              </button>

              {detail.apiTestSummary.hasCases ? (
                <button
                  type="button"
                  onClick={onOpenApiStaging}
                  className="btn btn-soft"
                  title="Mở tab API Test & Postman và chuyển sẵn sang môi trường Staging"
                >
                  <Play size={14} strokeWidth={1.5} />
                  <span>Chạy lại API Test (Staging)</span>
                </button>
              ) : null}

              <button
                type="button"
                onClick={() => onReopenWork(detail.hasMergedBranchInStaging)}
                className="btn btn-primary"
                title={
                  detail.hasMergedBranchInStaging
                    ? 'Chuyển sang Task Pack & Git (gợi ý nhánh bugfix để sửa bổ sung an toàn)'
                    : 'Mở Task Pack & Git để làm tiếp'
                }
              >
                <RotateCcw size={14} strokeWidth={1.5} />
                <span>Mở lại làm tiếp</span>
              </button>
            </div>
          </div>
        </section>

        {/* Row of 4 Audit Check Cards */}
        <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {cards.map((card) => (
            <div key={card.step} className="space-y-2 rounded-[14px] bg-[#F5F5F5] p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#18181B]">
                  {card.icon}
                  <span>
                    {card.step}. {card.title}
                  </span>
                </span>
                <StatusBadge tier="neutral" tone={checkTone(card.check.state)} surface="white">
                  {checkShortBadge(card.check.state)}
                </StatusBadge>
              </div>
              <div className="text-[13px] font-semibold text-[#111111] tabular-nums">{card.check.label}</div>
              <p className="text-[11.5px] leading-relaxed text-[#52525B]">{card.check.detail}</p>
            </div>
          ))}
        </section>

        {/* Scene Review: 2 Flat Cards (Commits & Touched Files + Records & Links) */}
        <section className="grid gap-3 lg:grid-cols-2">
          {/* Card 1: Commits & Touched Files */}
          <div className="space-y-3 rounded-[14px] bg-[#F5F5F5] p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="section-title flex items-center gap-2">
                <FileCode2 size={17} strokeWidth={1.5} className="text-[#52525B]" />
                Commits & File đã chạm
              </h2>
              <span className="meta tabular-nums">So sánh với {detail.targetBranch}</span>
            </div>

            {activeRepos.length === 0 ? (
              <p className="meta">Không phát hiện commit hoặc nhánh local nào mang mã {detail.key}.</p>
            ) : (
              <div className="space-y-3">
                {activeRepos.map((repo) => {
                  const allCommits = [
                    ...repo.stagingCommits.map((c) => ({ ...c, onStaging: true })),
                    ...repo.unmergedLocalCommits.map((c) => ({ ...c, onStaging: false })),
                  ]
                  return (
                    <div key={repo.repoId} className="space-y-2.5 rounded-xl bg-white p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-[#111111]">{repo.repoName}</span>
                          <StatusBadge tier="neutral" tone="info" dot={false}>
                            {repo.scope}
                          </StatusBadge>
                        </div>
                        <span className="meta tabular-nums">
                          {repo.stagingCommits.length} trên staging · {repo.files.length} file
                        </span>
                      </div>

                      {repo.fetchWarning ? (
                        <p className="flex items-center gap-1.5 text-[11px] text-[#B45309]">
                          <ShieldAlert size={12} strokeWidth={1.5} className="shrink-0" />
                          <span>{repo.fetchWarning}</span>
                        </p>
                      ) : null}

                      {repo.localBranches.length > 0 ? (
                        <div className="space-y-1.5">
                          {repo.localBranches.map((branch) => (
                            <div
                              key={branch.name}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#F5F5F5] px-2.5 py-1.5 text-xs"
                            >
                              <div className="flex min-w-0 items-center gap-1.5">
                                <GitBranch size={13} strokeWidth={1.5} className="shrink-0 text-[#52525B]" />
                                <span className="truncate font-mono text-[11.5px] text-[#18181B]" title={branch.name}>
                                  {branch.name}
                                </span>
                                {branch.isCurrent ? (
                                  <StatusBadge tier="neutral" tone="info" dot={false} surface="white">
                                    HEAD
                                  </StatusBadge>
                                ) : null}
                                <StatusBadge
                                  tier="neutral"
                                  tone={branch.isMergedToStaging ? 'success' : 'warning'}
                                  surface="white"
                                >
                                  {branch.isMergedToStaging
                                    ? 'Đã merge'
                                    : `Chưa merge (+${branch.aheadOfStaging})`}
                                </StatusBadge>
                              </div>
                              {branch.canDeleteBranch ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPendingDeleteBranch({
                                      repoId: repo.repoId,
                                      repoName: repo.repoName,
                                      branchName: branch.name,
                                    })
                                  }
                                  className="btn btn-xs shrink-0"
                                  title="Xóa nhánh local an toàn bằng git branch -d"
                                >
                                  <Trash2 size={12} strokeWidth={1.5} />
                                  <span>Dọn nhánh local</span>
                                </button>
                              ) : null}
                            </div>
                          ))}
                        </div>
                      ) : null}

                      {allCommits.length > 0 ? (
                        <div className="space-y-1">
                          <div className="text-[11px] font-medium uppercase tracking-wide text-[#71717A]">
                            Commits ({allCommits.length})
                          </div>
                          <ul className="space-y-1">
                            {allCommits.slice(0, 12).map((commit) => (
                              <li
                                key={`${commit.hash}-${commit.onStaging ? 's' : 'l'}`}
                                className="flex items-start gap-2 text-xs leading-snug"
                              >
                                <GitCommitHorizontal
                                  size={13}
                                  strokeWidth={1.5}
                                  className="mt-0.5 shrink-0 text-[#71717A]"
                                />
                                <span className="shrink-0 font-mono text-[11px] text-[#52525B] tabular-nums">
                                  {commit.hash}
                                </span>
                                <span className="shrink-0 text-[11px] text-[#71717A] tabular-nums">
                                  {commit.date}
                                </span>
                                <span className="min-w-0 flex-1 text-[#18181B]">{commit.subject}</span>
                                {!commit.onStaging ? (
                                  <StatusBadge tier="neutral" tone="warning" dot={false}>
                                    Local
                                  </StatusBadge>
                                ) : null}
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}

                      {repo.files.length > 0 ? (
                        <div className="space-y-1">
                          <div className="text-[11px] font-medium uppercase tracking-wide text-[#71717A]">
                            File đã chạm ({repo.files.length})
                          </div>
                          <ul className="max-h-52 space-y-1 overflow-auto pr-1">
                            {repo.files.map((file) => (
                              <li
                                key={file.path}
                                className="flex items-center justify-between gap-2 rounded-md bg-[#FAFAFA] px-2 py-1 text-[11.5px]"
                              >
                                <span className="min-w-0 truncate font-mono text-[#18181B]" title={file.path}>
                                  {file.path}
                                </span>
                                <span className="shrink-0 font-mono text-[11px] tabular-nums">
                                  {file.binary ? (
                                    <span className="text-[#71717A]">binary</span>
                                  ) : (
                                    <>
                                      <span className="text-[#16A34A]">+{file.added}</span>{' '}
                                      <span className="text-[#DC2626]">-{file.deleted}</span>
                                    </>
                                  )}
                                </span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          {/* Card 2: Records & Links */}
          <div className="space-y-3 rounded-[14px] bg-[#F5F5F5] p-4">
            <h2 className="section-title flex items-center gap-2">
              <Link2 size={17} strokeWidth={1.5} className="text-[#52525B]" />
              Hồ sơ & Liên kết
            </h2>

            <div className="space-y-2 rounded-xl bg-white p-3">
              <div className="text-[11px] font-medium uppercase tracking-wide text-[#71717A]">Liên kết ngoài</div>
              <div className="flex flex-wrap gap-2">
                {toSafeHttpUrl(detail.links.jiraUrl) ? (
                  <a href={toSafeHttpUrl(detail.links.jiraUrl)} target="_blank" rel="noreferrer" className="btn btn-xs">
                    <ExternalLink size={12} strokeWidth={1.5} />
                    <span>Jira ({detail.key})</span>
                  </a>
                ) : null}
                {toSafeHttpUrl(detail.links.postmanUrl) ? (
                  <a href={toSafeHttpUrl(detail.links.postmanUrl)} target="_blank" rel="noreferrer" className="btn btn-xs">
                    <ExternalLink size={12} strokeWidth={1.5} />
                    <span>Postman Collection</span>
                  </a>
                ) : null}
                {detail.links.confluenceUrls.map((doc, idx) => {
                  const safeDocUrl = toSafeHttpUrl(doc.url)
                  if (!safeDocUrl) return null
                  return (
                    <a
                      key={doc.url}
                      href={safeDocUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="btn btn-xs max-w-[240px]"
                      title={doc.title || safeDocUrl}
                    >
                      <ExternalLink size={12} strokeWidth={1.5} className="shrink-0" />
                      <span className="truncate">{doc.title || `Confluence #${idx + 1}`}</span>
                    </a>
                  )
                })}
                {detail.links.figmaUrls.map((url, idx) => {
                  const safeFigmaUrl = toSafeHttpUrl(url)
                  if (!safeFigmaUrl) return null
                  return (
                    <a key={url} href={safeFigmaUrl} target="_blank" rel="noreferrer" className="btn btn-xs">
                      <ExternalLink size={12} strokeWidth={1.5} />
                      <span>Figma #{idx + 1}</span>
                    </a>
                  )
                })}
              </div>
            </div>

            <div className="space-y-2 rounded-xl bg-white p-3">
              <div className="text-[11px] font-medium uppercase tracking-wide text-[#71717A]">
                Task Pack & File cục bộ ({detail.taskPack.folderKey})
              </div>
              <div className="space-y-1.5">
                {[
                  {
                    label: 'spec.md',
                    icon: <FileText size={13} strokeWidth={1.5} className="shrink-0 text-[#52525B]" />,
                    path: detail.taskPack.specPath,
                  },
                  {
                    label: 'kickoff-prompt.md',
                    icon: <FileText size={13} strokeWidth={1.5} className="shrink-0 text-[#52525B]" />,
                    path: detail.taskPack.kickoffPath,
                  },
                  {
                    label: '.postman_collection.json',
                    icon: <FolderOpen size={13} strokeWidth={1.5} className="shrink-0 text-[#52525B]" />,
                    path: detail.taskPack.collectionPath,
                  },
                ].map((entry) => (
                  <div
                    key={entry.label}
                    className="flex items-center justify-between gap-2 rounded-lg bg-[#F5F5F5] px-2.5 py-2 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {entry.icon}
                      {entry.path ? (
                        <span className="truncate font-mono text-[11.5px] text-[#18181B]" title={entry.path}>
                          {entry.path}
                        </span>
                      ) : (
                        <span className="text-[#71717A]">Chưa có {entry.label}</span>
                      )}
                    </div>
                    {entry.path ? (
                      <button
                        type="button"
                        onClick={() => onCopy(entry.path!, 'Đã copy đường dẫn file')}
                        className="btn btn-xs shrink-0"
                        title="Copy đường dẫn file"
                      >
                        <Copy size={12} strokeWidth={1.5} />
                        <span>Copy</span>
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>

            {detail.apiTestSummary.hasCases ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white p-3 text-xs">
                <div className="space-y-0.5">
                  <div className="font-semibold text-[#111111]">Tóm tắt API Test</div>
                  <div className="meta tabular-nums">
                    {detail.apiTestSummary.totalCases} endpoint · {detail.apiTestSummary.passedCases} pass ·{' '}
                    {detail.apiTestSummary.failedCases} lỗi · {detail.apiTestSummary.unrunCases} chưa chạy
                  </div>
                </div>
                <button type="button" onClick={onOpenApiStaging} className="btn btn-xs btn-soft">
                  <Play size={12} strokeWidth={1.5} />
                  <span>Mở API Test (Staging)</span>
                </button>
              </div>
            ) : null}
          </div>
        </section>
      </div>

      <ConfirmModal
        open={Boolean(pendingDeleteBranch)}
        title="Dọn nhánh local"
        message={
          pendingDeleteBranch
            ? `Xóa nhánh local "${pendingDeleteBranch.branchName}" trong repo ${pendingDeleteBranch.repoName} bằng lệnh an toàn "git branch -d"?`
            : ''
        }
        confirmLabel="Dọn nhánh"
        busy={deletingBranch}
        onCancel={() => setPendingDeleteBranch(null)}
        onConfirm={() => void handleConfirmDeleteBranch()}
      />
    </div>
  )
}
