import { redactText } from './secret-guard'

export type ExistingSubtaskSummary = {
  key: string
  summary: string
  status: string
  statusCategory: string | null
  issueType: string
  url: string
}

export type SubtaskIssueTypeOption = {
  id: string
  name: string
  description?: string | null
}

export type RequiredCustomFieldWarning = {
  key: string
  name: string
}

export type SubtaskCreateMeta = {
  projectKey: string
  parentKey: string
  parentSummary: string
  parentIssueType: string
  dailyTargetHours: number
  subtaskIssueTypes: SubtaskIssueTypeOption[]
  defaultIssueTypeId: string | null
  inheritedComponents: string[]
  inheritedPriority: string | null
  availableComponents: string[]
  availablePriorities: string[]
  supportsTimetracking: boolean
  requiredCustomFields: RequiredCustomFieldWarning[]
  canCreate: boolean
  warning: string | null
  existingSubtasks: ExistingSubtaskSummary[]
}

export type SubtaskAssigneeInput = {
  name?: string | null
  accountId?: string | null
  displayName?: string | null
}

export type BulkSubtaskItemInput = {
  summary: string
  description?: string
  scope?: string | null
  originalEstimate?: string | null
  priority?: string | null
  components?: string[]
  labels?: string[]
  assignee?: SubtaskAssigneeInput | null
}

export type BulkSubtaskItemResult = {
  index: number
  ok: boolean
  key?: string
  url?: string
  summary: string
  estimateApplied?: string | null
  estimateWarning?: string | null
  error?: string | null
}

export type BulkCreateSubtasksResult = {
  parentKey: string
  projectKey: string
  issueTypeId: string
  total: number
  createdCount: number
  failedCount: number
  results: BulkSubtaskItemResult[]
}

export type RawCreateMetaField = {
  required?: boolean
  name?: string
  hasDefaultValue?: boolean
  allowedValues?: Array<{ name?: string; value?: string }>
}

export type RawJiraIssueTypeMeta = {
  id?: string | number
  name?: string
  description?: string
  subtask?: boolean
  fields?: Record<string, RawCreateMetaField>
}

const KNOWN_STANDARD_CREATE_FIELDS = new Set([
  'project',
  'parent',
  'issuetype',
  'summary',
  'description',
  'assignee',
  'reporter',
  'priority',
  'components',
  'labels',
  'timetracking',
  'attachment',
  'issuelinks',
])

const ESTIMATE_PART_RE = /^(\d+(?:\.\d+)?)\s*([wdhm])$/i

/**
 * Normalize human/AI duration text into Jira Data Center estimate syntax (`2h`, `1h 30m`, `0.5d`, `45m`).
 * Bare numbers are interpreted as hours when <= 24 or minutes when > 24? To stay unambiguous,
 * bare integers with unit `h`/`m`/`d`/`w` are preferred; bare numbers like `2` or `1.5` default to hours (`2h`, `1h 30m`).
 */
export function normalizeJiraEstimate(raw: string | number | null | undefined): string | null {
  if (raw == null) return null
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return null
    const minutes = Math.round(raw * 60)
    if (minutes <= 0) return null
    return minutesToJiraDuration(minutes)
  }
  const trimmed = raw.trim()
  if (!trimmed) return null

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const hours = Number(trimmed)
    if (!Number.isFinite(hours) || hours <= 0) return null
    return minutesToJiraDuration(Math.round(hours * 60))
  }

  // Support compact forms like "1h30m", "2h 15m", "45m", "1.5h", "0.5d"
  const compactTokens = trimmed
    .replace(/,/g, '.')
    .match(/\d+(?:\.\d+)?\s*[wdhm](?![a-zA-Z])/gi)

  if (!compactTokens || compactTokens.length === 0) return null
  // Reject if leftover non-whitespace junk exists besides matched tokens
  const remainder = trimmed
    .replace(/,/g, '.')
    .replace(/\d+(?:\.\d+)?\s*[wdhm](?![a-zA-Z])/gi, '')
    .trim()
  if (remainder.length > 0) return null

  let totalMinutes = 0
  const normalizedParts: string[] = []
  for (const token of compactTokens) {
    const match = token.trim().match(ESTIMATE_PART_RE)
    if (!match) return null
    const value = Number(match[1])
    const unit = match[2]!.toLowerCase()
    if (!Number.isFinite(value) || value <= 0) return null
    if (unit === 'w') {
      totalMinutes += Math.round(value * 5 * 8 * 60)
      normalizedParts.push(`${value}w`)
    } else if (unit === 'd') {
      totalMinutes += Math.round(value * 8 * 60)
      normalizedParts.push(`${value}d`)
    } else if (unit === 'h') {
      totalMinutes += Math.round(value * 60)
      normalizedParts.push(`${value}h`)
    } else if (unit === 'm') {
      totalMinutes += Math.round(value)
      normalizedParts.push(`${Math.round(value)}m`)
    }
  }
  if (totalMinutes <= 0) return null

  // If decimal hours/days were used (e.g. "1.5h"), convert to exact Jira h/m format for highest Jira DC compatibility
  if (normalizedParts.some((part) => part.includes('.'))) {
    return minutesToJiraDuration(totalMinutes)
  }
  return normalizedParts.join(' ')
}

