import { z } from 'zod'
import { SUPPORTED_SCHEMA_VERSION } from './storage-guard'

export const WORKFLOW_POLICY_SCHEMA_VERSION = SUPPORTED_SCHEMA_VERSION

const SAFE_BRANCH_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$/
const SAFE_PREFIX_RE = /^[a-z][a-z0-9_-]{0,19}$/
const SAFE_SUFFIX_RE = /^-[a-z0-9][a-z0-9-]{0,19}$/
const TIME_HH_MM_RE = /^([01]\d|2[0-3]):[0-5]\d$/

const safeString = (max = 80) => z.string().trim().min(1).max(max)

const safeBranchRefSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .refine((val) => SAFE_BRANCH_NAME_RE.test(val) && !val.includes('..') && !val.endsWith('.lock'), {
    message: 'Tên nhánh không hợp lệ',
  })

const safePrefixSchema = z
  .string()
  .trim()
  .toLowerCase()
  .refine((val) => SAFE_PREFIX_RE.test(val), {
    message: 'Tiền tố nhánh chỉ được gồm chữ thường, số, - hoặc _',
  })

const safeSuffixSchema = z
  .string()
  .trim()
  .toLowerCase()
  .refine((val) => SAFE_SUFFIX_RE.test(val), {
    message: 'Hậu tố nhánh phải bắt đầu bằng dấu - và chỉ gồm chữ thường, số, -',
  })

const regexPatternSchema = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .refine((pattern) => {
    try {
      new RegExp(pattern)
      return true
    } catch {
      return false
    }
  }, { message: 'Biểu thức regex tag không hợp lệ' })

export const workflowModeSchema = z.enum(['standard', 'diverged_dev_draft'])
export const mrTitleFormatSchema = z.enum(['bracket', 'dash'])
export const automationLevelSchema = z.enum(['copilot', 'smart_auto'])

export const workflowRadarSchema = z.object({
  artifactPollEnabled: z.boolean().optional().default(true),
  artifactPollIntervalMs: z.number().int().min(1500).max(10_000).optional().default(2500),
  staleDraftWarningDays: z.number().int().min(1).max(60).optional().default(5),
  autoFetchOnStatusChange: z.boolean().optional().default(false),
  autoRecheckOnCommit: z.boolean().optional().default(true),
})

export const workflowBranchesSchema = z.object({
  develop: safeBranchRefSchema,
  staging: safeBranchRefSchema,
  production: safeBranchRefSchema,
  allowedPrefixes: z.array(safePrefixSchema).min(1).max(12),
  defaultFeaturePrefix: safePrefixSchema,
  defaultBugfixPrefix: safePrefixSchema,
  conflictSuffix: safeSuffixSchema,
  cleanRebuildSuffix: safeSuffixSchema,
  devBranchSuffix: safeSuffixSchema.optional().default('-dev'),
  stagingConflictSuffix: safeSuffixSchema.optional().default('-staging'),
})

export const workflowTagsSchema = z.object({
  qcPattern: regexPatternSchema,
  prodPattern: regexPatternSchema,
})

export const workflowJiraStatusesSchema = z.object({
  subtask: z.object({
    todo: safeString(60),
    inProgress: safeString(60),
    done: safeString(60),
  }),
  story: z.object({
    inProgress: safeString(60),
    inReview: safeString(60),
    readyForStaging: safeString(60).optional().default('Ready for Staging'),
    onStaging: safeString(60),
    readyForProd: safeString(60),
    done: safeString(60),
    reopenedKeywords: z.array(safeString(40)).max(12).optional().default(['Reopen', 'Re-Open', 'Reopened']),
    cancelledKeywords: z.array(safeString(40)).max(12).optional().default(['Cancelled', 'Canceled', "Won't Do"]),
  }),
  hotfixIssueType: safeString(60),
})

