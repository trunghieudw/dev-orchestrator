import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getConfig, type RepoConfig, type RepoRuntimeConfig } from '../config'
import {
  assertCloudSyncAllowed,
  type WorkspaceProviderBinding,
} from '../providers/workspace-provider'
import { sanitizeCloudPayload } from '../utils/cloud-sanitizer'
import { collectRuntimeSecretsList } from '../utils/diagnostics'
import {
  DOR_FIELD_LABELS,
  evaluateGoogleTaskDoR,
  type DoRFieldKey,
  type GoogleAgentMode,
  type GoogleTaskDoREvaluation,
} from '../utils/google-task-dor'
import { ApiError } from '../utils/http'
import { withFileLock, writeJsonAtomic } from '../utils/json-file'
import {
  assertSafeTaskId,
  createDefaultMcpOrchestratorState,
  mcpOrchestratorStateSchema,
  mergeMcpOrchestratorConfig,
  type McpManagedWorktreeRecord,
  type McpOrchestratorConfigPatch,
  type McpOrchestratorState,
  type McpPendingLesson,
  type McpScheduleEntry,
  type McpTaskReportRecord,
} from '../utils/mcp-orchestrator-config'
import { detectSecrets, redactText } from '../utils/secret-guard'
import { assertSchemaNotNewer } from '../utils/storage-guard'
import { safeTaskDir } from '../utils/task-graph'
import { eventHub, type ServerEventName } from './event-hub'
import { getCurrentWorkspaceProviderBinding } from './google-bridge-config.service'
import {
  googleHubService,
  type GoogleBacklogResponse,
  type PullGoogleSpecResult,
  type SyncGoogleResultExecuteResponse,
  type SyncGoogleResultInput,
} from './google-hub.service'
import { createNote, listNotes, type DevNote, type NoteView, type NoteWriteInput } from './notes.service'
import { buildNoteSearchDocument, matchSearchDocument } from './notes-logic'
import { attachRepoRuntimes } from './repo-runtime-store'
import {
  assertNoForbiddenAutonomousAction,
  listManagedWorktrees,
  prepareIsolatedWorktree,
  removeCleanWorktree,
  type InspectedGitWorktree,
  type PreparedWorktreeInfo,
  type RemoveWorktreeResult,
} from './worktree-runner.service'

const FILE_NAME = 'mcp-orchestrator.json'
const LOCK_NAME = 'mcp-orchestrator'
const SCHEDULER_TICK_MS = 30_000

let orchestratorFileOverride: string | null = null

export function setMcpOrchestratorFileForTests(filePath: string | null): void {
  orchestratorFileOverride = filePath
}

export function resolveMcpOrchestratorFilePath(homeDirOverride?: string): string {
  if (orchestratorFileOverride) return path.resolve(orchestratorFileOverride)
  if (homeDirOverride) return path.join(path.resolve(homeDirOverride), 'data', FILE_NAME)
  return path.join(getConfig().dataDir, FILE_NAME)
}

export function readMcpOrchestratorState(homeDirOverride?: string): McpOrchestratorState {
  const filePath = resolveMcpOrchestratorFilePath(homeDirOverride)
  if (!fs.existsSync(filePath)) return createDefaultMcpOrchestratorState()
  const rawText = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '')
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText) as unknown
  } catch {
    return createDefaultMcpOrchestratorState()
  }
  assertSchemaNotNewer(parsed, FILE_NAME)
  const validated = mcpOrchestratorStateSchema.safeParse(parsed)
  return validated.success ? validated.data : createDefaultMcpOrchestratorState()
}

export type DispatchEligibility = 'auto_safe_ready' | 'manual_1click_only' | 'dor_blocked'

export type McpReadyTaskItem = {
  taskId: string
  title: string
  status: string
  priorityScore: number | null
  branchPrTag: string
  originKind: 'google_workspace' | 'local'
  agentMode: GoogleAgentMode | null
  dor: GoogleTaskDoREvaluation
  dispatchEligibility: DispatchEligibility
}

export type McpReadyTasksResponse = {
  enabled: boolean
  provider: WorkspaceProviderBinding['provider']
  totalCount: number
  readyCount: number
  autoSafeReadyCount: number
  tasks: McpReadyTaskItem[]
  note?: string
}

export type McpTaskContextResponse = {
  taskId: string
  folderKey: string
  provider: WorkspaceProviderBinding['provider']
  dor: GoogleTaskDoREvaluation | null
  agentMode: GoogleAgentMode | null
  dispatchEligibility: DispatchEligibility
  autoDispatchEligible: boolean
  specMarkdown: string | null
  handoverMarkdown: string | null
  relatedContextMarkdown: string | null
  repos: Array<RepoConfig & { runtime?: RepoRuntimeConfig }>
  existingWorktrees: McpManagedWorktreeRecord[]
}

export type McpSafeNoteItem = {
  id: string
  title: string
  body: string
  scope: DevNote['scope']
  kind: DevNote['kind']
  tags: string[]
  linkedIssueKey: string | null
  updatedAt: string
}

export type ProposeLessonInput = {
  taskId: string
  title: string
  body: string
  tags?: string[]
  verificationStatus: 'PASS' | 'PARTIAL' | 'BLOCKED'
  testsPassed: number
  testsTotal: number
  zeroLeakPassed: boolean
  buildPassed?: boolean
  desktopBuildPassed?: boolean
  commitSha: string
}