export function minutesToJiraDuration(totalMinutes: number): string {
  const safe = Math.max(1, Math.round(totalMinutes))
  const hours = Math.floor(safe / 60)
  const mins = safe % 60
  if (hours > 0 && mins > 0) return `${hours}h ${mins}m`
  if (hours > 0) return `${hours}h`
  return `${mins}m`
}

export function jiraEstimateToSeconds(raw: string | null | undefined): number | null {
  const normalized = normalizeJiraEstimate(raw)
  if (!normalized) return null
  const tokens = normalized.match(/\d+(?:\.\d+)?\s*[wdhm]/gi) ?? []
  let seconds = 0
  for (const token of tokens) {
    const match = token.match(ESTIMATE_PART_RE)
    if (!match) continue
    const value = Number(match[1])
    const unit = match[2]!.toLowerCase()
    if (unit === 'w') seconds += Math.round(value * 5 * 8 * 3600)
    else if (unit === 'd') seconds += Math.round(value * 8 * 3600)
    else if (unit === 'h') seconds += Math.round(value * 3600)
    else if (unit === 'm') seconds += Math.round(value * 60)
  }
  return seconds > 0 ? seconds : null
}

/** Pick the best default Sub-task issue type from a project's subtask types list. */
export function pickDefaultSubtaskIssueType(types: readonly SubtaskIssueTypeOption[]): SubtaskIssueTypeOption | null {
  if (types.length === 0) return null
  const exact = types.find((item) => /^sub[- ]?task$/i.test(item.name.trim()))
  if (exact) return exact
  const devSubtask = types.find((item) => /sub[- ]?task/i.test(item.name) && /dev|tech/i.test(item.name))
  if (devSubtask) return devSubtask
  const generic = types.find((item) => /sub[- ]?task/i.test(item.name))
  return generic ?? types[0]!
}

/** Extract subtask issue types from Jira DC 9+ createmeta, legacy createmeta, or project issueTypes. */
export function extractSubtaskIssueTypes(rawTypes: readonly RawJiraIssueTypeMeta[] | undefined): SubtaskIssueTypeOption[] {
  const out: SubtaskIssueTypeOption[] = []
  const seen = new Set<string>()
  for (const raw of rawTypes ?? []) {
    const id = raw.id == null ? '' : String(raw.id).trim()
    const name = (raw.name ?? '').trim()
    if (!id || !name || seen.has(id)) continue
    if (raw.subtask !== true && !/sub[- ]?task/i.test(name)) continue
    seen.add(id)
    out.push({
      id,
      name,
      description: raw.description?.trim() || null,
    })
  }
  return out
}

/** Inspect Jira DC createmeta fields for timetracking support, allowed values, and required custom fields. */
export function inspectSubtaskCreateFields(fields: Record<string, RawCreateMetaField> | undefined): {
  supportsTimetracking: boolean
  availableComponents: string[]
  availablePriorities: string[]
  requiredCustomFields: RequiredCustomFieldWarning[]
} {
  if (!fields || typeof fields !== 'object') {
    return {
      supportsTimetracking: true,
      availableComponents: [],
      availablePriorities: [],
      requiredCustomFields: [],
    }
  }

  const supportsTimetracking = Boolean(fields.timetracking)
  const availableComponents = (fields.components?.allowedValues ?? [])
    .map((item) => (item.name ?? item.value ?? '').trim())
    .filter(Boolean)
  const availablePriorities = (fields.priority?.allowedValues ?? [])
    .map((item) => (item.name ?? item.value ?? '').trim())
    .filter(Boolean)

  const requiredCustomFields: RequiredCustomFieldWarning[] = []
  for (const [key, meta] of Object.entries(fields)) {
    if (!meta?.required || meta.hasDefaultValue) continue
    if (KNOWN_STANDARD_CREATE_FIELDS.has(key)) continue
    requiredCustomFields.push({
      key,
      name: (meta.name ?? key).trim() || key,
    })
  }

  return {
    supportsTimetracking,
    availableComponents,
    availablePriorities,
    requiredCustomFields,
  }
}