export const workflowScheduleSchema = z.object({
  timezone: safeString(60),
  /** 0 = Chủ nhật .. 6 = Thứ bảy (mặc định 2 = Thứ ba). */
  stagingCutoffDay: z.number().int().min(0).max(6),
  stagingCutoffHour: z.number().int().min(0).max(23),
  stagingCutoffMinute: z.number().int().min(0).max(59),
  /** 0 = Chủ nhật .. 6 = Thứ bảy (mặc định 4 = Thứ năm). */
  releaseDay: z.number().int().min(0).max(6),
  releaseWindowStart: z.string().trim().regex(TIME_HH_MM_RE, 'Giờ phải đúng định dạng HH:MM'),
  releaseWindowEnd: z.string().trim().regex(TIME_HH_MM_RE, 'Giờ phải đúng định dạng HH:MM'),
  blockOnStagingCutoff: z.boolean(),
})

export const workflowApprovalsSchema = z.object({
  minMrApprovals: z.number().int().min(0).max(10),
  requireRollbackForMigration: z.boolean(),
  maxCommitAgeWarningDays: z.number().int().min(1).max(90),
})

export const workflowGitlabSchema = z.object({
  enabled: z.boolean(),
  baseUrl: z
    .string()
    .trim()
    .max(240)
    .refine((val) => !val || /^https?:\/\//i.test(val), {
      message: 'GitLab URL phải bắt đầu bằng http:// hoặc https://',
    }),
  /** Bản đồ repoId -> GitLab numeric/path project ID cho Phase 3 (tùy chọn ở Phase 1). */
  projectMappings: z.record(z.string().trim().min(1), z.string().trim().max(120)),
})

export const workflowStgFreezeSchema = z.object({
  manualOverride: z.boolean().default(false),
  manualUnfreezeOverride: z.boolean().optional().default(false),
  autoSyncFromJiraHotfix: z.boolean().optional().default(true),
  reason: z.string().trim().max(240).optional().default(''),
})

export const workflowHotfixSlaSchema = z.object({
  critical: z.number().int().min(15).max(1440).default(120),
  high: z.number().int().min(15).max(2880).default(240),
})

export const workflowPolicySchema = z.object({
  schemaVersion: z.literal(WORKFLOW_POLICY_SCHEMA_VERSION),
  enabled: z.boolean(),
  profileName: safeString(80),
  workflowMode: workflowModeSchema.optional().default('standard'),
  mrTitleFormat: mrTitleFormatSchema.optional().default('bracket'),
  automationLevel: automationLevelSchema.optional().default('copilot'),
  radar: workflowRadarSchema.optional().default({
    artifactPollEnabled: true,
    artifactPollIntervalMs: 2500,
    staleDraftWarningDays: 5,
    autoFetchOnStatusChange: false,
    autoRecheckOnCommit: true,
  }),
  updatedAt: z.string().trim().min(1).max(64).optional(),
  branches: workflowBranchesSchema,
  tags: workflowTagsSchema,
  jiraStatuses: workflowJiraStatusesSchema,
  schedule: workflowScheduleSchema,
  approvals: workflowApprovalsSchema,
  gitlab: workflowGitlabSchema,
  stgFreeze: workflowStgFreezeSchema
    .optional()
    .default({ manualOverride: false, manualUnfreezeOverride: false, autoSyncFromJiraHotfix: true, reason: '' }),
  hotfixSlaMinutes: workflowHotfixSlaSchema.optional().default({ critical: 120, high: 240 }),
})

export type WorkflowPolicy = z.infer<typeof workflowPolicySchema>

export type WorkflowPolicyInput = {
  enabled?: boolean
  profileName?: string
  workflowMode?: 'standard' | 'diverged_dev_draft'
  mrTitleFormat?: 'bracket' | 'dash'
  automationLevel?: 'copilot' | 'smart_auto'
  radar?: Partial<NonNullable<WorkflowPolicy['radar']>>
  branches?: Partial<WorkflowPolicy['branches']>
  tags?: Partial<WorkflowPolicy['tags']>
  jiraStatuses?: {
    subtask?: Partial<WorkflowPolicy['jiraStatuses']['subtask']>
    story?: Partial<WorkflowPolicy['jiraStatuses']['story']>
    hotfixIssueType?: string
  }
  schedule?: Partial<WorkflowPolicy['schedule']>
  approvals?: Partial<WorkflowPolicy['approvals']>
  gitlab?: Partial<WorkflowPolicy['gitlab']>
  stgFreeze?: Partial<WorkflowPolicy['stgFreeze']>
  hotfixSlaMinutes?: Partial<WorkflowPolicy['hotfixSlaMinutes']>
}