export type ReportTaskResultInput = {
  taskId: string
  commitSha: string
  prUrl?: string | null
  testsPassed: number
  testsTotal: number
  zeroLeakPassed: boolean
  verificationStatus: 'PASS' | 'PARTIAL' | 'BLOCKED'
  summary?: string
  status?: string
  branchPrTag?: string
  syncToCloud?: boolean
}

export type PrepareWorktreeForMcpResult = PreparedWorktreeInfo & {
  agentMode: GoogleAgentMode | null
  dispatchMode: 'auto_safe_ready' | 'supervised_1click_only'
  autoDispatchAllowed: boolean
  dor: GoogleTaskDoREvaluation
  dispatchPrompt: string
}

export type McpOrchestratorDeps = {
  homeDirOverride?: string
  tasksRootOverride?: string
  reposOverride?: readonly RepoConfig[]
  runtimeSecretsOverride?: readonly string[]
  getBinding: () => WorkspaceProviderBinding
  listGoogleBacklog: (opts?: { refresh?: boolean }) => Promise<GoogleBacklogResponse>
  pullGoogleSpec: (taskId: string) => Promise<PullGoogleSpecResult>
  syncGoogleResult: (
    taskId: string,
    input: SyncGoogleResultInput,
  ) => Promise<SyncGoogleResultExecuteResponse>
  listNotes: () => Promise<NoteView[]>
  createNote: (input: NoteWriteInput) => Promise<NoteView>
  publishEvent: (event: ServerEventName, data: unknown) => void
  now: () => number
}

function defaultDeps(): McpOrchestratorDeps {
  return {
    getBinding: () => getCurrentWorkspaceProviderBinding(),
    listGoogleBacklog: (opts) => googleHubService.listBacklog(opts),
    pullGoogleSpec: (taskId) => googleHubService.pullTaskSpecToTaskPack(taskId, { originKind: 'google_workspace' }),
    syncGoogleResult: (taskId, input) => googleHubService.syncTaskResult(taskId, input, { dryRun: false }),
    listNotes: async () => (await listNotes({ includeClosed: true, includeArchived: false })).notes,
    createNote: (input) => createNote(input),
    publishEvent: (event, data) => eventHub.publish(event, data),
    now: () => Date.now(),
  }
}

function computeDispatchEligibility(
  dor: GoogleTaskDoREvaluation | null,
  allowedAutoSafe: boolean,
): DispatchEligibility {
  if (!dor || !dor.dorPassed) return 'dor_blocked'
  if (dor.extracted.agentMode === 'auto-safe' && allowedAutoSafe) return 'auto_safe_ready'
  return 'manual_1click_only'
}

function readDorStatusFile(taskDir: string): GoogleTaskDoREvaluation | null {
  const dorPath = path.join(taskDir, 'dor-status.json')
  if (!fs.existsSync(dorPath)) return null
  try {
    const parsed = JSON.parse(fs.readFileSync(dorPath, 'utf8').replace(/^\uFEFF/, '')) as {
      dor?: GoogleTaskDoREvaluation
    }
    return parsed?.dor ?? null
  } catch {
    return null
  }
}

function readOptionalTaskMarkdown(
  filePath: string,
  runtimeSecrets: readonly string[],
  maxChars = 24_000,
): string | null {
  if (!fs.existsSync(filePath)) return null
  try {
    const raw = fs.readFileSync(filePath, 'utf8')
    const redacted = redactText(raw, { runtimeSecrets, includeEmailsAndPaths: false })
    return redacted.length > maxChars ? `${redacted.slice(0, maxChars)}\n\n...(truncated)...` : redacted
  } catch {
    return null
  }
}

function buildSafeDispatchPrompt(info: {
  taskId: string
  worktreePath: string
  branchName: string
  runtimeHints: PreparedWorktreeInfo['runtimeHints']
  dispatchMode: 'auto_safe_ready' | 'supervised_1click_only'
}): string {
  return [
    `Thực thi task ${info.taskId} trong worktree cô lập tại: ${info.worktreePath}`,
    `- Nhánh Git cô lập: ${info.branchName}`,
    `- Chế độ điều phối: ${info.dispatchMode === 'auto_safe_ready' ? 'auto-safe (đạt 4/4 DoR)' : 'supervised (chờ 1-Click Dispatch)'}`,
    `- Bảo vệ Host (R-23): Nếu cần chạy thử server/app, bắt buộc dùng ${info.runtimeHints.envCommandHint} (KHÔNG đụng cổng 3456 hoặc dữ liệu chính của người dùng).`,
    `- Quy tắc Git cứng (DO-033): Tuyệt đối KHÔNG push main/master, KHÔNG force push (--force), KHÔNG merge PR, KHÔNG git branch -D.`,
    `- Sau khi pass 4 cổng kiểm chứng (build, desktop:build, test, verify:zero-leak), gọi MCP tool report_task_result (và save_lesson_learned nếu có bài học mới đã PASS).`,
  ].join('\n')
}

export class McpOrchestratorService {
  private readonly deps: McpOrchestratorDeps
  private schedulerTimer: ReturnType<typeof setInterval> | null = null
  private ticking = false

