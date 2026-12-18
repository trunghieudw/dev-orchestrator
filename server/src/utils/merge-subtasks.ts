import { redactText } from './secret-guard'
import { jiraEstimateToSeconds, minutesToJiraDuration, normalizeJiraEstimate } from './us-breakdown'

export type JiraTransitionSummary = {
  id: string
  name: string
  toName: string | null
  toCategory?: 'todo' | 'inprogress' | 'done' | 'unknown'
}

export type MergeSubtaskPreviewSource = {
  key: string
  summary: string
  status: string
  statusCategory: string | null
  issueType: string
  url: string
  descriptionMarkdown: string
  originalEstimate: string | null
  originalEstimateSeconds: number | null
  timeSpentSeconds: number
  worklogCount: number
  attachmentCount: number
  components: string[]
  priority: string | null
  labels: string[]
  canEdit: boolean
  canTransition: boolean
  transitions: JiraTransitionSummary[]
  suggestedCloseTransitionId: string | null
}

export type MergeExistingSubtasksPreviewResponse = {
  parentKey: string
  dailyTargetHours: number
  defaultTargetKey: string | null
  sources: MergeSubtaskPreviewSource[]
  suggestedSummary: string
  suggestedDescription: string
  totalOriginalEstimate: string | null
  totalOriginalEstimateSeconds: number
  exceedsOneDayLimit: boolean
  combinedComponents: string[]
  combinedLabels: string[]
  suggestedPriority: string | null
  warnings: string[]
}

export type MergeSourceActionResult = {
  key: string
  url: string
  transitioned: boolean
  targetStatusName: string | null
  commented: boolean
  linked: boolean
  warning: string | null
  error: string | null
}

export type MergeExistingSubtasksResult = {
  ok: boolean
  parentKey: string
  targetMode: 'existing' | 'new'
  targetKey: string | null
  targetUrl: string | null
  targetCreated: boolean
  updatedTarget: boolean
  estimateApplied: string | null
  estimateWarning: string | null
  sourceResults: MergeSourceActionResult[]
  warnings: string[]
}

const CANCEL_REJECT_RE = /cancel|h[uủ]y|won'?t\s*do|reject|drop|invalid|duplicate|tr[uù]ng|b[oỏ]/i
const CLOSE_RE = /\bclose[d]?\b|[đd][oó]ng/i
const DONE_RE = /\bdone\b|ho[aà]n\s*th[aà]nh|resolv/i

/**
 * Pick the most appropriate transition to close a merged/redundant source Sub-task on Jira DC.
 * Prioritizes Cancel / Won't Do / Reject / Duplicate over Closed / Done so merged work
 * is not mistaken for independently completed delivery.
 */
export function pickCloseMergeTransition(transitions: readonly JiraTransitionSummary[]): JiraTransitionSummary | null {
  if (transitions.length === 0) return null
  const labelOf = (t: JiraTransitionSummary) => `${t.name} ${t.toName ?? ''}`.trim()

  const cancelled = transitions.find((t) => CANCEL_REJECT_RE.test(labelOf(t)))
  if (cancelled) return cancelled

  const closed = transitions.find((t) => CLOSE_RE.test(labelOf(t)))
  if (closed) return closed

  const doneByCat = transitions.find((t) => t.toCategory === 'done')
  if (doneByCat) return doneByCat

  const doneByName = transitions.find((t) => DONE_RE.test(labelOf(t)))
  return doneByName ?? null
}

function stripLeadingBrackets(summary: string): string {
  return summary.replace(/^(?:\[[^\]]+\]\s*)+/g, '').trim()
}

function extractLeadingBracket(summary: string): string {
  const match = summary.trim().match(/^(\[(?:DEV\]\[)?(?:BE|FE|DB|QA|BUG|FS|APP)\])/i)
  return match ? match[1]!.toUpperCase() : ''
}

/**
 * Build a readable merged summary from selected Sub-tasks, preferring the Target's
 * prefix/summary when `targetKey` is specified.
 */
export function buildMergedSubtaskSummary(
  items: readonly Pick<MergeSubtaskPreviewSource, 'key' | 'summary'>[],
  targetKey?: string | null,
): string {
  if (items.length === 0) return ''
  const target = (targetKey ? items.find((item) => item.key === targetKey) : items[0]) ?? items[0]!
  const others = items.filter((item) => item.key !== target.key)

  const prefix = extractLeadingBracket(target.summary)
  const targetClean = stripLeadingBrackets(target.summary) || target.summary.trim()
  if (others.length === 0) {
    return (prefix ? `${prefix} ${targetClean}` : targetClean).slice(0, 255)
  }

  if (others.length === 1) {
    const otherClean = stripLeadingBrackets(others[0]!.summary) || others[0]!.summary.trim()
    const combined = `${targetClean} & ${otherClean}`
    if (combined.length <= 120) {
      return (prefix ? `${prefix} ${combined}` : combined).slice(0, 255)
    }
  }

  const label = `${targetClean} (+${others.length} task đã gộp)`
  return (prefix ? `${prefix} ${label}` : label).slice(0, 255)
}