export function createDefaultWorkflowPolicy(): WorkflowPolicy {
  return {
    schemaVersion: WORKFLOW_POLICY_SCHEMA_VERSION,
    enabled: false,
    profileName: 'Standard Enterprise Workflow',
    workflowMode: 'standard',
    mrTitleFormat: 'bracket',
    automationLevel: 'copilot',
    radar: {
      artifactPollEnabled: true,
      artifactPollIntervalMs: 2500,
      staleDraftWarningDays: 5,
      autoFetchOnStatusChange: false,
      autoRecheckOnCommit: true,
    },
    branches: {
      develop: 'develop',
      staging: 'staging',
      production: 'production',
      allowedPrefixes: ['feat', 'fix', 'feature', 'bugfix', 'hotfix'],
      defaultFeaturePrefix: 'feat',
      defaultBugfixPrefix: 'fix',
      conflictSuffix: '-develop',
      cleanRebuildSuffix: '-v2',
      devBranchSuffix: '-dev',
      stagingConflictSuffix: '-staging',
    },
    tags: {
      qcPattern: '^qc-v\\d+\\.\\d+\\.\\d+$',
      prodPattern: '^v\\d{4}\\.\\d{2}\\.\\d{2}(\\.\\d+)?$',
    },
    jiraStatuses: {
      subtask: {
        todo: 'To Do',
        inProgress: 'In Progress',
        done: 'Done',
      },
      story: {
        inProgress: 'In Progress',
        inReview: 'In Review',
        readyForStaging: 'Ready for Staging',
        onStaging: 'On Staging',
        readyForProd: 'Ready for Prod',
        done: 'Done',
        reopenedKeywords: ['Reopen', 'Re-Open', 'Reopened'],
        cancelledKeywords: ['Cancelled', 'Canceled', "Won't Do"],
      },
      hotfixIssueType: 'Hotfix',
    },
    schedule: {
      timezone: 'Asia/Ho_Chi_Minh',
      stagingCutoffDay: 2,
      stagingCutoffHour: 17,
      stagingCutoffMinute: 0,
      releaseDay: 4,
      releaseWindowStart: '21:00',
      releaseWindowEnd: '23:00',
      blockOnStagingCutoff: false,
    },
    approvals: {
      minMrApprovals: 1,
      requireRollbackForMigration: true,
      maxCommitAgeWarningDays: 14,
    },
    gitlab: {
      enabled: false,
      baseUrl: 'https://gitlab.example.com',
      projectMappings: {},
    },
    stgFreeze: {
      manualOverride: false,
      manualUnfreezeOverride: false,
      autoSyncFromJiraHotfix: true,
      reason: '',
    },
    hotfixSlaMinutes: {
      critical: 120,
      high: 240,
    },
  }
}

export function buildDivergedDevDraftPreset(): WorkflowPolicyInput {
  return {
    profileName: 'Diverged Develop (Cherry-Pick -dev + Draft Staging MR)',
    workflowMode: 'diverged_dev_draft',
    mrTitleFormat: 'dash',
    branches: {
      defaultFeaturePrefix: 'feature',
      defaultBugfixPrefix: 'bugfix',
      devBranchSuffix: '-dev',
      stagingConflictSuffix: '-staging',
    },
  }
}