  constructor(depsOverride?: Partial<McpOrchestratorDeps>) {
    this.deps = {
      ...defaultDeps(),
      ...depsOverride,
    }
  }

  private getHomeDir(): string {
    return path.resolve(this.deps.homeDirOverride ?? getConfig().homeDir)
  }

  private getTasksRoot(): string {
    return path.resolve(this.deps.tasksRootOverride ?? getConfig().aiTasksRoot)
  }

  private getRepos(): readonly RepoConfig[] {
    return this.deps.reposOverride ?? getConfig().repos
  }

  private getRuntimeSecrets(): readonly string[] {
    return this.deps.runtimeSecretsOverride ?? collectRuntimeSecretsList()
  }

  private async mutateState<T>(
    mutator: (current: McpOrchestratorState) => Promise<{ next: McpOrchestratorState; result: T }> | { next: McpOrchestratorState; result: T },
  ): Promise<T> {
    const filePath = resolveMcpOrchestratorFilePath(this.deps.homeDirOverride)
    return withFileLock(LOCK_NAME, async () => {
      const current = readMcpOrchestratorState(this.deps.homeDirOverride)
      const { next, result } = await mutator(current)
      const validated = mcpOrchestratorStateSchema.parse({
        ...next,
        schemaVersion: 1,
        updatedAt: new Date(this.deps.now()).toISOString(),
      })
      await writeJsonAtomic(filePath, validated)
      return result
    })
  }

  getStateSnapshot(): McpOrchestratorState {
    return readMcpOrchestratorState(this.deps.homeDirOverride)
  }

  async updateConfig(patch: McpOrchestratorConfigPatch): Promise<McpOrchestratorState> {
    return this.mutateState((current) => {
      const next = mergeMcpOrchestratorConfig(current, patch)
      return { next, result: next }
    })
  }

  async getReadyTasksForMcp(opts?: { refresh?: boolean }): Promise<McpReadyTasksResponse> {
    const state = this.getStateSnapshot()
    const binding = this.deps.getBinding()

    if (binding.provider !== 'google_workspace') {
      return {
        enabled: state.enabled,
        provider: binding.provider,
        totalCount: 0,
        readyCount: 0,
        autoSafeReadyCount: 0,
        tasks: [],
        note: 'Workspace hiện tại đang gắn Atlassian Provider — MCP không đồng bộ chéo dữ liệu Google Workspace.',
      }
    }

    let backlog: GoogleBacklogResponse
    try {
      backlog = await this.deps.listGoogleBacklog({ refresh: opts?.refresh })
    } catch (err) {
      if (err instanceof ApiError && err.status === 400) {
        return {
          enabled: state.enabled,
          provider: binding.provider,
          totalCount: 0,
          readyCount: 0,
          autoSafeReadyCount: 0,
          tasks: [],
          note: err.message,
        }
      }
      throw err
    }

    const tasks: McpReadyTaskItem[] = backlog.tasks
      .filter((row) => !row.dor.isNonGoal)
      .map((row) => {
        const dispatchEligibility = computeDispatchEligibility(row.dor, state.allowedAutoSafe)
        return {
          taskId: row.taskId,
          title: row.title,
          status: row.status,
          priorityScore: row.priorityScore,
          branchPrTag: row.branchPrTag,
          originKind: 'google_workspace',
          agentMode: row.dor.extracted.agentMode,
          dor: row.dor,
          dispatchEligibility,
        }
      })

    const readyTasks = tasks.filter((t) => t.status.trim().toLowerCase() === 'ready')
    return {
      enabled: state.enabled,
      provider: binding.provider,
      totalCount: tasks.length,
      readyCount: readyTasks.length,
      autoSafeReadyCount: readyTasks.filter((t) => t.dispatchEligibility === 'auto_safe_ready').length,
      tasks,
    }
  }

  private async resolveTaskDoR(taskId: string): Promise<{
    dor: GoogleTaskDoREvaluation | null
    title?: string
    provider: WorkspaceProviderBinding['provider']
  }> {
    const { dir: taskDir } = safeTaskDir(this.getTasksRoot(), taskId)
    const fileDor = readDorStatusFile(taskDir)
    const binding = this.deps.getBinding()

    if (binding.provider === 'google_workspace') {
      try {
        const backlog = await this.deps.listGoogleBacklog()
        const row = backlog.tasks.find((item) => item.taskId.trim().toUpperCase() === taskId)
        if (row) {
          return {
            dor: fileDor ?? row.dor,
            title: row.title,
            provider: binding.provider,
          }
        }
      } catch {
        // Fallback to local dor-status.json when Google Bridge is unconfigured in unit tests or offline
      }
    }

    if (fileDor) {
      return { dor: fileDor, provider: binding.provider }
    }

    // Kiểm tra xem spec.md có khai báo 4 trường DoR cục bộ không
    const specPath = path.join(taskDir, 'spec.md')
    if (fs.existsSync(specPath)) {
      const specMd = fs.readFileSync(specPath, 'utf8')
      const dor = evaluateGoogleTaskDoR({ taskId, title: taskId, status: 'Ready' }, specMd)
      return { dor, provider: binding.provider }
    }

    return { dor: null, provider: binding.provider }
  }

