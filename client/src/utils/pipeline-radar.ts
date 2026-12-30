import type { PipelineAlertFlag, PipelineBucket, PipelineTaskRow } from '../types'

export type PipelineFilterKey = 'all' | 'needs_action' | PipelineAlertFlag

export const PIPELINE_FLAG_META: Record<
  PipelineAlertFlag,
  { label: string; shortLabel: string; tone: 'danger' | 'warning' | 'info' | 'neutral' }
> = {
  staging_conflict: { label: 'Conflict Staging', shortLabel: 'Conflict STG', tone: 'danger' },
  reopen_pending: { label: 'Re-Open', shortLabel: 'Re-Open', tone: 'danger' },
  missing_code_risk: { label: 'Nguy cơ thiếu code', shortLabel: 'Thiếu code (4c)', tone: 'danger' },
  dev_drift: { label: 'Lệch -dev', shortLabel: 'Lệch -dev', tone: 'warning' },
  ai_proof_missing: { label: 'Thiếu bằng chứng AI', shortLabel: 'Thiếu Proof', tone: 'warning' },
  draft_stale: { label: 'Draft cũ', shortLabel: 'Draft cũ', tone: 'warning' },
  dependency_blocked: { label: 'Chờ phụ thuộc', shortLabel: 'Phụ thuộc', tone: 'info' },
}

export const PIPELINE_FILTER_CHIPS: PipelineAlertFlag[] = [
  'staging_conflict',
  'dev_drift',
  'missing_code_risk',
  'ai_proof_missing',
  'draft_stale',
]

export function filterPipelineRows(
  rows: readonly PipelineTaskRow[],
  bucket: PipelineBucket,
  filter: PipelineFilterKey,
  searchQuery = '',
): PipelineTaskRow[] {
  const needle = searchQuery.trim().toLowerCase()
  return rows.filter((row) => {
    if (row.bucket !== bucket) return false
    if (filter === 'needs_action' && !row.needsAction) return false
    if (filter !== 'all' && filter !== 'needs_action' && !row.flags.includes(filter)) return false
    if (!needle) return true
    return (
      row.issueKey.toLowerCase().includes(needle) ||
      row.summary.toLowerCase().includes(needle) ||
      (row.dependsOnIssueKey?.toLowerCase().includes(needle) ?? false) ||
      row.repos.some((r) => r.repoName.toLowerCase().includes(needle) || (r.rootBranch?.toLowerCase().includes(needle) ?? false))
    )
  })
}

export function formatDraftAgeLabel(draftAgeDays: number | null): string | null {
  if (draftAgeDays === null || !Number.isFinite(draftAgeDays)) return null
  if (draftAgeDays <= 0) return 'Hôm nay'
  if (draftAgeDays === 1) return '1 ngày'
  return `${draftAgeDays} ngày`
}

export function highestSeverityTone(flags: readonly PipelineAlertFlag[]): 'danger' | 'warning' | 'info' | 'neutral' {
  if (flags.some((f) => PIPELINE_FLAG_META[f].tone === 'danger')) return 'danger'
  if (flags.some((f) => PIPELINE_FLAG_META[f].tone === 'warning')) return 'warning'
  if (flags.some((f) => PIPELINE_FLAG_META[f].tone === 'info')) return 'info'
  return 'neutral'
}