/** Sum Original Estimate across selected Sub-tasks in seconds. */
export function sumSubtaskOriginalEstimateSeconds(
  items: readonly Pick<MergeSubtaskPreviewSource, 'originalEstimate' | 'originalEstimateSeconds'>[],
): number {
  let totalSeconds = 0
  for (const item of items) {
    if (typeof item.originalEstimateSeconds === 'number' && Number.isFinite(item.originalEstimateSeconds) && item.originalEstimateSeconds > 0) {
      totalSeconds += Math.round(item.originalEstimateSeconds)
    } else if (item.originalEstimate) {
      const secs = jiraEstimateToSeconds(item.originalEstimate)
      if (secs) totalSeconds += secs
    }
  }
  return totalSeconds
}

/** Sum Original Estimate across selected Sub-tasks (in seconds), formatted cleanly for Jira DC. */
export function sumSubtaskOriginalEstimates(
  items: readonly Pick<MergeSubtaskPreviewSource, 'originalEstimate' | 'originalEstimateSeconds'>[],
): string | null {
  const totalSeconds = sumSubtaskOriginalEstimateSeconds(items)
  if (totalSeconds <= 0) return null
  const minutes = Math.max(1, Math.round(totalSeconds / 60))
  return minutesToJiraDuration(minutes)
}

/**
 * Combine descriptions of target + source Sub-tasks into structured sections,
 * redacted via Secret Guard (`redactText`).
 */
export function buildMergedSubtaskDescription(
  items: readonly Pick<MergeSubtaskPreviewSource, 'key' | 'summary' | 'descriptionMarkdown' | 'originalEstimate'>[],
  targetKey?: string | null,
  runtimeSecrets: readonly string[] = [],
): string {
  if (items.length === 0) return ''
  const ordered = targetKey
    ? [
        ...items.filter((item) => item.key === targetKey),
        ...items.filter((item) => item.key !== targetKey),
      ]
    : [...items]

  const guardOpts = { runtimeSecrets, includeEmailsAndPaths: false }
  const blocks: string[] = []
  for (const item of ordered) {
    const estSuffix = item.originalEstimate ? ` (${item.originalEstimate})` : ''
    const header = `### [${item.key}] ${item.summary.trim()}${estSuffix}`
    const safeDesc = redactText((item.descriptionMarkdown ?? '').trim(), guardOpts).trim()
    blocks.push(safeDesc ? `${header}\n${safeDesc}` : header)
  }

  return redactText(blocks.join('\n\n'), guardOpts).trim()
}

export function buildSourceMergeComment(targetKey: string, parentKey: string, runtimeSecrets: readonly string[] = []): string {
  const raw = `Đã gộp nội dung và estimate sang ${targetKey} (thuộc ${parentKey}). Vui lòng theo dõi và logwork trên ${targetKey}.`
  return redactText(raw, { runtimeSecrets, includeEmailsAndPaths: false }).trim()
}

export function buildTargetMergeFields(options: {
  summary: string
  description: string
  originalEstimate?: string | null
  preserveRemainingEstimate?: string | null
  components?: readonly string[]
  priority?: string | null
  labels?: readonly string[]
  includeTimetracking?: boolean
  runtimeSecrets?: readonly string[]
}): {
  fields: Record<string, unknown>
  normalizedEstimate: string | null
  redactedSummary: string
} {
  const guardOpts = { runtimeSecrets: options.runtimeSecrets ?? [], includeEmailsAndPaths: false }
  const redactedSummary = redactText(options.summary.trim(), guardOpts).trim().slice(0, 255)
  const redactedDescription = redactText(options.description.trim(), guardOpts).trim()

  const fields: Record<string, unknown> = {
    summary: redactedSummary,
    description: redactedDescription,
  }

  if (options.components !== undefined) {
    fields.components = [...new Set(options.components.map((c) => c.trim()).filter(Boolean))].map((name) => ({ name }))
  }
  if (options.priority !== undefined) {
    const cleanPrio = options.priority?.trim()
    if (cleanPrio) fields.priority = { name: cleanPrio }
  }
  if (options.labels !== undefined) {
    fields.labels = [...new Set(options.labels.map((l) => l.trim().replace(/\s+/g, '-')).filter(Boolean))]
  }

  const normalizedEstimate = normalizeJiraEstimate(options.originalEstimate)
  const preserveRemaining = options.preserveRemainingEstimate?.trim() || null
  if (normalizedEstimate && options.includeTimetracking !== false) {
    fields.timetracking = preserveRemaining
      ? { originalEstimate: normalizedEstimate, remainingEstimate: preserveRemaining }
      : { originalEstimate: normalizedEstimate }
  }

  return {
    fields,
    normalizedEstimate,
    redactedSummary,
  }
}

export function pickRelateLinkTypeName(linkTypes: readonly { name?: string; inward?: string; outward?: string }[]): string | null {
  if (!Array.isArray(linkTypes) || linkTypes.length === 0) return null
  const matchOf = (t: { name?: string; inward?: string; outward?: string }) =>
    `${t.name ?? ''} ${t.inward ?? ''} ${t.outward ?? ''}`
  const duplicate = linkTypes.find((t) => /duplicate|trùng/i.test(matchOf(t)) && t.name?.trim())
  if (duplicate?.name) return duplicate.name.trim()
  const relates = linkTypes.find((t) => /relate|liên quan/i.test(matchOf(t)) && t.name?.trim())
  if (relates?.name) return relates.name.trim()
  const firstValid = linkTypes.find((t) => t.name?.trim())
  return firstValid?.name?.trim() || null
}