  async buildTaskContextForMcp(rawTaskId: string): Promise<McpTaskContextResponse> {
    const taskId = assertSafeTaskId(rawTaskId)
    const state = this.getStateSnapshot()
    const { dir: taskDir } = safeTaskDir(this.getTasksRoot(), taskId)
    const runtimeSecrets = this.getRuntimeSecrets()

    const { dor, provider } = await this.resolveTaskDoR(taskId)
    const dispatchEligibility = computeDispatchEligibility(dor, state.allowedAutoSafe)
    const agentMode = dor?.extracted.agentMode ?? null
    const autoDispatchEligible =
      Boolean(dor?.dorPassed) && agentMode === 'auto-safe' && state.allowedAutoSafe

    const specMarkdown = readOptionalTaskMarkdown(path.join(taskDir, 'spec.md'), runtimeSecrets)
    const handoverMarkdown = readOptionalTaskMarkdown(path.join(taskDir, 'handover.md'), runtimeSecrets)
    const relatedContextMarkdown = readOptionalTaskMarkdown(
      path.join(taskDir, 'related-context.md'),
      runtimeSecrets,
    )

    let reposWithRuntime: Array<RepoConfig & { runtime?: RepoRuntimeConfig }>
    try {
      reposWithRuntime = attachRepoRuntimes(this.getRepos())
    } catch {
      reposWithRuntime = [...this.getRepos()]
    }

    const existingWorktrees = state.worktrees.filter((w) => w.taskId === taskId)

    return {
      taskId,
      folderKey: taskId,
      provider,
      dor,
      agentMode,
      dispatchEligibility,
      autoDispatchEligible,
      specMarkdown,
      handoverMarkdown,
      relatedContextMarkdown,
      repos: reposWithRuntime,
      existingWorktrees,
    }
  }

  async prepareWorktreeForTask(input: {
    taskId: string
    repoId?: string
    title?: string
    baseRef?: string
    allowManualDispatch?: boolean
  }): Promise<PrepareWorktreeForMcpResult> {
    const taskId = assertSafeTaskId(input.taskId)
    const state = this.getStateSnapshot()
    const resolved = await this.resolveTaskDoR(taskId)
    const dor = resolved.dor

    if (!dor || !dor.dorPassed) {
      const missingFields = dor?.missingFields ?? (['objectiveAndNonScope', 'targetFilesOrModules', 'acceptanceCriteriaAndEdgeCases', 'agentMode'] as DoRFieldKey[])
      const missingLabels = missingFields.map((f) => DOR_FIELD_LABELS[f] ?? f).join(', ')
      throw new ApiError(
        400,
        dor?.isNonGoal
          ? `DOR_GATE_FAILED: Task "${taskId}" được gắn nhãn Non-Goal (Won't do) nên không được phép tạo worktree thực thi.`
          : `DOR_GATE_FAILED: Task "${taskId}" chưa đạt Cổng DoR 4/4 (thiếu: ${missingLabels}). Hãy cập nhật Spec / kéo Spec trước khi mở worktree.`,
        {
          code: 'DOR_GATE_FAILED',
          missingFields,
          dor,
        },
      )
    }

    const agentMode = dor.extracted.agentMode
    const autoDispatchAllowed = agentMode === 'auto-safe' && state.allowedAutoSafe
    const dispatchMode: 'auto_safe_ready' | 'supervised_1click_only' = autoDispatchAllowed
      ? 'auto_safe_ready'
      : 'supervised_1click_only'

    const worktreeInfo = await prepareIsolatedWorktree({
      taskId,
      repoId: input.repoId,
      title: input.title || resolved.title || taskId,
      baseRef: input.baseRef,
      homeDirOverride: this.getHomeDir(),
      worktreeBaseDirOverride: state.worktreeBaseDir || undefined,
      reposOverride: this.getRepos(),
    })

    const nowIso = new Date(this.deps.now()).toISOString()
    const record: McpManagedWorktreeRecord = {
      taskId,
      repoId: worktreeInfo.repoId,
      repoName: worktreeInfo.repoName,
      repoPath: worktreeInfo.repoPath,
      worktreePath: worktreeInfo.worktreePath,
      branchName: worktreeInfo.branchName,
      baseRef: worktreeInfo.baseRef,
      agentMode,
      dispatchMode,
      createdAt: nowIso,
      lastReportedAt: null,
    }

    await this.mutateState((current) => {
      const filtered = current.worktrees.filter(
        (item) => !(item.taskId === taskId && item.repoId === worktreeInfo.repoId),
      )
      return {
        next: {
          ...current,
          worktrees: [record, ...filtered].slice(0, 100),
        },
        result: undefined,
      }
    })

    const dispatchPrompt = buildSafeDispatchPrompt({
      taskId,
      worktreePath: worktreeInfo.worktreePath,
      branchName: worktreeInfo.branchName,
      runtimeHints: worktreeInfo.runtimeHints,
      dispatchMode,
    })

    return {
      ...worktreeInfo,
      agentMode,
      dispatchMode,
      autoDispatchAllowed,
      dor,
      dispatchPrompt,
    }
  }