export function sanitizeSubtaskLabels(labels: readonly string[] | undefined): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of labels ?? []) {
    const clean = raw.trim().replace(/\s+/g, '-')
    if (!clean) continue
    const lower = clean.toLowerCase()
    if (seen.has(lower)) continue
    seen.add(lower)
    out.push(clean.slice(0, 64))
  }
  return out
}

/** Build Jira DC REST v2 `POST /rest/api/2/issue` payload with Secret Guard redaction. */
export function buildSubtaskCreateFields(options: {
  projectKey: string
  parentKey: string
  issueTypeId: string
  item: BulkSubtaskItemInput
  inheritedComponents?: readonly string[]
  inheritedPriority?: string | null
  includeTimetracking?: boolean
  runtimeSecrets?: readonly string[]
}): {
  fields: Record<string, unknown>
  normalizedEstimate: string | null
  redactedSummary: string
} {
  const secrets = options.runtimeSecrets ?? []
  const guardOpts = { runtimeSecrets: secrets, includeEmailsAndPaths: false }
  const redactedSummary = redactText(options.item.summary.trim(), guardOpts).trim().slice(0, 255)
  const rawDesc = (options.item.description ?? '').trim()
  const redactedDescription = rawDesc ? redactText(rawDesc, guardOpts).trim() : ''

  const fields: Record<string, unknown> = {
    project: { key: options.projectKey },
    parent: { key: options.parentKey },
    issuetype: { id: options.issueTypeId },
    summary: redactedSummary,
  }

  if (redactedDescription) {
    fields.description = redactedDescription
  }

  const components =
    options.item.components !== undefined
      ? options.item.components.map((c) => c.trim()).filter(Boolean)
      : (options.inheritedComponents ?? []).map((c) => c.trim()).filter(Boolean)
  if (components.length > 0) {
    fields.components = [...new Set(components)].map((name) => ({ name }))
  }

  const priority = (options.item.priority !== undefined ? options.item.priority : options.inheritedPriority)?.trim() || ''
  if (priority) {
    fields.priority = { name: priority }
  }

  const labels = sanitizeSubtaskLabels(options.item.labels)
  if (labels.length > 0) {
    fields.labels = labels
  }

  const assignee = options.item.assignee
  if (assignee?.name?.trim()) {
    fields.assignee = { name: assignee.name.trim() }
  } else if (assignee?.accountId?.trim()) {
    fields.assignee = { accountId: assignee.accountId.trim() }
  }

  const normalizedEstimate = normalizeJiraEstimate(options.item.originalEstimate)
  if (normalizedEstimate && options.includeTimetracking !== false) {
    fields.timetracking = { originalEstimate: normalizedEstimate }
  }

  return {
    fields,
    normalizedEstimate,
    redactedSummary,
  }
}

/** Check whether a Jira 400 error payload mentions timetracking/originalEstimate not being on the create screen. */
export function isTimetrackingScreenError(errorDetail: unknown, message: string): boolean {
  const combined = `${message} ${typeof errorDetail === 'string' ? errorDetail : JSON.stringify(errorDetail ?? '')}`.toLowerCase()
  return /timetracking|originalestimate|time tracking/.test(combined) && /screen|cannot be set|not on|unknown/.test(combined)
}

/** Extract readable Jira DC validation errors from `{ errors: { field: msg }, errorMessages: [...] }`. */
export function formatJiraCreateError(status: number, data: unknown, fallbackMessage: string): string {
  if (data && typeof data === 'object') {
    const rec = data as { errorMessages?: unknown; errors?: unknown }
    const parts: string[] = []
    if (Array.isArray(rec.errorMessages)) {
      for (const item of rec.errorMessages) {
        if (typeof item === 'string' && item.trim()) parts.push(item.trim())
      }
    }
    if (rec.errors && typeof rec.errors === 'object') {
      for (const [field, msg] of Object.entries(rec.errors as Record<string, unknown>)) {
        if (typeof msg === 'string' && msg.trim()) {
          parts.push(`${field}: ${msg.trim()}`)
        }
      }
    }
    if (parts.length > 0) return parts.join(' · ')
  }
  return fallbackMessage || `Jira trả lỗi HTTP ${status}`
}