export function mergeWorkflowPolicy(base: WorkflowPolicy, patch: WorkflowPolicyInput): WorkflowPolicy {
  return {
    schemaVersion: WORKFLOW_POLICY_SCHEMA_VERSION,
    enabled: patch.enabled ?? base.enabled,
    profileName: patch.profileName ?? base.profileName,
    workflowMode: patch.workflowMode ?? base.workflowMode ?? 'standard',
    mrTitleFormat: patch.mrTitleFormat ?? base.mrTitleFormat ?? 'bracket',
    automationLevel: patch.automationLevel ?? base.automationLevel ?? 'copilot',
    radar: {
      artifactPollEnabled: patch.radar?.artifactPollEnabled ?? base.radar?.artifactPollEnabled ?? true,
      artifactPollIntervalMs: patch.radar?.artifactPollIntervalMs ?? base.radar?.artifactPollIntervalMs ?? 2500,
      staleDraftWarningDays: patch.radar?.staleDraftWarningDays ?? base.radar?.staleDraftWarningDays ?? 5,
      autoFetchOnStatusChange: patch.radar?.autoFetchOnStatusChange ?? base.radar?.autoFetchOnStatusChange ?? false,
      autoRecheckOnCommit: patch.radar?.autoRecheckOnCommit ?? base.radar?.autoRecheckOnCommit ?? true,
    },
    updatedAt: base.updatedAt,
    branches: {
      ...base.branches,
      ...(patch.branches ?? {}),
      allowedPrefixes: patch.branches?.allowedPrefixes ?? base.branches.allowedPrefixes,
    },
    tags: {
      ...base.tags,
      ...(patch.tags ?? {}),
    },
    jiraStatuses: {
      subtask: {
        ...base.jiraStatuses.subtask,
        ...(patch.jiraStatuses?.subtask ?? {}),
      },
      story: {
        ...base.jiraStatuses.story,
        ...(patch.jiraStatuses?.story ?? {}),
      },
      hotfixIssueType: patch.jiraStatuses?.hotfixIssueType ?? base.jiraStatuses.hotfixIssueType,
    },
    schedule: {
      ...base.schedule,
      ...(patch.schedule ?? {}),
    },
    approvals: {
      ...base.approvals,
      ...(patch.approvals ?? {}),
    },
    gitlab: {
      ...base.gitlab,
      ...(patch.gitlab ?? {}),
      projectMappings: patch.gitlab?.projectMappings
        ? { ...patch.gitlab.projectMappings }
        : { ...base.gitlab.projectMappings },
    },
    stgFreeze: {
      ...(base.stgFreeze ?? {
        manualOverride: false,
        manualUnfreezeOverride: false,
        autoSyncFromJiraHotfix: true,
        reason: '',
      }),
      ...(patch.stgFreeze ?? {}),
    },
    hotfixSlaMinutes: {
      ...(base.hotfixSlaMinutes ?? { critical: 120, high: 240 }),
      ...(patch.hotfixSlaMinutes ?? {}),
    },
  }
}

export function validateWorkflowPolicy(raw: unknown, fallbackBase?: WorkflowPolicy): WorkflowPolicy {
  const base = fallbackBase ?? createDefaultWorkflowPolicy()
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Cấu hình Workflow Policy phải là một JSON object hợp lệ')
  }
  const merged = mergeWorkflowPolicy(base, raw as WorkflowPolicyInput)
  const uniquePrefixes = Array.from(
    new Set(merged.branches.allowedPrefixes.map((item) => item.trim().toLowerCase()).filter(Boolean)),
  )
  // Always ensure defaultFeaturePrefix & defaultBugfixPrefix exist in allowedPrefixes
  if (!uniquePrefixes.includes(merged.branches.defaultFeaturePrefix.trim().toLowerCase())) {
    uniquePrefixes.unshift(merged.branches.defaultFeaturePrefix.trim().toLowerCase())
  }
  if (!uniquePrefixes.includes(merged.branches.defaultBugfixPrefix.trim().toLowerCase())) {
    uniquePrefixes.push(merged.branches.defaultBugfixPrefix.trim().toLowerCase())
  }
  merged.branches.allowedPrefixes = uniquePrefixes
  if (merged.branches.conflictSuffix === merged.branches.cleanRebuildSuffix) {
    throw new Error('Hậu tố nhánh conflict (-develop) và nhánh sạch (-v2) không được trùng nhau')
  }
  const parsed = workflowPolicySchema.parse(merged)
  // Validate timezone using Intl.DateTimeFormat
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: parsed.schedule.timezone }).format(new Date())
  } catch {
    throw new Error(`Timezone không hợp lệ: ${parsed.schedule.timezone}`)
  }
  return parsed
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function buildAllowedBranchRegex(policy: WorkflowPolicy): RegExp {
  const prefixes = Array.from(
    new Set(
      policy.branches.allowedPrefixes
        .map((p) => p.trim().toLowerCase())
        .filter((p) => SAFE_PREFIX_RE.test(p)),
    ),
  )
  const effectivePrefixes = prefixes.length > 0 ? prefixes : ['feat', 'fix', 'feature', 'bugfix', 'hotfix']
  const prefixGroup = effectivePrefixes.map(escapeRegExp).join('|')
  const suffixes = [
    policy.branches.conflictSuffix,
    policy.branches.cleanRebuildSuffix,
    policy.branches.devBranchSuffix,
    policy.branches.stagingConflictSuffix,
  ]
    .filter((s): s is string => typeof s === 'string')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => SAFE_SUFFIX_RE.test(s))
  const suffixGroup = suffixes.length > 0 ? `(?:${suffixes.map(escapeRegExp).join('|')})?` : ''
  return new RegExp(`^(?:${prefixGroup})\\/[A-Z0-9]+-\\d+-[a-z0-9-]+${suffixGroup}$`)
}