  async listWorktrees(): Promise<{
    managed: InspectedGitWorktree[]
    records: McpManagedWorktreeRecord[]
  }> {
    const state = this.getStateSnapshot()
    const managed = await listManagedWorktrees({
      homeDirOverride: this.getHomeDir(),
      worktreeBaseDirOverride: state.worktreeBaseDir || undefined,
      reposOverride: this.getRepos(),
    })
    return {
      managed,
      records: state.worktrees,
    }
  }

  async cleanupWorktree(rawTaskId: string, repoId?: string): Promise<RemoveWorktreeResult> {
    const taskId = assertSafeTaskId(rawTaskId)
    const state = this.getStateSnapshot()
    const res = await removeCleanWorktree({
      taskId,
      repoId,
      homeDirOverride: this.getHomeDir(),
      worktreeBaseDirOverride: state.worktreeBaseDir || undefined,
      reposOverride: this.getRepos(),
    })

    await this.mutateState((current) => ({
      next: {
        ...current,
        worktrees: current.worktrees.filter(
          (w) => !(w.taskId === taskId && (!repoId || w.repoId === res.repoId)),
        ),
      },
      result: undefined,
    }))

    return res
  }

  async reportTaskResult(input: ReportTaskResultInput): Promise<{
    report: McpTaskReportRecord
    syncResponse: SyncGoogleResultExecuteResponse | null
  }> {
    const taskId = assertSafeTaskId(input.taskId)
    const commitSha = (input.commitSha ?? '').trim()
    if (!/^[0-9a-fA-F]{7,40}$/.test(commitSha)) {
      throw new ApiError(400, 'commitSha không hợp lệ (cần hex 7..40 ký tự).')
    }
    if (input.prUrl) {
      let parsed: URL
      try {
        parsed = new URL(input.prUrl)
      } catch {
        throw new ApiError(400, 'prUrl không phải URL hợp lệ.')
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new ApiError(400, 'prUrl chỉ chấp nhận http:// hoặc https://')
      }
    }
    assertNoForbiddenAutonomousAction(input.summary ?? '')
    assertNoForbiddenAutonomousAction(input.branchPrTag ?? '')

    const state = this.getStateSnapshot()
    const binding = this.deps.getBinding()
    const runtimeSecrets = this.getRuntimeSecrets()

    const sanitized = sanitizeCloudPayload(
      {
        summary: input.summary ?? '',
        status: input.status ?? '',
        branchPrTag: input.branchPrTag ?? input.prUrl ?? commitSha.slice(0, 7),
      },
      {
        runtimeSecrets,
        strictBlockOnResidualSecret: true,
        sheetCells: true,
      },
    )

    if (sanitized.blocked) {
      throw new ApiError(
        422,
        'CLOUD_SANITIZER_BLOCKED: Phát hiện secret còn sót trong báo cáo thực thi, đã chặn lưu & đồng bộ.',
        { code: 'CLOUD_SANITIZER_BLOCKED', residualSecrets: sanitized.residualSecrets },
      )
    }

    const wantsCloudSync =
      input.syncToCloud === true || (state.autoSyncReportToSheets && input.syncToCloud !== false)
    let sheetSyncStatus: McpTaskReportRecord['sheetSyncStatus'] = 'not_requested'
    let sheetSyncDetail: string | null = null
    let syncResponse: SyncGoogleResultExecuteResponse | null = null

    if (binding.provider === 'google_workspace') {
      if (wantsCloudSync) {
        assertCloudSyncAllowed(binding, 'google_workspace')
        try {
          const statusToWrite =
            sanitized.sanitized.status ||
            (input.verificationStatus === 'PASS' ? 'Testing' : 'In Progress')
          syncResponse = await this.deps.syncGoogleResult(taskId, {
            originKind: 'google_workspace',
            status: statusToWrite,
            branchPrTag: sanitized.sanitized.branchPrTag,
            progressSummary: `Commit ${commitSha.slice(0, 8)} · Tests ${input.testsPassed}/${input.testsTotal} · ZeroLeak=${input.zeroLeakPassed} · ${sanitized.sanitized.summary}`.trim(),
          })
          sheetSyncStatus = syncResponse.ok ? 'synced' : 'failed'
          sheetSyncDetail = syncResponse.steps.map((s) => `${s.id}:${s.status}`).join(', ')
        } catch (err) {
          sheetSyncStatus = err instanceof ApiError && err.status === 422 ? 'blocked' : 'failed'
          sheetSyncDetail = err instanceof Error ? err.message : String(err)
        }
      } else {
        sheetSyncStatus = 'preview_only'
        sheetSyncDetail = 'Đã kiểm lọc qua Cloud Sanitizer (autoSyncReportToSheets đang tắt).'
      }
    } else {
      sheetSyncStatus = 'not_requested'
      sheetSyncDetail = `Provider hiện tại là ${binding.provider} (không gọi Google Sheets).`
    }

    const nowIso = new Date(this.deps.now()).toISOString()
    const report: McpTaskReportRecord = {
      id: `rpt-${crypto.randomUUID().slice(0, 12)}`,
      taskId,
      commitSha,
      prUrl: input.prUrl?.trim() || null,
      testsPassed: Math.max(0, Math.trunc(input.testsPassed)),
      testsTotal: Math.max(0, Math.trunc(input.testsTotal)),
      zeroLeakPassed: Boolean(input.zeroLeakPassed),
      verificationStatus: input.verificationStatus,
      summary: sanitized.sanitized.summary,
      sheetSyncStatus,
      sheetSyncDetail,
      redactedCount: sanitized.redactedCount,
      reportedAt: nowIso,
    }

    await this.mutateState((current) => ({
      next: {
        ...current,
        lastReports: [report, ...current.lastReports].slice(0, 50),
        worktrees: current.worktrees.map((w) =>
          w.taskId === taskId ? { ...w, lastReportedAt: nowIso } : w,
        ),
      },
      result: undefined,
    }))

    return { report, syncResponse }
  }

