import type { ExistingSubtaskSummary, MergeSubtaskPreviewSource } from '../types'

function extractLeadingBracket(summary: string): string {
  const m = summary.trim().match(/^(\[(?:DEV\]\[)?(?:BE|FE|DB|QA|BUG|FS|APP)\])/i)
  return m ? m[1]!.toUpperCase() : ''
}

function stripLeadingBrackets(summary: string): string {
  return summary.replace(/^(?:\[[^\]]+\]\s*)+/g, '').trim()
}

export function isSubtaskAlreadyClosed(sub: Pick<ExistingSubtaskSummary, 'status' | 'statusCategory'>): boolean {
  if (sub.statusCategory === 'done') return true
  return /\b(?:done|closed?|cancel(?:led)?|won'?t\s*do|rejected)\b|hoàn thành|đã đóng|đã hủy|hủy/i.test(sub.status)
}

/**
 * Recompute suggested summary & description when user switches between keeping a
 * specific existing Sub-task (`targetKey`) vs creating a brand-new Target Sub-task.
 */
export function buildMergePreviewDraftText(
  sources: readonly MergeSubtaskPreviewSource[],
  targetKey: string | null,
): { summary: string; description: string } {
  if (sources.length === 0) return { summary: '', description: '' }
  const ordered = targetKey
    ? [...sources.filter((s) => s.key === targetKey), ...sources.filter((s) => s.key !== targetKey)]
    : [...sources]

  const primary = ordered[0]!
  const others = ordered.slice(1)
  const prefix = extractLeadingBracket(primary.summary)
  const cleanPrimary = stripLeadingBrackets(primary.summary) || primary.summary.trim()

  let summary: string
  if (others.length === 0) {
    summary = prefix ? `${prefix} ${cleanPrimary}` : cleanPrimary
  } else if (others.length === 1) {
    const cleanOther = stripLeadingBrackets(others[0]!.summary) || others[0]!.summary.trim()
    const combined = `${cleanPrimary} & ${cleanOther}`
    const body = combined.length <= 120 ? combined : `${cleanPrimary} (+1 task đã gộp)`
    summary = prefix ? `${prefix} ${body}` : body
  } else {
    const body = `${cleanPrimary} (+${others.length} task đã gộp)`
    summary = prefix ? `${prefix} ${body}` : body
  }

  const description = ordered
    .map((s) => {
      const est = s.originalEstimate ? ` (${s.originalEstimate})` : ''
      const header = `### [${s.key}] ${s.summary.trim()}${est}`
      const body = s.descriptionMarkdown.trim()
      return body ? `${header}\n${body}` : header
    })
    .join('\n\n')
    .trim()

  return {
    summary: summary.slice(0, 255),
    description,
  }
}

/** Determine which selected Sub-task keys will be closed as sources based on targetMode and targetKey. */
export function computeSourceKeysForMerge(
  sources: readonly Pick<MergeSubtaskPreviewSource, 'key'>[],
  targetMode: 'existing' | 'new',
  targetKey: string | null,
): string[] {
  if (targetMode === 'new') {
    return sources.map((s) => s.key)
  }
  const effectiveTarget = targetKey || sources[0]?.key || null
  return sources.filter((s) => s.key !== effectiveTarget).map((s) => s.key)
}