export function isBranchAllowedByPolicy(branchName: string, policy: WorkflowPolicy): boolean {
  return buildAllowedBranchRegex(policy).test(branchName.trim())
}

export function isValidQcTag(tag: string, policy: WorkflowPolicy): boolean {
  try {
    return new RegExp(policy.tags.qcPattern).test(tag.trim())
  } catch {
    return /^qc-v\d+\.\d+\.\d+$/.test(tag.trim())
  }
}

export function isValidProdTag(tag: string, policy: WorkflowPolicy): boolean {
  try {
    return new RegExp(policy.tags.prodPattern).test(tag.trim())
  } catch {
    return /^v\d{4}\.\d{2}\.\d{2}(\.\d+)?$/.test(tag.trim())
  }
}

const WEEKDAY_INDEX_BY_SHORT: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
}

export type CutoffEvaluation = {
  isPastCutoff: boolean
  shouldBlock: boolean
  currentWeekday: number
  currentTimeLabel: string
  cutoffTimeLabel: string
  reason: string | null
}

/**
 * Kiểm tra xem thời điểm hiện tại theo `policy.schedule.timezone` đã qua mốc cutoff Staging hay chưa.
 * Quy ước tuần làm việc: Thứ Hai (1) -> Chủ Nhật (0 được xem là cuối tuần / 7 khi so sánh ngưỡng Thứ 2..Thứ 6).
 */
export function isPastStagingCutoff(policy: WorkflowPolicy, now: Date = new Date()): CutoffEvaluation {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: policy.schedule.timezone || 'UTC',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now)

  const weekdayText = parts.find((p) => p.type === 'weekday')?.value ?? 'Mon'
  const hourRaw = Number.parseInt(parts.find((p) => p.type === 'hour')?.value ?? '0', 10)
  const minute = Number.parseInt(parts.find((p) => p.type === 'minute')?.value ?? '0', 10)
  const hour = hourRaw === 24 ? 0 : hourRaw
  const currentWeekday = WEEKDAY_INDEX_BY_SHORT[weekdayText] ?? 1

  const toWorkweekOrdinal = (day: number) => (day === 0 ? 7 : day)
  const currentOrdinal = toWorkweekOrdinal(currentWeekday)
  const cutoffOrdinal = toWorkweekOrdinal(policy.schedule.stagingCutoffDay)

  const currentMinutes = currentOrdinal * 24 * 60 + hour * 60 + minute
  const cutoffMinutes =
    cutoffOrdinal * 24 * 60 + policy.schedule.stagingCutoffHour * 60 + policy.schedule.stagingCutoffMinute

  const isPastCutoff = currentMinutes > cutoffMinutes
  const hh = String(hour).padStart(2, '0')
  const mm = String(minute).padStart(2, '0')
  const chh = String(policy.schedule.stagingCutoffHour).padStart(2, '0')
  const cmm = String(policy.schedule.stagingCutoffMinute).padStart(2, '0')
  const dayNames = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7']

  return {
    isPastCutoff,
    shouldBlock: isPastCutoff && policy.schedule.blockOnStagingCutoff,
    currentWeekday,
    currentTimeLabel: `${dayNames[currentWeekday]} ${hh}:${mm}`,
    cutoffTimeLabel: `${dayNames[policy.schedule.stagingCutoffDay]} ${chh}:${cmm}`,
    reason: isPastCutoff
      ? `Đã qua mốc cutoff Staging (${dayNames[policy.schedule.stagingCutoffDay]} ${chh}:${cmm} ${policy.schedule.timezone})`
      : null,
  }
}