  /**
   * DO-029 / R-23: Chỉ trả ghi chú an toàn; loại trừ cứng 100% ghi chú có cảnh báo secret, sensitive, hoặc leader_private.
   */
  async searchPlaybookNotesSafe(query = ''): Promise<McpSafeNoteItem[]> {
    const allNotes = await this.deps.listNotes()
    const runtimeSecrets = this.getRuntimeSecrets()
    const trimmedQuery = query.trim()

    const safeNotes = allNotes.filter((note) => {
      const hasSecretWarnings = Array.isArray(note.secretWarnings) && note.secretWarnings.length > 0
      const flaggedSensitive =
        (note as { sensitive?: boolean }).sensitive === true || note.sensitiveRedacted === true
      const isLeaderPrivate = note.kind === 'leader_private'
      if (hasSecretWarnings || flaggedSensitive || isLeaderPrivate) return false
      // Kiểm tra lại trực tiếp phòng trường hợp ghi chú có secret chưa quét
      if (
        detectSecrets(`${note.title}\n${note.body}`, { runtimeSecrets }).length > 0
      ) {
        return false
      }
      return true
    })

    const matched = trimmedQuery
      ? safeNotes.filter((note) => matchSearchDocument(buildNoteSearchDocument(note), trimmedQuery))
      : safeNotes

    return matched.slice(0, 30).map((note) => ({
      id: note.id,
      title: redactText(note.title, { runtimeSecrets, includeEmailsAndPaths: true }),
      body: redactText(note.body, { runtimeSecrets, includeEmailsAndPaths: true }),
      scope: note.scope,
      kind: note.kind,
      tags: [...(note.tags ?? [])],
      linkedIssueKey: note.linkedIssueKey,
      updatedAt: note.updatedAt,
    }))
  }

  /**
   * DO-039 Anti-Memory Poisoning:
   * Chỉ nhận đề xuất bài học khi PASS đủ 4 cổng + verificationStatus === 'PASS',
   * và chỉ đưa vào hàng đợi `pendingLessons[]` chờ người dùng bấm 1-Click Duyệt.
   */
  async proposeLessonLearned(input: ProposeLessonInput): Promise<McpPendingLesson> {
    const taskId = assertSafeTaskId(input.taskId)
    const commitSha = (input.commitSha ?? '').trim()
    if (!/^[0-9a-fA-F]{7,40}$/.test(commitSha)) {
      throw new ApiError(400, 'LESSON_GATE_REJECTED: commitSha không hợp lệ.')
    }

    if (input.verificationStatus !== 'PASS') {
      throw new ApiError(
        400,
        'LESSON_GATE_REJECTED: Chỉ được đề xuất bài học khi verificationStatus === "PASS".',
        { code: 'LESSON_GATE_REJECTED' },
      )
    }
    if (!input.zeroLeakPassed) {
      throw new ApiError(
        400,
        'LESSON_GATE_REJECTED: Cổng verify:zero-leak chưa PASS; từ chối nạp bài học.',
        { code: 'LESSON_GATE_REJECTED' },
      )
    }
    if (input.buildPassed === false || input.desktopBuildPassed === false) {
      throw new ApiError(
        400,
        'LESSON_GATE_REJECTED: Cổng build / desktop:build chưa PASS; từ chối nạp bài học.',
        { code: 'LESSON_GATE_REJECTED' },
      )
    }
    if (!Number.isInteger(input.testsTotal) || input.testsTotal <= 0 || input.testsPassed < input.testsTotal) {
      throw new ApiError(
        400,
        `LESSON_GATE_REJECTED: Unit tests phải PASS 100% (${input.testsPassed}/${input.testsTotal}) trước khi đề xuất bài học.`,
        { code: 'LESSON_GATE_REJECTED' },
      )
    }

    const runtimeSecrets = this.getRuntimeSecrets()
    const combinedText = `${input.title}\n${input.body}`
    const findings = detectSecrets(combinedText, { runtimeSecrets })
    if (findings.length > 0) {
      throw new ApiError(
        422,
        'LESSON_SECRET_BLOCKED: Nội dung bài học chứa thông tin nhạy cảm/secret; đã từ chối nạp vào hàng đợi.',
        { code: 'LESSON_SECRET_BLOCKED', warnings: findings },
      )
    }

    const sanitized = sanitizeCloudPayload(
      {
        title: input.title.trim(),
        body: input.body.trim(),
      },
      { runtimeSecrets, strictBlockOnResidualSecret: true, sheetCells: false },
    )
    if (sanitized.blocked) {
      throw new ApiError(422, 'LESSON_SECRET_BLOCKED: Phát hiện secret còn sót sau khi lọc.', {
        code: 'LESSON_SECRET_BLOCKED',
      })
    }

    const cleanTags = Array.from(
      new Set(
        (input.tags ?? [])
          .map((t) => t.trim().toLowerCase())
          .filter((t) => t.length > 0 && t.length <= 40),
      ),
    ).slice(0, 12)

    const lesson: McpPendingLesson = {
      id: `lesson-${crypto.randomUUID().slice(0, 12)}`,
      taskId,
      title: sanitized.sanitized.title,
      body: sanitized.sanitized.body,
      tags: cleanTags.length > 0 ? cleanTags : ['lesson-learned', 'mcp'],
      verificationStatus: 'PASS',
      testsPassed: input.testsPassed,
      testsTotal: input.testsTotal,
      zeroLeakPassed: true,
      commitSha,
      proposedAt: new Date(this.deps.now()).toISOString(),
      status: 'pending',
      approvedNoteId: null,
    }

    await this.mutateState((current) => ({
      next: {
        ...current,
        pendingLessons: [lesson, ...current.pendingLessons].slice(0, 100),
      },
      result: undefined,
    }))

    return lesson
  }

