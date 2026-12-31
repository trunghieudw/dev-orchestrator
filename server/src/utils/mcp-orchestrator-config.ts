import path from 'node:path'
import { z } from 'zod'
import { ApiError } from './http'
import { SUPPORTED_SCHEMA_VERSION } from './storage-guard'

export const MCP_ORCHESTRATOR_SCHEMA_VERSION = SUPPORTED_SCHEMA_VERSION

const SAFE_TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const COMMIT_SHA_RE = /^[0-9a-fA-F]{7,40}$/

export function assertSafeTaskId(rawTaskId: string): string {
  const clean = (rawTaskId ?? '').trim()
  if (!clean) {
    throw new ApiError(400, 'Thiếu taskId')
  }
  if (
    clean === '.' ||
    clean === '..' ||
    clean.includes('..') ||
    clean.includes('/') ||
    clean.includes('\\') ||
    /\s/.test(clean) ||
    !SAFE_TASK_ID_RE.test(clean)
  ) {
    throw new ApiError(
      400,
      'taskId không hợp lệ: chỉ cho phép chữ, số, dấu gạch ngang, gạch dưới hoặc dấu chấm (cấm .., /, \\, khoảng trắng).',
      { code: 'INVALID_TASK_ID' },
    )
  }
  return clean.toUpperCase()
}

export function normalizeWorktreeBaseDirInput(raw: string): string {
  const clean = (raw ?? '').trim()
  if (!clean) return ''
  if (clean.includes('\0')) {
    throw new ApiError(400, 'Đường dẫn worktreeBaseDir không hợp lệ')
  }
  return path.resolve(clean)
}

export function resolveEffectiveWorktreeBaseDir(homeDir: string, configuredBaseDir?: string): string {
  const clean = (configuredBaseDir ?? '').trim()
  if (clean) return path.resolve(clean)
  return path.join(path.resolve(homeDir), 'worktrees')
}

export const mcpScheduleStatusSchema = z.enum([
  'scheduled',
  'ready_for_dispatch',
  'dor_blocked',
  'completed',
  'error',
])

export const mcpScheduleEntrySchema = z.object({
  id: z.string().trim().min(1).max(80),
  taskId: z.string().trim().min(1).max(64),
  scheduledAt: z.string().trim().min(10).max(64),
  enabled: z.boolean().default(true),
  status: mcpScheduleStatusSchema.default('scheduled'),
  missingFields: z.array(z.string().trim().min(1).max(80)).max(10).default([]),
  lastRunAt: z.string().trim().max(64).nullable().default(null),
  worktreePath: z.string().trim().max(400).nullable().default(null),
  branchName: z.string().trim().max(180).nullable().default(null),
  message: z.string().trim().max(500).nullable().default(null),
  createdAt: z.string().trim().min(1).max(64),
})

export const mcpManagedWorktreeRecordSchema = z.object({
  taskId: z.string().trim().min(1).max(64),
  repoId: z.string().trim().min(1).max(80),
  repoName: z.string().trim().min(1).max(120),
  repoPath: z.string().trim().min(1).max(400),
  worktreePath: z.string().trim().min(1).max(400),
  branchName: z.string().trim().min(1).max(180),
  baseRef: z.string().trim().min(1).max(120),
  agentMode: z.enum(['auto-safe', 'supervised', 'supervised-strict']).nullable().default(null),
  dispatchMode: z.enum(['auto_safe_ready', 'supervised_1click_only']).default('supervised_1click_only'),
  createdAt: z.string().trim().min(1).max(64),
  lastReportedAt: z.string().trim().max(64).nullable().default(null),
})

export const mcpPendingLessonSchema = z.object({
  id: z.string().trim().min(1).max(80),
  taskId: z.string().trim().min(1).max(64),
  title: z.string().trim().min(3).max(200),
  body: z.string().trim().min(10).max(8000),
  tags: z.array(z.string().trim().min(1).max(40)).max(12).default([]),
  verificationStatus: z.literal('PASS'),
  testsPassed: z.number().int().min(1),
  testsTotal: z.number().int().min(1),
  zeroLeakPassed: z.literal(true),
  commitSha: z.string().trim().regex(COMMIT_SHA_RE),
  proposedAt: z.string().trim().min(1).max(64),
  status: z.enum(['pending', 'approved', 'dismissed']).default('pending'),
  approvedNoteId: z.string().trim().max(80).nullable().default(null),
})

export const mcpTaskReportRecordSchema = z.object({
  id: z.string().trim().min(1).max(80),
  taskId: z.string().trim().min(1).max(64),
  commitSha: z.string().trim().regex(COMMIT_SHA_RE),
  prUrl: z.string().trim().max(500).nullable().default(null),
  testsPassed: z.number().int().min(0),
  testsTotal: z.number().int().min(0),
  zeroLeakPassed: z.boolean(),
  verificationStatus: z.enum(['PASS', 'PARTIAL', 'BLOCKED']),
  summary: z.string().trim().max(2000).default(''),
  sheetSyncStatus: z.enum(['not_requested', 'preview_only', 'synced', 'blocked', 'failed']),
  sheetSyncDetail: z.string().trim().max(500).nullable().default(null),
  redactedCount: z.number().int().min(0).default(0),
  reportedAt: z.string().trim().min(1).max(64),
})

export const mcpOrchestratorStateSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  enabled: z.boolean().default(false),
  autoSyncReportToSheets: z.boolean().default(false),
  worktreeBaseDir: z.string().trim().max(300).default(''),
  allowedAutoSafe: z.boolean().default(true),
  schedules: z.array(mcpScheduleEntrySchema).max(100).default([]),
  worktrees: z.array(mcpManagedWorktreeRecordSchema).max(100).default([]),
  pendingLessons: z.array(mcpPendingLessonSchema).max(100).default([]),
  lastReports: z.array(mcpTaskReportRecordSchema).max(100).default([]),
  updatedAt: z.string().trim().max(64).optional(),
})

export type McpScheduleStatus = z.infer<typeof mcpScheduleStatusSchema>
export type McpScheduleEntry = z.infer<typeof mcpScheduleEntrySchema>
export type McpManagedWorktreeRecord = z.infer<typeof mcpManagedWorktreeRecordSchema>
export type McpPendingLesson = z.infer<typeof mcpPendingLessonSchema>
export type McpTaskReportRecord = z.infer<typeof mcpTaskReportRecordSchema>
export type McpOrchestratorState = z.infer<typeof mcpOrchestratorStateSchema>

export type McpOrchestratorConfigPatch = {
  enabled?: boolean
  autoSyncReportToSheets?: boolean
  worktreeBaseDir?: string
  allowedAutoSafe?: boolean
}

export function createDefaultMcpOrchestratorState(): McpOrchestratorState {
  return mcpOrchestratorStateSchema.parse({})
}

export function mergeMcpOrchestratorConfig(
  current: McpOrchestratorState,
  patch: McpOrchestratorConfigPatch,
): McpOrchestratorState {
  const nextBaseDir =
    patch.worktreeBaseDir !== undefined
      ? normalizeWorktreeBaseDirInput(patch.worktreeBaseDir)
      : current.worktreeBaseDir
  return mcpOrchestratorStateSchema.parse({
    ...current,
    schemaVersion: 1,
    enabled: patch.enabled ?? current.enabled,
    autoSyncReportToSheets: patch.autoSyncReportToSheets ?? current.autoSyncReportToSheets,
    worktreeBaseDir: nextBaseDir,
    allowedAutoSafe: patch.allowedAutoSafe ?? current.allowedAutoSafe,
    updatedAt: new Date().toISOString(),
  })
}
