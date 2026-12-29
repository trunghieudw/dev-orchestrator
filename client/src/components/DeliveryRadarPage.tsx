import { Fragment, useMemo, useState } from 'react'
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  GitBranch,
  Radar,
  RefreshCw,
  Search,
  ShieldAlert,
} from 'lucide-react'
import { usePipelineRadar } from '../hooks/usePipelineRadar'
import type { PipelineBucket, PipelineTaskRow } from '../types'
import {
  PIPELINE_FILTER_CHIPS,
  PIPELINE_FLAG_META,
  filterPipelineRows,
  formatDraftAgeLabel,
  type PipelineFilterKey,
} from '../utils/pipeline-radar'
import { SlidingTabs } from './SlidingTabs'
import { StatusBadge } from './StatusBadge'

type Props = {
  enabled: boolean
  onOpenTaskAction: (issueKey: string, focusAction?: string) => void
  onOpenSettings?: () => void
}

export function DeliveryRadarPage({ enabled, onOpenTaskAction, onOpenSettings }: Props) {
  const { radar, loading, error, refreshingKey, reload, refreshOne } = usePipelineRadar(enabled)
  const [bucket, setBucket] = useState<PipelineBucket>('active')
  const [filter, setFilter] = useState<PipelineFilterKey>('all')
  const [search, setSearch] = useState('')
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set())

  const rows = radar?.rows ?? []
  const filteredRows = useMemo(
    () => filterPipelineRows(rows, bucket, filter, search),
    [rows, bucket, filter, search],
  )

  function toggleExpand(issueKey: string) {
    setExpandedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(issueKey)) next.delete(issueKey)
      else next.add(issueKey)
      return next
    })
  }

  function renderVerdictBadge(row: PipelineTaskRow) {
    const v = row.aiArtifacts.verdict
    const tone = v === 'PASS' ? 'success' : v === 'PARTIAL' ? 'warning' : v === 'BLOCKED' ? 'danger' : 'neutral'
    return (
      <div className="space-y-1">
        <StatusBadge tier="neutral" tone={tone} dot={v === 'PASS'}>
          {v}
        </StatusBadge>
        <div className="text-[11px] text-[#71717A] dark:text-zinc-400">
          {row.aiArtifacts.hasHandover ? 'handover · ' : ''}
          {row.aiArtifacts.visualProofCount} ảnh
          {row.aiArtifacts.uiNotTested ? ' · chưa thử UI' : ''}
        </div>
      </div>
    )
  }

  if (!enabled) {
    return (
      <div className="scroll-stable panel-enter h-full overflow-y-auto p-6">
        <div className="panel mx-auto max-w-xl p-6 text-center space-y-3">
          <Radar className="mx-auto text-[#71717A]" size={28} strokeWidth={1.5} />
          <h2 className="text-[16px] font-semibold text-[#111111] dark:text-zinc-100">
            Live Task Radar chưa được bật
          </h2>
          <p className="text-[13px] text-[#52525B] dark:text-zinc-400">
            Bật Enterprise Workflow Policy trong Cài đặt để theo dõi tập trung Git cục bộ, bằng chứng AI, cặp MR &amp; Checklist Mục 4 theo thời gian thực.
          </p>
          {onOpenSettings ? (
            <button type="button" onClick={onOpenSettings} className="btn btn-sm btn-primary">
              Mở Cài đặt Quy trình
            </button>
          ) : null}
        </div>
      </div>
    )
  }

  return (
    <div className="scroll-stable panel-enter h-full overflow-y-auto px-5 py-4 space-y-4">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Radar size={18} strokeWidth={1.7} className="text-[#111111] dark:text-zinc-100" />
            <h1 className="text-[18px] font-semibold tracking-tight text-[#111111] dark:text-zinc-100">
              Theo dõi Task (Live Task Radar)
            </h1>
            <StatusBadge tier="neutral" tone={radar?.automationLevel === 'smart_auto' ? 'info' : 'neutral'} dot={false}>
              {radar?.automationLevel === 'smart_auto' ? 'Smart Auto' : 'Copilot'}
            </StatusBadge>
          </div>
          <p className="mt-0.5 text-[12.5px] text-[#71717A] dark:text-zinc-400">
            Giám sát toàn bộ task đang chạy trong workspace — chỉ đọc cục bộ, không tự ghi Git / GitLab / Jira.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => void reload({ refresh: true })}
            className="btn btn-sm btn-soft inline-flex items-center gap-1.5"
          >
            <RefreshCw size={13.5} className={loading ? 'animate-spin' : ''} />
            <span>Làm mới</span>
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void reload({ refresh: true, fetch: true })}
            className="btn btn-sm btn-primary inline-flex items-center gap-1.5"
          >
            <GitBranch size={13.5} />
            <span>Fetch &amp; Quét lại</span>
          </button>
        </div>
      </div>

      {/* STG Freeze Banner if active */}
      {radar?.stgFreeze.active ? (
        <div className="flex flex-wrap items-center gap-2 rounded-[12px] border border-rose-200 bg-rose-50 px-3.5 py-2 text-[12.5px] text-rose-800 dark:border-rose-900/70 dark:bg-rose-950/40 dark:text-rose-200">
          <ShieldAlert size={15} />
          <span className="font-semibold">STG FREEZE ĐANG BẬT:</span>
          <span>{radar.stgFreeze.reason || 'Tạm khóa merge lên Staging cho tới khi xử lý xong Hotfix.'}</span>
        </div>
      ) : null}

      {/* Tabs + Search + Filter Chips */}
      <div className="panel p-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <SlidingTabs
            variant="pill"
            value={bucket}
            onChange={(val) => setBucket(val)}
            ariaLabel="Nhóm task theo dõi"
            options={[
              { id: 'active', label: `Đang theo dõi (${radar?.activeCount ?? 0})` },
              { id: 'done_cleanup', label: `Sẵn sàng dọn / Done (${radar?.doneCleanupCount ?? 0})` },
            ]}
          />

          <div className="relative w-full sm:w-64">
            <Search size={13.5} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[#71717A]" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Lọc mã task, tiêu đề, repo..."
              className="field !h-8 pl-8 text-[12px]"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setFilter('all')}
            className={`btn btn-xs ${filter === 'all' ? 'btn-primary' : 'btn-soft'}`}
          >
            Tất cả
          </button>
          <button
            type="button"
            onClick={() => setFilter('needs_action')}
            className={`btn btn-xs ${filter === 'needs_action' ? 'btn-primary' : 'btn-soft'}`}
          >
            Cần thao tác ({radar?.needsActionCount ?? 0})
          </button>
          {PIPELINE_FILTER_CHIPS.map((flag) => {
            const count = radar?.flagCounts[flag] ?? 0
            const meta = PIPELINE_FLAG_META[flag]
            const active = filter === flag
            return (
              <button
                key={flag}
                type="button"
                onClick={() => setFilter(active ? 'all' : flag)}
                className={`btn btn-xs ${active ? 'btn-primary' : 'btn-ghost'} border border-[#E4E4E7] dark:border-zinc-800`}
              >
                {meta.shortLabel} ({count})
              </button>
            )
          })}
        </div>
      </div>

      {error ? (
        <div className="flex items-center gap-2 rounded-[12px] border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12.5px] text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
          <AlertTriangle size={15} />
          <span>{error}</span>
        </div>
      ) : null}

      {/* 7-Column Table */}
      <div className="panel overflow-hidden">
        {filteredRows.length === 0 ? (
          <div className="p-8 text-center text-[13px] text-[#71717A] dark:text-zinc-400">
            {loading
              ? 'Đang quét trạng thái các task trong workspace...'
              : 'Chưa có task nào khớp bộ lọc hiện tại (task sẽ tự xuất hiện khi có manifest trong Release Manifests).'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[960px] border-collapse text-left text-[12px]">
              <thead>
                <tr className="border-b border-[#E4E4E7] bg-[#FAFAFA] text-[11px] font-semibold uppercase tracking-wide text-[#71717A] dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-400">
                  <th className="px-3 py-2.5">Task &amp; Jira</th>
                  <th className="px-3 py-2.5">Phụ thuộc</th>
                  <th className="px-3 py-2.5">Git Local (BE/FE)</th>
                  <th className="px-3 py-2.5">Bằng chứng AI</th>
                  <th className="px-3 py-2.5">Cặp MR &amp; Pipeline</th>
                  <th className="px-3 py-2.5">Checklist Mục 4</th>
                  <th className="px-3 py-2.5 text-right">Hành động tiếp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EBEBEB] dark:divide-zinc-800/80">
                {filteredRows.map((row) => {
                  const isMultiRepo = row.repos.length >= 2
                  const expanded = expandedKeys.has(row.issueKey)
                  const totalUnapplied = row.repos.reduce((sum, r) => sum + r.unappliedDevCommits, 0)
                  const totalDiff4c = row.repos.reduce((sum, r) => sum + r.stagingVsDevelopDiffCount, 0)
                  const totalMissing4ab = row.repos.reduce((sum, r) => sum + r.missingOnStagingCount, 0)
                  const anyConflict = row.repos.some((r) => r.hasConflict || r.mergeTreeConflict)
                  const draftAgeLabel = formatDraftAgeLabel(row.mrs.draftAgeDays)
                  const primaryTone =
                    row.nextAction.tone === 'danger'
                      ? 'bg-rose-700 text-white hover:bg-rose-800 border-rose-700'
                      : row.nextAction.tone === 'warning'
                        ? 'bg-amber-600 text-white hover:bg-amber-700 border-amber-600'
                        : row.nextAction.tone === 'success'
                          ? 'bg-emerald-700 text-white hover:bg-emerald-800 border-emerald-700'
                          : row.nextAction.tone === 'primary'
                            ? 'btn-primary'
                            : 'btn-soft'

                  return (
                    <Fragment key={row.issueKey}>
                      <tr className="hover:bg-[#FAFAFA] dark:hover:bg-zinc-900/40">
                        <td className="px-3 py-2.5 align-top">
                          <div className="flex items-start gap-1.5">
                            {isMultiRepo ? (
                              <button
                                type="button"
                                onClick={() => toggleExpand(row.issueKey)}
                                className="mt-0.5 rounded p-0.5 text-[#71717A] hover:bg-[#EAEAEA] dark:hover:bg-zinc-800"
                                title="Bung/thu chi tiết từng repo BE/FE"
                              >
                                {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                              </button>
                            ) : null}
                            <div className="min-w-0 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-mono text-[12px] font-semibold text-[#111111] dark:text-zinc-100">
                                  {row.issueKey}
                                </span>
                                <StatusBadge tier="neutral" tone={row.flags.includes('reopen_pending') ? 'danger' : 'neutral'} dot={false}>
                                  {row.jiraStatus}
                                </StatusBadge>
                              </div>
                              <div className="line-clamp-1 max-w-[230px] text-[11.5px] text-[#52525B] dark:text-zinc-400">
                                {row.summary}
                              </div>
                            </div>
                          </div>
                        </td>

                        <td className="px-3 py-2.5 align-top">
                          {row.dependsOnIssueKey ? (
                            <StatusBadge
                              tier="neutral"
                              tone={row.flags.includes('dependency_blocked') ? 'warning' : 'neutral'}
                              dot={false}
                            >
                              {row.dependsOnIssueKey}
                            </StatusBadge>
                          ) : (
                            <span className="text-[#A1A1AA]">—</span>
                          )}
                        </td>

                        <td className="px-3 py-2.5 align-top">
                          <div className="space-y-1">
                            <div className="font-mono text-[11px] text-[#3F3F46] dark:text-zinc-300">
                              {row.repos.length > 0 ? `${row.repos.length} repo` : 'Chưa gắn repo'}
                              {totalUnapplied > 0 ? ` · -dev thiếu ${totalUnapplied}` : ''}
                            </div>
                            {anyConflict ? (
                              <StatusBadge tier="neutral" tone="danger">
                                Conflict
                              </StatusBadge>
                            ) : totalUnapplied > 0 ? (
                              <StatusBadge tier="neutral" tone="warning">
                                Lệch -dev
                              </StatusBadge>
                            ) : row.repos.length > 0 ? (
                              <StatusBadge tier="neutral" tone="success">
                                Sạch
                              </StatusBadge>
                            ) : null}
                          </div>
                        </td>

                        <td className="px-3 py-2.5 align-top">{renderVerdictBadge(row)}</td>

                        <td className="px-3 py-2.5 align-top">
                          <div className="space-y-1 text-[11px]">
                            <div className="flex items-center gap-1.5">
                              {row.mrs.devMr ? (
                                <a
                                  href={row.mrs.devMr.webUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-0.5 font-mono text-[#111111] underline dark:text-zinc-200"
                                >
                                  dev !{row.mrs.devMr.iid}
                                  <ExternalLink size={10} />
                                </a>
                              ) : (
                                <span className="text-[#A1A1AA]">dev: —</span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5">
                              {row.mrs.stagingMr ? (
                                <a
                                  href={row.mrs.stagingMr.webUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="inline-flex items-center gap-0.5 font-mono text-[#111111] underline dark:text-zinc-200"
                                >
                                  stg !{row.mrs.stagingMr.iid}
                                  {row.mrs.stagingMr.isDraft ? ' (Draft)' : ''}
                                  <ExternalLink size={10} />
                                </a>
                              ) : (
                                <span className="text-[#A1A1AA]">stg: —</span>
                              )}
                              {row.mrs.stagingMr?.isDraft && draftAgeLabel ? (
                                <span className={row.flags.includes('draft_stale') ? 'font-semibold text-amber-700 dark:text-amber-300' : 'text-[#71717A]'}>
                                  {draftAgeLabel}
                                </span>
                              ) : null}
                            </div>
                          </div>
                        </td>

                        <td className="px-3 py-2.5 align-top">
                          {totalMissing4ab > 0 || totalDiff4c > 0 || anyConflict ? (
                            <div className="space-y-0.5 text-[11px]">
                              {totalMissing4ab > 0 ? (
                                <div className="text-rose-700 dark:text-rose-300">Thiếu {totalMissing4ab} commit (4a/4b)</div>
                              ) : null}
                              {totalDiff4c > 0 ? (
                                <div className="text-amber-700 dark:text-amber-300">Lệch {totalDiff4c} file (4c)</div>
                              ) : null}
                              {anyConflict ? (
                                <div className="text-rose-700 dark:text-rose-300">Merge-tree conflict</div>
                              ) : null}
                            </div>
                          ) : (
                            <StatusBadge tier="neutral" tone="success">
                              Đạt
                            </StatusBadge>
                          )}
                        </td>

                        <td className="px-3 py-2.5 text-right align-top">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={refreshingKey === row.issueKey}
                              onClick={() => void refreshOne(row.issueKey)}
                              title={`Quét lại ${row.issueKey}`}
                              className="btn btn-xs btn-ghost"
                            >
                              <RefreshCw size={12} className={refreshingKey === row.issueKey ? 'animate-spin' : ''} />
                            </button>
                            <button
                              type="button"
                              onClick={() => onOpenTaskAction(row.issueKey, row.nextAction.focusAction)}
                              className={`btn btn-xs ${primaryTone}`}
                            >
                              {row.nextAction.label}
                            </button>
                          </div>
                        </td>
                      </tr>

                      {expanded && isMultiRepo
                        ? row.repos.map((repo) => (
                            <tr key={`${row.issueKey}-${repo.repoId}`} className="bg-[#FAFAFA]/70 text-[11px] dark:bg-zinc-900/30">
                              <td className="px-9 py-2 text-[#52525B] dark:text-zinc-400" colSpan={2}>
                                <span className="font-semibold text-[#111111] dark:text-zinc-200">{repo.repoName}</span> ({repo.role})
                              </td>
                              <td className="px-3 py-2 font-mono text-[#52525B] dark:text-zinc-400">
                                {repo.rootBranch ?? '—'}
                                {repo.unappliedDevCommits > 0 ? ` · thiếu ${repo.unappliedDevCommits} trên -dev` : ''}
                              </td>
                              <td className="px-3 py-2" colSpan={3}>
                                {repo.blockingReasons.length > 0 ? (
                                  <span className="text-rose-700 dark:text-rose-300">{repo.blockingReasons.join(' · ')}</span>
                                ) : (
                                  <span className="text-emerald-700 dark:text-emerald-300">Sẵn sàng</span>
                                )}
                              </td>
                              <td className="px-3 py-2 text-right">
                                {repo.mergeTreeConflict || repo.hasConflict ? (
                                  <StatusBadge tier="neutral" tone="danger">
                                    Conflict
                                  </StatusBadge>
                                ) : null}
                              </td>
                            </tr>
                          ))
                        : null}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}