  async approvePendingLesson(id: string): Promise<{ lesson: McpPendingLesson; note: NoteView }> {
    const cleanId = id.trim()
    const state = this.getStateSnapshot()
    const target = state.pendingLessons.find((l) => l.id === cleanId)
    if (!target) {
      throw new ApiError(404, `Không tìm thấy bài học chờ duyệt "${cleanId}".`)
    }
    if (target.status === 'approved') {
      throw new ApiError(409, 'Bài học này đã được duyệt lưu vào Sổ tay trước đó.')
    }

    const createdNote = await this.deps.createNote({
      title: target.title,
      body: `${target.body}\n\n---\n_Nguồn: MCP Verified Lesson · Task \`${target.taskId}\` · Commit \`${target.commitSha.slice(0, 8)}\` · Tests ${target.testsPassed}/${target.testsTotal}_`,
      scope: 'playbook',
      kind: 'note',
      category: 'tech',
      tags: target.tags,
      linkedIssueKey: target.taskId,
      maskSecrets: true,
    })

    const updatedLesson = await this.mutateState((current) => {
      let resolved: McpPendingLesson | null = null
      const nextLessons = current.pendingLessons.map((item) => {
        if (item.id !== cleanId) return item
        resolved = {
          ...item,
          status: 'approved' as const,
          approvedNoteId: createdNote.id,
        }
        return resolved
      })
      if (!resolved) throw new ApiError(404, `Không tìm thấy bài học "${cleanId}".`)
      return {
        next: { ...current, pendingLessons: nextLessons },
        result: resolved,
      }
    })

    return { lesson: updatedLesson, note: createdNote }
  }

  async dismissPendingLesson(id: string): Promise<McpPendingLesson> {
    const cleanId = id.trim()
    return this.mutateState((current) => {
      let updated: McpPendingLesson | null = null
      const nextLessons = current.pendingLessons.map((item) => {
        if (item.id !== cleanId) return item
        updated = { ...item, status: 'dismissed' as const }
        return updated
      })
      if (!updated) throw new ApiError(404, `Không tìm thấy bài học "${cleanId}".`)
      return {
        next: { ...current, pendingLessons: nextLessons },
        result: updated,
      }
    })
  }

  // ==================== Scheduler (DO-030) ====================

  async createSchedule(input: { taskId: string; scheduledAt?: string }): Promise<McpScheduleEntry> {
    const taskId = assertSafeTaskId(input.taskId)
    const scheduledAtRaw = (input.scheduledAt ?? '').trim() || new Date(this.deps.now()).toISOString()
    if (Number.isNaN(Date.parse(scheduledAtRaw))) {
      throw new ApiError(400, 'scheduledAt phải là thời gian ISO hợp lệ.')
    }

    const entry: McpScheduleEntry = {
      id: `sched-${crypto.randomUUID().slice(0, 12)}`,
      taskId,
      scheduledAt: new Date(Date.parse(scheduledAtRaw)).toISOString(),
      enabled: true,
      status: 'scheduled',
      missingFields: [],
      lastRunAt: null,
      worktreePath: null,
      branchName: null,
      message: 'Đang chờ đến khung giờ chuẩn bị.',
      createdAt: new Date(this.deps.now()).toISOString(),
    }

    await this.mutateState((current) => ({
      next: {
        ...current,
        schedules: [entry, ...current.schedules].slice(0, 100),
      },
      result: undefined,
    }))

    return entry
  }

  async deleteSchedule(id: string): Promise<{ ok: true }> {
    const cleanId = id.trim()
    await this.mutateState((current) => ({
      next: {
        ...current,
        schedules: current.schedules.filter((s) => s.id !== cleanId),
      },
      result: undefined,
    }))
    return { ok: true }
  }

  async runScheduleById(id: string): Promise<McpScheduleEntry> {
    const cleanId = id.trim()
    const state = this.getStateSnapshot()
    const target = state.schedules.find((s) => s.id === cleanId)
    if (!target) {
      throw new ApiError(404, `Không tìm thấy lịch hẹn "${cleanId}".`)
    }
    return this.executeScheduleEntry(target)
  }

  private async executeScheduleEntry(entry: McpScheduleEntry): Promise<McpScheduleEntry> {
    const nowIso = new Date(this.deps.now()).toISOString()
    const binding = this.deps.getBinding()

    try {
      if (binding.provider === 'google_workspace') {
        try {
          await this.deps.pullGoogleSpec(entry.taskId)
        } catch {
          // Tiếp tục kiểm DoR từ cache/spec hiện có nếu offline hoặc chưa bật Bridge
        }
      }

      const prepared = await this.prepareWorktreeForTask({ taskId: entry.taskId })

      const updated: McpScheduleEntry = {
        ...entry,
        status: 'ready_for_dispatch',
        missingFields: [],
        lastRunAt: nowIso,
        worktreePath: prepared.worktreePath,
        branchName: prepared.branchName,
        message:
          prepared.dispatchMode === 'auto_safe_ready'
            ? `Ready for Dispatch (auto-safe · 4/4 DoR) tại ${prepared.branchName}`
            : `Ready for 1-Click Dispatch (supervised · 4/4 DoR) tại ${prepared.branchName}`,
      }

      await this.mutateState((current) => ({
        next: {
          ...current,
          schedules: current.schedules.map((s) => (s.id === entry.id ? updated : s)),
        },
        result: undefined,
      }))

      this.deps.publishEvent('pipeline:artifact-ready', {
        source: 'mcp_scheduler',
        taskId: entry.taskId,
        scheduleId: entry.id,
        status: 'ready_for_dispatch',
        branchName: prepared.branchName,
        worktreePath: prepared.worktreePath,
        dispatchMode: prepared.dispatchMode,
      })

      return updated
    } catch (err) {
      const apiErr = err instanceof ApiError ? err : null
      const detail = apiErr?.detail as { code?: string; missingFields?: string[] } | undefined
      const isDorBlocked =
        detail?.code === 'DOR_GATE_FAILED' ||
        (apiErr?.message ?? '').includes('DOR_GATE_FAILED')

      const updated: McpScheduleEntry = {
        ...entry,
        status: isDorBlocked ? 'dor_blocked' : 'error',
        missingFields: Array.isArray(detail?.missingFields) ? detail!.missingFields : [],
        lastRunAt: nowIso,
        message: err instanceof Error ? err.message : String(err),
      }

      await this.mutateState((current) => ({
        next: {
          ...current,
          schedules: current.schedules.map((s) => (s.id === entry.id ? updated : s)),
        },
        result: undefined,
      }))

      return updated
    }
  }

  async runSchedulerTick(nowOverrideMs?: number): Promise<McpScheduleEntry[]> {
    if (this.ticking) return []
    this.ticking = true
    try {
      const state = this.getStateSnapshot()
      if (!state.enabled) return []
      const nowMs = nowOverrideMs ?? this.deps.now()
      const due = state.schedules.filter(
        (s) => s.enabled && s.status === 'scheduled' && Date.parse(s.scheduledAt) <= nowMs,
      )
      const results: McpScheduleEntry[] = []
      for (const item of due) {
        results.push(await this.executeScheduleEntry(item))
      }
      return results
    } finally {
      this.ticking = false
    }
  }

  startScheduler(intervalMs = SCHEDULER_TICK_MS): void {
    if (this.schedulerTimer) return
    if (process.env.DEV_ORCHESTRATOR_DEMO_MODE === 'true') return
    this.schedulerTimer = setInterval(() => {
      void this.runSchedulerTick()
    }, intervalMs)
    if (typeof this.schedulerTimer.unref === 'function') {
      this.schedulerTimer.unref()
    }
  }

  stopScheduler(): void {
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer)
      this.schedulerTimer = null
    }
  }

  buildClientConfigSnippet(): {
    entryPath: string
    command: string
    args: string[]
    env: Record<string, string>
    mcpServersJson: string
  } {
    const cfg = getConfig()
    const packagedResourcesPath = (process as { resourcesPath?: string }).resourcesPath
    const candidates = [
      packagedResourcesPath ? path.join(packagedResourcesPath, 'mcp', 'mcp-server.cjs') : null,
      path.resolve(__dirname, '..', 'mcp', 'mcp-server.cjs'),
      path.join(cfg.rootDir, 'desktop', 'resources', 'mcp', 'mcp-server.cjs'),
      path.join(cfg.rootDir, 'server', 'dist', 'mcp', 'stdio-server.js'),
    ].filter((item): item is string => Boolean(item))
    const entryPath =
      candidates.find((candidate) => fs.existsSync(candidate)) ??
      path.join(cfg.rootDir, 'server', 'dist', 'mcp', 'stdio-server.js')
    const port = cfg.port || 3456
    const snippetObj = {
      mcpServers: {
        'dev-orchestrator': {
          command: 'node',
          args: [entryPath],
          env: {
            DEV_ORCHESTRATOR_URL: `http://127.0.0.1:${port}`,
          },
        },
      },
    }
    return {
      entryPath,
      command: 'node',
      args: [entryPath],
      env: {
        DEV_ORCHESTRATOR_URL: `http://127.0.0.1:${port}`,
      },
      mcpServersJson: `${JSON.stringify(snippetObj, null, 2)}\n`,
    }
  }
}

export const mcpOrchestratorService = new McpOrchestratorService()
