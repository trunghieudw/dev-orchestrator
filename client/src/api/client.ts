import type {
  ActivityReport,
  ApiEnvironment,
  ApiTestCase,
  ApiTestLastRun,
  AppAboutInfo,
  AssigneeTarget,
  AuditRange,
  AuthMeta,
  BatchPackResult,
  BreakdownSyncState,
  BuildSubtasksExecutionResult,
  BuildSubtasksPreviewResponse,
  BulkCreateSubtasksResult,
  BulkSubtaskItemPayload,
  CherryPickDevResult,
  ConflictCheckResponse,
  CreateBackportMrResult,
  CreateDualMrsResult,
  CreateGitLabMrResult,
  DailyConfig,
  DailyHistoryRun,
  DailyPlan,
  DailyReportConfig,
  DailyReportDraft,
  DeferRemindersResult,
  DependencyCheckResult,
  DevNote,
  DiagnosticsResponse,
  GoogleBacklogResponse,
  GoogleBridgeConfigPatch,
  GoogleBridgeConfigView,
  GoogleOAuthStatus,
  OriginKind,
  PipelineRadarResponse,
  PipelineSummaryResponse,
  PipelineTaskRow,
  PreUndraftAuditResult,
  PullGoogleSpecResult,
  ReplaceStagingMrResult,
  StagingConflictBranchResult,
  SyncGoogleResultDryRunResponse,
  SyncGoogleResultExecuteResponse,
  WorkspaceProviderBinding,
  WorkspaceProviderKind,
  McpOrchestratorState,
  McpOrchestratorConfigPatch,
  McpReadyTasksResponse,
  McpManagedWorktreeRecord,
  McpInspectedWorktree,
  PrepareMcpWorktreeResponse,
  McpPendingLesson,
  McpScheduleEntry,
  McpClientConfigSnippet,
  UndraftStagingMrResult,
  DirectHandoffResult,
  EffectiveStgFreezeState,
  FollowupRootCauseResult,
  GitLabMergeRequestInspection,
  GitLabResolvedProject,
  GitLabRevertResult,
  GitLabStatusResponse,
  GitResponse,
  HealthResponse,
  HotfixMandatoryMeta,
  HotfixOverviewResponse,
  HotfixSeverity,
  HttpMethod,
  JiraNotificationsListResponse,
  JiraSyncConfig,
  JiraSyncConfigPatch,
  JiraSyncStatus,
  JiraSyncTriggerResult,
  KeyValueEntry,
  JwtMeta,
  LeaderActionResult,
  LeaderBoardFilter,
  LeaderBoardResponse,
  LeaderCapabilities,
  LeaderDispatchBody,
  LeaderJiraUser,
  LeaderLogworkComplianceResponse,
  LeaderModeConfig,
  LeaderPriorityOption,
  LeaderQuickActionBody,
  LeaderStandupDigestMode,
  LeaderStandupDigestResponse,
  LogWorkBody,
  LogWorkResult,
  AbortGitOperationResult,
  ConflictBranchResult,
  GuardedBranchResult,
  ManifestChecklist,
  ManifestServiceImpact,
  MergeExistingSubtasksPreviewResponse,
  MergeExistingSubtasksResult,
  MorningReportResponse,
  NoteAttachmentUploadResult,
  NoteCategory,
  NotePatch,
  PackResult,
  PickAndStartResult,
  PostMortemPlaybookResult,
  PreStagingGateResult,
  ProdDeployPackResult,
  PromoteStagingResult,
  PromptProfile,
  QaHandoffReport,
  RebuildTaskGraphResponse,
  RebuildV2Result,
  RelatedTasksResponse,
  ReleaseManifestProdPatch,
  ReleaseManifestRecord,
  ReleaseReadinessResponse,
  RepoRuntimeConfig,
  RepoRuntimeDetectionResult,
  RepoTagScanResult,
  RollbackRunbookResult,
  SaveBreakdownPromptResult,
  SchedulerStatus,
  SetupRepoConfig,
  SetupRepoValidation,
  SetupStatus,
  SetupTestConfluenceResult,
  SetupTestGitLabResult,
  SetupTestJiraResult,
  ShutdownCompleteResult,
  ShutdownStatus,
  ShutdownStopTimersResult,
  StagingCommitAuditResult,
  TaskWorkflowState,
  ThreeWayBackportInspection,
  WorkflowActionDryRunPreview,
  WorkflowActionExecutionResult,
  WorkflowExecutionActionKind,
  WorkflowPolicy,
  WorkflowPolicyInput,
  SprintReport,
  StandupSummary,
  SubtaskCreateMeta,
  SwaggerDiscoveryResponse,
  TaskApiSuite,
  VerificationReportSummary,
  HandoverFileResponse,
  TaskAuditDetail,
  TaskAuditSummary,
  TaskCommitsResponse,
  TaskContext,
  TaskSummary,
  TimerView,
  UpdateWorklogBody,
  WipRestoreResult,
  WipSnapshot,
  WipSnapshotListResponse,
  WorklogAuthor,
  WorklogEntry,
  WorklogReport,
  WorklogView,
} from '../types'

export class ApiClientError extends Error {
  status: number
  detail: unknown

  constructor(message: string, status: number, detail: unknown) {
    super(message)
    this.name = 'ApiClientError'
    this.status = status
    this.detail = detail
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  })
  const data = (await response.json().catch(() => ({}))) as { error?: string; detail?: unknown; status?: number }
  if (!response.ok) {
    throw new ApiClientError(data.error || response.statusText || 'Lỗi API', data.status || response.status, data.detail ?? null)
  }
  return data as T
}

export function getHealth(): Promise<HealthResponse> {
  return request('/api/health')
}

export function getAboutInfo(): Promise<AppAboutInfo> {
  return request('/api/about')
}

export function getDiagnosticsBundle(): Promise<DiagnosticsResponse> {
  return request('/api/diagnostics')
}

export function getMyTasks(query?: { key?: string; q?: string }): Promise<{ issues: TaskSummary[]; total: number; jql: string }> {
  const params = new URLSearchParams()
  if (query?.key) params.set('key', query.key)
  if (query?.q) params.set('q', query.q)
  const qs = params.toString()
  const suffix = qs ? `?${qs}` : ''
  return request(`/api/jira/my-tasks${suffix}`)
}

export function getTaskContext(key: string): Promise<TaskContext> {
  return request(`/api/jira/tasks/${encodeURIComponent(key)}/context`)
}

export function getSubtaskCreateMeta(key: string): Promise<SubtaskCreateMeta> {
  return request(`/api/jira/tasks/${encodeURIComponent(key)}/subtask-meta`)
}

export function createBulkSubtasks(
  parentKey: string,
  body: {
    issueTypeId?: string | null
    inheritComponents?: boolean
    inheritPriority?: boolean
    items: BulkSubtaskItemPayload[]
  },
): Promise<BulkCreateSubtasksResult> {
  return request(`/api/jira/tasks/${encodeURIComponent(parentKey)}/subtasks/bulk`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function previewMergeExistingSubtasks(
  parentKey: string,
  keys: string[],
): Promise<MergeExistingSubtasksPreviewResponse> {
  return request(`/api/jira/tasks/${encodeURIComponent(parentKey)}/subtasks/merge-preview`, {
    method: 'POST',
    body: JSON.stringify({ keys }),
  })
}

export function executeMergeExistingSubtasks(
  parentKey: string,
  body: {
    targetMode: 'existing' | 'new'
    targetKey?: string | null
    sourceKeys: string[]
    mergedSummary: string
    mergedDescription?: string
    mergedOriginalEstimate?: string | null
    issueTypeId?: string | null
    components?: string[]
    priority?: string | null
    labels?: string[]
    assignee?: AssigneeTarget | null
    closeSources?: boolean
    sourceTransitions?: Record<string, string>
    addCommentToSources?: boolean
    linkSources?: boolean
  },
): Promise<MergeExistingSubtasksResult> {
  return request(`/api/jira/tasks/${encodeURIComponent(parentKey)}/subtasks/merge`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function saveBreakdownPromptFile(body: {
  folderKey: string
  issueKey?: string
  promptMarkdown: string
}): Promise<SaveBreakdownPromptResult> {
  return request('/api/task-pack/save-breakdown-prompt', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function getBreakdownSyncState(query: {
  folderKey: string
  issueKey?: string
}): Promise<BreakdownSyncState> {
  const params = new URLSearchParams({ folderKey: query.folderKey })
  if (query.issueKey) params.set('issueKey', query.issueKey)
  return request(`/api/task-pack/breakdown-sync?${params.toString()}`)
}

export function markBreakdownSyncApplied(body: {
  folderKey: string
  issueKey?: string
  contentHash: string
  createdKeys: string[]
}): Promise<{ ok: true; folderKey: string; issueKey: string; contentHash: string; appliedAt: string; createdKeys: string[] }> {
  return request('/api/task-pack/breakdown-sync/applied', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function previewConfluence(url: string): Promise<{ pageId: string; title: string; markdown: string; url: string }> {
  return request('/api/confluence/preview', { method: 'POST', body: JSON.stringify({ url }) })
}

export type GenerateBody = {
  issue: {
    key: string
    summary: string
    url?: string
    issueType?: string
    status?: string
    estimate?: string | null
    descriptionMarkdown?: string
    components?: string[]
    labels?: string[]
    jiraLinks?: Array<{ type: string; key: string }>
  }
  parent?: GenerateBody['issue'] | null
  includedSubtasks?: Array<GenerateBody['issue']>
  folderKey: string
  confluenceDocs: Array<{ url: string; title?: string; markdown?: string; selected?: boolean }>
  figmaUrls: string[]
  selectedRepos: Array<{ repoId: string; branchName: string; commitPrefix: string; baseBranch?: string }>
  extraNotes?: string
  pastedImages?: Array<{ filename: string; caption?: string; dataBase64?: string }>
  jiraAttachments?: Array<{ id: string; filename: string; selected?: boolean }>
  specMarkdown?: string
  dryRun?: boolean
  promptProfile?: PromptProfile
  acceptanceCriteria?: string[]
  relatedFolderKeys?: string[]
  includeParentDossier?: boolean
}

export function generateTaskPack(body: GenerateBody): Promise<PackResult> {
  return request('/api/task-pack/generate', { method: 'POST', body: JSON.stringify(body) })
}

export type BatchGenerateBody = {
  parentIssue: GenerateBody['issue']
  subtasks: Array<GenerateBody['issue']>
  confluenceDocs: GenerateBody['confluenceDocs']
  figmaUrls: string[]
  selectedRepos: Array<{
    repoId: string
    baseBranch?: string
    useSharedParentBranch?: boolean
    sharedBranchName?: string
    branchType?: 'feature' | 'bugfix' | 'hotfix'
  }>
  extraNotes?: string
  promptProfile?: PromptProfile
  acceptanceCriteria?: string[]
  relatedFolderKeys?: string[]
  includeParentDossier?: boolean
}

export function generateBatchTaskPacks(body: BatchGenerateBody): Promise<BatchPackResult> {
  return request('/api/task-pack/generate-batch', { method: 'POST', body: JSON.stringify(body) })
}

export function getTaskPackVerificationReport(folderKey: string): Promise<VerificationReportSummary> {
  const params = new URLSearchParams({ folderKey })
  return request(`/api/task-pack/verification-report?${params.toString()}`)
}

export function getRelatedAiTasks(query: {
  issueKey: string
  parentKey?: string | null
  folderKey?: string
  summary?: string
  components?: string[]
  labels?: string[]
}): Promise<RelatedTasksResponse> {
  const params = new URLSearchParams({ issueKey: query.issueKey })
  if (query.parentKey) params.set('parentKey', query.parentKey)
  if (query.folderKey) params.set('folderKey', query.folderKey)
  if (query.summary) params.set('summary', query.summary)
  if (query.components?.length) params.set('components', query.components.join(','))
  if (query.labels?.length) params.set('labels', query.labels.join(','))
  return request(`/api/task-pack/related?${params.toString()}`)
}

export function rebuildTaskGraph(): Promise<RebuildTaskGraphResponse> {
  return request('/api/task-pack/knowledge/rebuild', { method: 'POST' })
}

export function getTaskHandover(folderKey: string): Promise<HandoverFileResponse> {
  const params = new URLSearchParams({ folderKey })
  return request(`/api/task-pack/handover?${params.toString()}`)
}

export function appendNoteToTaskPack(body: {
  folderKey: string
  targetFile?: 'spec.md' | 'kickoff-prompt.md'
  title: string
  body?: string
}): Promise<import('../types').AppendNoteToTaskPackResult> {
  return request('/api/task-pack/append-note', { method: 'POST', body: JSON.stringify(body) })
}

export function createBranches(
  items: Array<{ repoId: string; branchName: string; allowDirty?: boolean; baseBranch?: string }>,
): Promise<GitResponse> {
  return request('/api/git/create-branches', { method: 'POST', body: JSON.stringify({ items }) })
}

export function getWorklogView(key: string): Promise<WorklogView> {
  return request(`/api/jira/tasks/${encodeURIComponent(key)}/worklogs`)
}

export function createWorklog(key: string, body: LogWorkBody): Promise<LogWorkResult> {
  return request(`/api/jira/tasks/${encodeURIComponent(key)}/worklogs`, { method: 'POST', body: JSON.stringify(body) })
}

export function updateWorklog(key: string, worklogId: string, body: UpdateWorklogBody): Promise<{ worklog: WorklogEntry }> {
  return request(`/api/jira/tasks/${encodeURIComponent(key)}/worklogs/${encodeURIComponent(worklogId)}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })
}

export function deleteWorklog(key: string, worklogId: string): Promise<{ ok: boolean }> {
  return request(`/api/jira/tasks/${encodeURIComponent(key)}/worklogs/${encodeURIComponent(worklogId)}`, { method: 'DELETE' })
}

export function searchAssignableUsers(key: string, query: string): Promise<{ users: WorklogAuthor[] }> {
  const qs = query.trim() ? `?q=${encodeURIComponent(query.trim())}` : ''
  return request(`/api/jira/tasks/${encodeURIComponent(key)}/assignable-users${qs}`)
}

export function getTaskCommits(key: string): Promise<TaskCommitsResponse> {
  return request(`/api/git/tasks/${encodeURIComponent(key)}/commits`)
}

export function getTimers(): Promise<{ timers: TimerView[] }> {
  return request('/api/timers')
}

export function postTimer(key: string, action: 'start' | 'pause' | 'reset'): Promise<TimerView> {
  return request(`/api/timers/${encodeURIComponent(key)}/${action}`, { method: 'POST', body: JSON.stringify({}) })
}

export function getDailyPlan(date: string): Promise<DailyPlan> {
  return request(`/api/daily-logwork/plan?date=${encodeURIComponent(date)}`)
}

export function submitDailyLogwork(body: {
  date: string
  allowOverTarget: boolean
  entries: Array<{
    issueKey: string
    timeSpent: string
    started: string
    comment: string
    adjustEstimate: 'auto' | 'leave' | 'new'
    newEstimate?: string
    enabled: boolean
    sourceNoteId?: string
    autoEstimateIfMissing?: boolean
    autoHandoff?: boolean
  }>
}): Promise<DailyHistoryRun> {
  return request('/api/daily-logwork/submit', { method: 'POST', body: JSON.stringify(body) })
}

export function undoDailyBatch(runId: string): Promise<DailyHistoryRun> {
  return request(`/api/daily-logwork/undo/${encodeURIComponent(runId)}`, { method: 'POST', body: JSON.stringify({}) })
}

export function getDailyConfig(): Promise<DailyConfig> {
  return request('/api/daily-logwork/config')
}

export function putDailyConfig(body: DailyConfig): Promise<DailyConfig> {
  return request('/api/daily-logwork/config', { method: 'PUT', body: JSON.stringify(body) })
}

export function getDailyHistory(): Promise<{ runs: DailyHistoryRun[] }> {
  return request('/api/daily-logwork/history')
}

export function getSchedulerStatus(): Promise<SchedulerStatus> {
  return request('/api/daily-logwork/scheduler-status')
}

export function listNotes(query: {
  category?: NoteCategory
  status?: 'todo' | 'in_progress' | 'done' | 'skipped'
  scope?: 'daybook' | 'task' | 'playbook'
  kind?: 'note' | 'breadcrumb' | 'debug_recipe' | 'leader_private'
  tag?: string
  member?: string
  pinned?: boolean
  linkedIssueKey?: string
  q?: string
  includeClosed?: boolean
  includeArchived?: boolean
  archived?: boolean
} = {}): Promise<{ notes: DevNote[]; today: string }> {
  const params = new URLSearchParams()
  if (query.category) params.set('category', query.category)
  if (query.status) params.set('status', query.status)
  if (query.scope) params.set('scope', query.scope)
  if (query.kind) params.set('kind', query.kind)
  if (query.tag) params.set('tag', query.tag)
  if (query.member) params.set('member', query.member)
  if (query.pinned != null) params.set('pinned', query.pinned ? 'true' : 'false')
  if (query.linkedIssueKey) params.set('linkedIssueKey', query.linkedIssueKey)
  if (query.q) params.set('q', query.q)
  if (query.includeClosed) params.set('includeClosed', 'true')
  if (query.includeArchived) params.set('includeArchived', 'true')
  if (query.archived != null) params.set('archived', query.archived ? 'true' : 'false')
  const qs = params.toString()
  return request(`/api/notes${qs ? `?${qs}` : ''}`)
}

export function createNote(body: {
  rawInput?: string
  raw?: string
  title?: string
  body?: string
  category?: NoteCategory
  scope?: 'daybook' | 'task' | 'playbook'
  kind?: 'note' | 'breadcrumb' | 'debug_recipe' | 'leader_private'
  linkedIssueKey?: string | null
  targetMemberUsername?: string | null
  tags?: string[]
  pinned?: boolean
  remindAt?: string | null
  targetDate?: string | null
  checklist?: Array<{ id?: string; text: string; done?: boolean }>
  gitContext?: import('../types').NoteGitContext | null
  debugRecipe?: import('../types').NoteDebugRecipe | null
  maskSecrets?: boolean
}): Promise<DevNote> {
  return request('/api/notes', { method: 'POST', body: JSON.stringify(body) })
}

export function promoteNote(body: {
  id: string
  scope: 'daybook' | 'task' | 'playbook'
  linkedIssueKey?: string | null
  category?: NoteCategory
  pinned?: boolean
  archived?: boolean
}): Promise<DevNote> {
  return request('/api/notes/promote', { method: 'POST', body: JSON.stringify(body) })
}

export function createDebugRecipeNote(body: {
  taskKey?: string | null
  scope?: 'daybook' | 'task' | 'playbook'
  title?: string
  method: string
  url: string
  environmentName?: string | null
  status?: number | null
  durationMs?: number | null
  headers?: Array<{ key: string; value: string; enabled?: boolean }>
  queryParams?: Array<{ key: string; value: string; enabled?: boolean }>
  body?: string
  responseBody?: string
  curl?: string
  tags?: string[]
}): Promise<DevNote> {
  return request('/api/notes/from-api-test', { method: 'POST', body: JSON.stringify(body) })
}

export function patchNote(id: string, body: NotePatch): Promise<DevNote> {
  return request(`/api/notes/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) })
}

export function deleteNote(id: string): Promise<{ ok: boolean }> {
  return request(`/api/notes/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function postNoteTimer(id: string, action: 'start' | 'pause' | 'reset'): Promise<DevNote> {
  return request(`/api/notes/${encodeURIComponent(id)}/timer/${action}`, { method: 'POST', body: JSON.stringify({}) })
}

export function getStandup(date: string): Promise<StandupSummary> {
  return request(`/api/notes/standup-summary?date=${encodeURIComponent(date)}`)
}

export function ackNoteReminder(id: string): Promise<DevNote> {
  return request(`/api/notes/${encodeURIComponent(id)}/ack-reminder`, { method: 'POST', body: JSON.stringify({}) })
}

export function snoozeNoteReminder(id: string, minutes: number): Promise<DevNote> {
  return request(`/api/notes/${encodeURIComponent(id)}/snooze`, { method: 'POST', body: JSON.stringify({ minutes }) })
}

export function reorderNotes(orderedIds: string[]): Promise<{ notes: DevNote[]; today: string }> {
  return request('/api/notes/reorder', { method: 'POST', body: JSON.stringify({ orderedIds }) })
}

export function clearDoneNotes(): Promise<{ clearedCount: number }> {
  return request('/api/notes/clear-done', { method: 'POST', body: JSON.stringify({}) })
}

export function queueNoteWorklog(id: string, issueKey?: string | null): Promise<{ note: DevNote; issueKey: string }> {
  return request(`/api/notes/${encodeURIComponent(id)}/queue-worklog`, {
    method: 'POST',
    body: JSON.stringify(issueKey ? { issueKey } : {}),
  })
}

export function createCheckpointNote(body: {
  title: string
  body?: string
  linkedIssueKey?: string | null
}): Promise<DevNote> {
  return request('/api/notes/checkpoint', { method: 'POST', body: JSON.stringify(body) })
}

export function uploadNoteAttachment(body: {
  noteId?: string | null
  mimeType?: string
  dataBase64: string
  alt?: string
}): Promise<NoteAttachmentUploadResult> {
  return request('/api/notes/attachments', { method: 'POST', body: JSON.stringify(body) })
}

export function deferNoteReminders(): Promise<DeferRemindersResult> {
  return request('/api/notes/defer-reminders', { method: 'POST', body: JSON.stringify({}) })
}

export function getWorklogReport(query: { date?: string; from?: string; to?: string } = {}): Promise<WorklogReport> {
  const params = new URLSearchParams()
  if (query.date) params.set('date', query.date)
  if (query.from) params.set('from', query.from)
  if (query.to) params.set('to', query.to)
  const qs = params.toString()
  return request(`/api/reports/worklogs${qs ? `?${qs}` : ''}`)
}

export function getSprintReport(): Promise<SprintReport> {
  return request('/api/reports/sprint')
}

export function getActivityReport(refresh = false): Promise<ActivityReport> {
  return request(`/api/reports/activity${refresh ? '?refresh=1' : ''}`)
}

export function getDailyReport(query: { date?: string; previousDate?: string } = {}): Promise<MorningReportResponse> {
  const params = new URLSearchParams()
  if (query.date) params.set('date', query.date)
  if (query.previousDate) params.set('previousDate', query.previousDate)
  const qs = params.toString()
  return request(`/api/daily-report${qs ? `?${qs}` : ''}`)
}

export function saveDailyReportConfig(body: DailyReportConfig): Promise<DailyReportConfig> {
  return request('/api/daily-report/config', { method: 'PUT', body: JSON.stringify(body) })
}

export function saveDailyReportDraft(body: DailyReportDraft): Promise<DailyReportDraft> {
  return request('/api/daily-report/draft', { method: 'PUT', body: JSON.stringify(body) })
}

export function pickAndStartDailyReportIssue(
  key: string,
  transitionId?: string,
): Promise<PickAndStartResult> {
  return request(`/api/daily-report/pick-and-start/${encodeURIComponent(key)}`, {
    method: 'POST',
    body: JSON.stringify(transitionId ? { transitionId } : {}),
  })
}

export function getTaskQaHandoff(
  key: string,
  summary = '',
  options: { includeApiSnippets?: boolean } = {},
): Promise<QaHandoffReport> {
  const params = new URLSearchParams()
  if (summary.trim()) params.set('summary', summary.trim())
  if (options.includeApiSnippets) params.set('includeApiSnippets', 'true')
  const qs = params.toString() ? `?${params.toString()}` : ''
  return request(`/api/git/tasks/${encodeURIComponent(key)}/qa-handoff${qs}`)
}

export function postTaskDirectHandoff(
  key: string,
  body: {
    commentBody?: string
    transitionId?: string
    autoTransition?: boolean
    assignToReporter?: boolean
    assignee?: AssigneeTarget
  },
): Promise<DirectHandoffResult> {
  return request(`/api/jira/tasks/${encodeURIComponent(key)}/handoff`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function getShutdownStatus(): Promise<ShutdownStatus> {
  return request('/api/shutdown/status')
}

export function stopShutdownTimers(): Promise<ShutdownStopTimersResult> {
  return request('/api/shutdown/stop-timers', { method: 'POST', body: JSON.stringify({}) })
}

export function deferShutdownReminders(): Promise<DeferRemindersResult> {
  return request('/api/shutdown/defer-reminders', { method: 'POST', body: JSON.stringify({}) })
}

export function completeShutdown(body: {
  nextMorningTitle?: string
  nextMorningBody?: string
  linkedIssueKey?: string | null
  stopRunningTimers?: boolean
}): Promise<ShutdownCompleteResult> {
  return request('/api/shutdown/complete', { method: 'POST', body: JSON.stringify(body) })
}

export function listWipSnapshots(): Promise<WipSnapshotListResponse> {
  return request('/api/wip-snapshots')
}

export function saveWipSnapshot(body: {
  taskKey?: string | null
  label?: string
  checkpoint: string
  repoIds?: string[]
  includeUntracked?: boolean
}): Promise<WipSnapshot> {
  return request('/api/wip-snapshots', { method: 'POST', body: JSON.stringify(body) })
}

export function restoreWipSnapshot(id: string): Promise<WipRestoreResult> {
  return request(`/api/wip-snapshots/${encodeURIComponent(id)}/restore`, {
    method: 'POST',
    body: JSON.stringify({}),
  })
}

export function deleteWipSnapshot(id: string): Promise<{ ok: boolean }> {
  return request(`/api/wip-snapshots/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function checkGitConflicts(
  body: { repoIds?: string[]; fetch?: boolean; targetBranch?: string } = {},
): Promise<ConflictCheckResponse> {
  return request('/api/git/check-conflicts', { method: 'POST', body: JSON.stringify(body) })
}

export function getLastGitConflicts(): Promise<ConflictCheckResponse> {
  return request('/api/git/conflicts/last')
}

export function getApiEnvironments(): Promise<{ environments: ApiEnvironment[]; postmanSyncConfigured: boolean }> {
  return request('/api/api-test/environments')
}

export function saveApiEnvironments(environments: ApiEnvironment[]): Promise<{ environments: ApiEnvironment[] }> {
  return request('/api/api-test/environments', {
    method: 'PUT',
    body: JSON.stringify({ environments }),
  })
}

export function fetchApiEnvironmentToken(envId: string): Promise<{
  ok: true
  environment: ApiEnvironment
  tokenPreview: string
  durationMs: number
  rotated?: boolean
  jwtMeta?: JwtMeta
}> {
  return request(`/api/api-test/environments/${encodeURIComponent(envId)}/fetch-token`, {
    method: 'POST',
    body: JSON.stringify({}),
  })
}

export function patchApiEnvironmentVariables(
  envId: string,
  variables: Record<string, string | null>,
): Promise<{ environment: ApiEnvironment; environments: ApiEnvironment[] }> {
  return request(`/api/api-test/environments/${encodeURIComponent(envId)}/variables`, {
    method: 'PATCH',
    body: JSON.stringify({ variables }),
  })
}

export function getTaskApiSuite(key: string): Promise<TaskApiSuite> {
  return request(`/api/api-test/tasks/${encodeURIComponent(key)}`)
}

export function saveTaskApiSuite(
  key: string,
  body: { postmanUrl?: string; cases?: ApiTestCase[] },
): Promise<TaskApiSuite> {
  return request(`/api/api-test/tasks/${encodeURIComponent(key)}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  })
}

export function discoverTaskSwagger(
  key: string,
  body: { envId?: string; swaggerUrl?: string; includeAll?: boolean; search?: string; mergeIntoSuite?: boolean } = {},
): Promise<SwaggerDiscoveryResponse> {
  return request(`/api/api-test/tasks/${encodeURIComponent(key)}/discover`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function importCurlToTask(key: string, curl: string): Promise<{ added: ApiTestCase; suite: TaskApiSuite }> {
  return request(`/api/api-test/tasks/${encodeURIComponent(key)}/import-curl`, {
    method: 'POST',
    body: JSON.stringify({ curl }),
  })
}

export function importPostmanToTask(
  key: string,
  collection: unknown,
): Promise<{ importedCount: number; suite: TaskApiSuite }> {
  return request(`/api/api-test/tasks/${encodeURIComponent(key)}/import-postman`, {
    method: 'POST',
    body: JSON.stringify({ collection }),
  })
}

export function exportTaskPostman(
  key: string,
  body: { folderKey?: string; summary?: string } = {},
): Promise<{ path: string; filename: string; collection: unknown; suite: TaskApiSuite }> {
  return request(`/api/api-test/tasks/${encodeURIComponent(key)}/export-postman`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function syncTaskPostmanCloud(
  key: string,
  body: { summary?: string } = {},
): Promise<{ postmanUrl: string; collectionUid: string; suite: TaskApiSuite }> {
  return request(`/api/api-test/tasks/${encodeURIComponent(key)}/sync-postman`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function executeApiTest(body: {
  taskKey?: string
  caseId?: string
  environmentId: string
  method: HttpMethod
  url: string
  headers: KeyValueEntry[]
  queryParams: KeyValueEntry[]
  body: string
  taskVariables?: Record<string, string>
}): Promise<{
  run: ApiTestLastRun
  suite?: TaskApiSuite
  environment?: ApiEnvironment
  authMeta?: AuthMeta
  unresolvedVariables?: string[]
}> {
  return request('/api/api-test/execute', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function getDoneTasksAudit(
  range: AuditRange = '7d',
  q = '',
): Promise<{ range: AuditRange; total: number; items: TaskAuditSummary[] }> {
  const params = new URLSearchParams({ range })
  if (q.trim()) params.set('q', q.trim())
  return request(`/api/task-audit/done?${params.toString()}`)
}

export function getTaskAuditDetail(key: string): Promise<TaskAuditDetail> {
  return request(`/api/task-audit/${encodeURIComponent(key)}`)
}

export function verifyTaskStaging(key: string): Promise<TaskAuditDetail> {
  return request(`/api/task-audit/${encodeURIComponent(key)}/verify-staging`, {
    method: 'POST',
    body: JSON.stringify({}),
  })
}

export function cleanupTaskLocalBranch(
  key: string,
  body: { repoId: string; branchName: string },
): Promise<{ ok: true; message: string; audit: TaskAuditDetail }> {
  return request(`/api/task-audit/${encodeURIComponent(key)}/cleanup-branch`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function getSetupStatus(): Promise<SetupStatus> {
  return request('/api/setup/status')
}

export function testJiraSetup(body: {
  baseUrl?: string
  pat?: string
  allowSelfSignedSsl?: boolean
}): Promise<SetupTestJiraResult> {
  return request('/api/setup/test-jira', { method: 'POST', body: JSON.stringify(body) })
}

export function testConfluenceSetup(body: {
  baseUrl?: string
  pat?: string
  allowSelfSignedSsl?: boolean
}): Promise<SetupTestConfluenceResult> {
  return request('/api/setup/test-confluence', { method: 'POST', body: JSON.stringify(body) })
}

export function testGitLabSetup(body: {
  baseUrl?: string
  pat?: string
  allowSelfSignedSsl?: boolean
}): Promise<SetupTestGitLabResult> {
  return request('/api/setup/gitlab/test', { method: 'POST', body: JSON.stringify(body) })
}

export function saveGitLabSetup(body: {
  gitlabBaseUrl: string
  gitlabPat?: string
  clearPat?: boolean
  allowSelfSignedSsl?: boolean
}): Promise<SetupStatus> {
  return request('/api/setup/gitlab', { method: 'PUT', body: JSON.stringify(body) })
}

export function validateSetupRepo(path: string): Promise<SetupRepoValidation> {
  return request('/api/setup/validate-repo', { method: 'POST', body: JSON.stringify({ path }) })
}

export function detectSetupRepoRuntime(path: string): Promise<RepoRuntimeDetectionResult> {
  return request('/api/setup/detect-repo-runtime', { method: 'POST', body: JSON.stringify({ path }) })
}

export function saveReposRuntime(
  repos: Array<{ id: string; runtime?: RepoRuntimeConfig | null }>,
): Promise<SetupStatus> {
  return request('/api/setup/repos-runtime', { method: 'PUT', body: JSON.stringify({ repos }) })
}

export function saveSetup(body: {
  jiraBaseUrl: string
  jiraPat?: string
  confluenceBaseUrl: string
  confluencePat?: string
  gitlabBaseUrl?: string
  gitlabPat?: string
  allowSelfSignedSsl: boolean
  aiTasksRoot?: string
  defaultBaseBranch?: string
  repos?: SetupRepoConfig[]
}): Promise<SetupStatus> {
  return request('/api/setup/save', { method: 'POST', body: JSON.stringify(body) })
}

export function getJiraSyncStatus(): Promise<JiraSyncStatus> {
  return request('/api/sync/jira/status')
}

export function getJiraSyncConfig(): Promise<JiraSyncConfig> {
  return request('/api/sync/jira/config')
}

export function putJiraSyncConfig(patch: JiraSyncConfigPatch): Promise<JiraSyncConfig> {
  return request('/api/sync/jira/config', { method: 'PUT', body: JSON.stringify(patch) })
}

export function triggerJiraSync(): Promise<JiraSyncTriggerResult> {
  return request('/api/sync/jira/trigger', { method: 'POST', body: '{}' })
}

export function postJiraSyncVisibility(visible: boolean): Promise<JiraSyncStatus> {
  return request('/api/sync/jira/visibility', { method: 'POST', body: JSON.stringify({ visible }) })
}

export function getJiraNotifications(): Promise<JiraNotificationsListResponse> {
  return request('/api/sync/jira/notifications')
}

export function markJiraNotificationRead(id: string): Promise<JiraNotificationsListResponse> {
  return request(`/api/sync/jira/notifications/${encodeURIComponent(id)}/read`, { method: 'POST', body: '{}' })
}

export function markAllJiraNotificationsRead(): Promise<JiraNotificationsListResponse> {
  return request('/api/sync/jira/notifications/read-all', { method: 'POST', body: '{}' })
}

export function clearJiraNotifications(): Promise<JiraNotificationsListResponse> {
  return request('/api/sync/jira/notifications', { method: 'DELETE' })
}

export function getLeaderConfig(): Promise<{ config: LeaderModeConfig; resolvedProjectKey: string }> {
  return request('/api/leader/config')
}

export function updateLeaderConfig(
  patch: Partial<LeaderModeConfig>,
): Promise<{ config: LeaderModeConfig; capabilities: LeaderCapabilities }> {
  return request('/api/leader/config', {
    method: 'PUT',
    body: JSON.stringify(patch),
  })
}

export function getLeaderCapabilities(params?: {
  projectKey?: string
  refresh?: boolean
}): Promise<LeaderCapabilities> {
  const qs = new URLSearchParams()
  if (params?.projectKey) qs.set('projectKey', params.projectKey)
  if (params?.refresh) qs.set('refresh', '1')
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return request(`/api/leader/capabilities${suffix}`)
}

export function getLeaderBoard(params?: {
  projectKey?: string
  refresh?: boolean
  filter?: LeaderBoardFilter
}): Promise<LeaderBoardResponse> {
  const qs = new URLSearchParams()
  if (params?.projectKey) qs.set('projectKey', params.projectKey)
  if (params?.refresh) qs.set('refresh', '1')
  if (params?.filter && params.filter !== 'all') qs.set('filter', params.filter)
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return request(`/api/leader/board${suffix}`)
}

export function getLeaderLogworkCompliance(params?: {
  projectKey?: string
  from?: string
  to?: string
  refresh?: boolean
}): Promise<LeaderLogworkComplianceResponse> {
  const qs = new URLSearchParams()
  if (params?.projectKey) qs.set('projectKey', params.projectKey)
  if (params?.from) qs.set('from', params.from)
  if (params?.to) qs.set('to', params.to)
  if (params?.refresh) qs.set('refresh', '1')
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return request(`/api/leader/logwork-compliance${suffix}`)
}

export function getLeaderStandupDigest(params?: {
  projectKey?: string
  date?: string
  mode?: LeaderStandupDigestMode
  refresh?: boolean
}): Promise<LeaderStandupDigestResponse> {
  const qs = new URLSearchParams()
  if (params?.projectKey) qs.set('projectKey', params.projectKey)
  if (params?.date) qs.set('date', params.date)
  if (params?.mode) qs.set('mode', params.mode)
  if (params?.refresh) qs.set('refresh', '1')
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return request(`/api/leader/standup-digest${suffix}`)
}

export function searchLeaderUsers(q: string, projectKey?: string): Promise<{ users: LeaderJiraUser[] }> {
  const qs = new URLSearchParams({ q })
  if (projectKey) qs.set('projectKey', projectKey)
  return request(`/api/leader/users/search?${qs.toString()}`)
}

export function getLeaderPriorities(): Promise<{ priorities: LeaderPriorityOption[] }> {
  return request('/api/leader/priorities')
}

export function getLeaderTaskTransitions(issueKey: string): Promise<{ transitions: import('../types').JiraTransition[] }> {
  return request(`/api/leader/tasks/${encodeURIComponent(issueKey)}/transitions`)
}

export function dispatchLeaderTriageTask(
  issueKey: string,
  body: LeaderDispatchBody,
): Promise<LeaderActionResult> {
  return request(`/api/leader/triage/${encodeURIComponent(issueKey)}/dispatch`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function executeLeaderQuickAction(
  issueKey: string,
  body: LeaderQuickActionBody,
): Promise<LeaderActionResult> {
  return request(`/api/leader/tasks/${encodeURIComponent(issueKey)}/quick-action`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function getWorkflowPolicy(): Promise<{ policy: WorkflowPolicy }> {
  return request('/api/workflow/policy')
}

export function saveWorkflowPolicy(patch: WorkflowPolicyInput): Promise<{ ok: true; policy: WorkflowPolicy }> {
  return request('/api/workflow/policy', {
    method: 'PUT',
    body: JSON.stringify(patch),
  })
}

export function resetWorkflowPolicy(): Promise<{ ok: true; policy: WorkflowPolicy }> {
  return request('/api/workflow/policy/reset', {
    method: 'POST',
  })
}

export function getTaskWorkflowState(
  issueKey: string,
  params?: { folderKey?: string; summary?: string; issueType?: string; repoIds?: string[] },
): Promise<TaskWorkflowState> {
  const sp = new URLSearchParams()
  if (params?.folderKey) sp.set('folderKey', params.folderKey)
  if (params?.summary) sp.set('summary', params.summary)
  if (params?.issueType) sp.set('issueType', params.issueType)
  if (params?.repoIds?.length) sp.set('repoIds', params.repoIds.join(','))
  const qs = sp.toString()
  return request(`/api/workflow/task-state/${encodeURIComponent(issueKey)}${qs ? `?${qs}` : ''}`)
}

export function approveReleaseManifest(
  issueKey: string,
  body: {
    parentKey?: string | null
    folderKey?: string
    checklist?: Partial<ManifestChecklist>
    services?: ManifestServiceImpact[]
    dependencyOrder?: string[]
    migration?: { hasMigration?: boolean; scripts?: string[]; rollbackSteps?: string }
    configChange?: { hasConfigChange?: boolean; keys?: string[]; note?: string }
    releaseNotesInternal?: string
    releaseNotesUser?: string
    rollbackPlan?: string
    rollbackTag?: string | null
    qcTag?: string | null
  },
): Promise<{ ok: true; manifest: ReleaseManifestRecord; state: TaskWorkflowState }> {
  return request(`/api/workflow/manifest/${encodeURIComponent(issueKey)}/approve`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function scanGitGuardTags(opts?: {
  repoId?: string
  fetch?: boolean
}): Promise<{ repos?: RepoTagScanResult[] } & Partial<RepoTagScanResult>> {
  const sp = new URLSearchParams()
  if (opts?.repoId) sp.set('repoId', opts.repoId)
  if (opts?.fetch) sp.set('fetch', '1')
  const qs = sp.toString()
  return request(`/api/git-guard/tags${qs ? `?${qs}` : ''}`)
}

export function createGuardedBranch(body: {
  repoId: string
  branchName: string
  isHotfix?: boolean
  baseBranch?: string
  fetch?: boolean
  allowExisting?: boolean
}): Promise<GuardedBranchResult> {
  return request('/api/git-guard/create-branch', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function createConflictBranch(body: {
  repoId: string
  sourceBranch?: string
  targetBranch?: string
  conflictSuffix?: string
  fetch?: boolean
}): Promise<ConflictBranchResult> {
  return request('/api/git-guard/conflict-branch', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function rebuildCleanBranchV2(body: {
  repoId: string
  sourceBranch?: string
  baseRef?: string
  commitShas?: string[]
  rebuildSuffix?: string
  fetch?: boolean
}): Promise<RebuildV2Result> {
  return request('/api/git-guard/rebuild-v2', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function abortGitOperation(repoId: string): Promise<AbortGitOperationResult> {
  return request('/api/git-guard/abort', {
    method: 'POST',
    body: JSON.stringify({ repoId }),
  })
}

export function auditStagingCommits(body: {
  repoId: string
  branchName?: string
  expectedIssueKey?: string
}): Promise<StagingCommitAuditResult> {
  return request('/api/git-guard/audit-staging', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function checkStagingDevelopDependency(body: {
  repoId: string
  files?: string[]
  fetch?: boolean
}): Promise<DependencyCheckResult> {
  return request('/api/git-guard/check-dependency', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function syncCherryPickDevBranch(body: {
  repoId: string
  sourceBranch?: string
  baseRef?: string
  commitShas?: string[]
  devSuffix?: string
  fetch?: boolean
}): Promise<CherryPickDevResult> {
  return request('/api/git-guard/sync-dev', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function createStagingConflictBranch(body: {
  repoId: string
  sourceBranch?: string
  stagingSuffix?: string
  fetch?: boolean
}): Promise<StagingConflictBranchResult> {
  return request('/api/git-guard/staging-conflict-branch', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function evaluatePreUndraftAudit(body: {
  repoId: string
  branchName?: string
  expectedIssueKey?: string
  repoStack?: string
  fetch?: boolean
}): Promise<PreUndraftAuditResult> {
  return request('/api/git-guard/pre-undraft-audit', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function previewWorkflowAction(body: {
  issueKey: string
  actionKind?: WorkflowExecutionActionKind
  repoId?: string
  sourceBranch?: string
  targetBranch?: string
  folderKey?: string
  mrUrls?: string[]
  impactedModulesNote?: string
  summaryPoints?: string[]
}): Promise<WorkflowActionDryRunPreview> {
  return request('/api/workflow/actions/preview', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function startWorkflowTask(body: {
  issueKey: string
  createBranches?: boolean
  repoIds?: string[]
  branchNamesByRepo?: Record<string, string>
  isHotfix?: boolean
}): Promise<WorkflowActionExecutionResult> {
  return request('/api/workflow/actions/start-task', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function completeSubtaskAction(body: {
  issueKey: string
  folderKey?: string
  alsoHandoffParentStory?: boolean
  commentOverride?: string
  reviewerUsername?: string | null
  overrideSubtaskGate?: boolean
  overrideVerification?: boolean
  overrideReason?: string
  skipStepIds?: string[]
}): Promise<WorkflowActionExecutionResult> {
  return request('/api/workflow/actions/complete-subtask', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function handoffStoryToQcAction(body: {
  issueKey: string
  folderKey?: string
  commentOverride?: string
  reviewerUsername?: string | null
  overrideSubtaskGate?: boolean
  overrideVerification?: boolean
  overrideReason?: string
  skipStepIds?: string[]
}): Promise<WorkflowActionExecutionResult> {
  return request('/api/workflow/actions/handoff-qc', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function promoteToStagingAction(body: {
  issueKey: string
  tagName: string
  repoIds?: string[]
  mrUrls?: string[]
  notes?: string
  commentOverride?: string
  folderKey?: string
  skipStepIds?: string[]
}): Promise<PromoteStagingResult> {
  return request('/api/workflow/actions/promote-staging', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function getGitLabStatus(): Promise<GitLabStatusResponse> {
  return request('/api/gitlab/status')
}

export function resolveGitLabProject(body: {
  repoId?: string
  repoPath?: string
}): Promise<GitLabResolvedProject> {
  return request('/api/gitlab/resolve-project', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function previewGitLabMr(body: {
  issueKey: string
  targetKind: 'develop' | 'staging'
  repoId?: string
  sourceBranch?: string
  targetBranch?: string
  folderKey?: string
  impactNote?: string
}): Promise<WorkflowActionDryRunPreview> {
  return request('/api/gitlab/mr/preview', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function createGitLabMr(body: {
  issueKey: string
  repoId: string
  targetKind: 'develop' | 'staging'
  sourceBranch?: string
  targetBranch?: string
  titleOverride?: string
  descriptionOverride?: string
  pushBranch?: boolean
  folderKey?: string
  impactNote?: string
}): Promise<CreateGitLabMrResult> {
  return request('/api/gitlab/mr', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function getGitLabMrStatus(params: {
  repoId: string
  sourceBranch: string
  targetBranch: string
}): Promise<{ found: boolean; projectId: string; mr: GitLabMergeRequestInspection | null }> {
  const qs = new URLSearchParams({
    repoId: params.repoId,
    sourceBranch: params.sourceBranch,
    targetBranch: params.targetBranch,
  })
  return request(`/api/gitlab/mr-status?${qs.toString()}`)
}

export function createDualGitLabMrs(body: {
  issueKey: string
  repoId: string
  sourceBranch?: string
  devBranch?: string
  baseRef?: string
  commitShas?: string[]
  syncDevBranch?: boolean
  pushBranches?: boolean
  commentOnJira?: boolean
  repoRole?: string
  dependsOnIssueKey?: string | null
  folderKey?: string
  impactNote?: string
}): Promise<CreateDualMrsResult> {
  return request('/api/gitlab/mr/dual', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function undraftGitLabStagingMr(body: {
  issueKey: string
  repoId: string
  mrIid: number
  sourceBranch?: string
  currentTitle?: string
  repoStack?: string
}): Promise<UndraftStagingMrResult> {
  return request('/api/gitlab/mr/undraft', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function replaceStagingGitLabMr(body: {
  issueKey: string
  repoId: string
  stagingConflictBranch: string
  oldMrIid?: number
  pushBranch?: boolean
  commentOnJira?: boolean
  repoRole?: string
  folderKey?: string
}): Promise<ReplaceStagingMrResult> {
  return request('/api/gitlab/mr/replace-staging', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function getPipelineRadar(opts?: { refresh?: boolean; fetch?: boolean }): Promise<PipelineRadarResponse> {
  const qs = new URLSearchParams()
  if (opts?.refresh) qs.set('refresh', '1')
  if (opts?.fetch) qs.set('fetch', '1')
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return request(`/api/pipeline/radar${suffix}`)
}

export function getPipelineSummary(opts?: { refresh?: boolean }): Promise<PipelineSummaryResponse> {
  const suffix = opts?.refresh ? '?refresh=1' : ''
  return request(`/api/pipeline/summary${suffix}`)
}

export function refreshPipelineTask(
  issueKey: string,
  opts?: { fetch?: boolean },
): Promise<{ ok: boolean; row: PipelineTaskRow }> {
  return request(`/api/pipeline/tasks/${encodeURIComponent(issueKey)}/refresh`, {
    method: 'POST',
    body: JSON.stringify({ fetch: opts?.fetch === true }),
  })
}

export function postPipelineVisibility(visible: boolean): Promise<{ visible: boolean }> {
  return request('/api/pipeline/visibility', {
    method: 'POST',
    body: JSON.stringify({ visible }),
  })
}

export function revertGitLabMr(body: {
  repoId: string
  mrIid: number
  targetBranch?: string
}): Promise<GitLabRevertResult> {
  return request('/api/gitlab/mr/revert', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function createGitLabTag(body: {
  repoId: string
  tagName: string
  ref?: string
  message?: string
}): Promise<{ ok: boolean; repoId: string; projectId: string; tag: { name: string; targetCommitSha: string | null; message: string; alreadyExisted: boolean } }> {
  return request('/api/gitlab/tag', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function evaluatePreStagingGate(body: {
  repoId: string
  branchName?: string
  expectedIssueKey?: string
}): Promise<PreStagingGateResult> {
  return request('/api/gitlab/pre-staging-gate', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function getReleaseReadiness(params?: {
  projectKey?: string
  issueKeys?: string[]
  refresh?: boolean
}): Promise<ReleaseReadinessResponse> {
  const qs = new URLSearchParams()
  if (params?.projectKey?.trim()) qs.set('projectKey', params.projectKey.trim())
  if (params?.issueKeys && params.issueKeys.length > 0) qs.set('issueKeys', params.issueKeys.join(','))
  if (params?.refresh) qs.set('refresh', '1')
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return request(`/api/release/readiness${suffix}`)
}

export function patchReleaseManifestProd(
  issueKey: string,
  patch: ReleaseManifestProdPatch,
): Promise<{ ok: boolean; manifest: ReleaseManifestRecord; readiness: ReleaseReadinessResponse }> {
  return request(`/api/release/manifest/${encodeURIComponent(issueKey)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
}

export function previewReleaseBuildSubtasks(body: {
  parentIssueKey: string
  issueKeys?: string[]
  serviceNames?: string[]
  projectKey?: string
  releaseTitle?: string
}): Promise<BuildSubtasksPreviewResponse> {
  return request('/api/release/build-subtasks/preview', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function createReleaseBuildSubtasks(body: {
  parentIssueKey: string
  issueKeys?: string[]
  serviceNames?: string[]
  issueTypeId?: string | null
  assigneeUsername?: string | null
  inheritComponents?: boolean
  inheritPriority?: boolean
  releaseTitle?: string
}): Promise<BuildSubtasksExecutionResult> {
  return request('/api/release/build-subtasks', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function generateProdDeployPack(body: {
  issueKeys?: string[]
  releaseTitle?: string
  releaseWindowOverride?: string
  publishToIssueKey?: string | null
  projectKey?: string
}): Promise<ProdDeployPackResult> {
  return request('/api/release/prod-deploy-pack', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function getHotfixOverview(): Promise<HotfixOverviewResponse> {
  return request('/api/hotfix/overview')
}

export function getStgFreezeStatus(): Promise<EffectiveStgFreezeState> {
  return request('/api/hotfix/freeze-status')
}

export function updateStgFreezeOverride(body: {
  manualOverride?: boolean
  manualUnfreezeOverride?: boolean
  autoSyncFromJiraHotfix?: boolean
  reason?: string
}): Promise<{ ok: boolean; effectiveStgFreeze: EffectiveStgFreezeState; policy: WorkflowPolicy }> {
  return request('/api/hotfix/freeze-override', {
    method: 'PUT',
    body: JSON.stringify(body),
  })
}

export function startHotfixSession(body: {
  issueKey: string
  severity: HotfixSeverity
  summary?: string
  repoId?: string
  createBranch?: boolean
  hotfixMeta: HotfixMandatoryMeta
}): Promise<{
  ok: boolean
  issueKey: string
  manifest: ReleaseManifestRecord
  branchResult: GuardedBranchResult | null
}> {
  return request('/api/hotfix/start', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function inspectThreeWayBackport(body: {
  repoId?: string
  repoPath?: string
  commitHash?: string
  branchName?: string
  issueKey?: string
}): Promise<ThreeWayBackportInspection> {
  return request('/api/hotfix/backport/inspect', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function createBackportMr(body: {
  repoId?: string
  issueKey: string
  sourceBranch: string
  targetBranchKey: 'staging' | 'develop'
  commitHash?: string
}): Promise<CreateBackportMrResult> {
  return request('/api/hotfix/backport/mr', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function getRollbackCard(issueKey: string, reason?: string): Promise<RollbackRunbookResult> {
  const qs = reason?.trim() ? `?reason=${encodeURIComponent(reason.trim())}` : ''
  return request(`/api/hotfix/rollback-card/${encodeURIComponent(issueKey)}${qs}`)
}

export function createFollowupRootCauseTicket(body: {
  hotfixIssueKey: string
  projectKey?: string
  summary: string
  description: string
  issueTypeName?: string
  priorityName?: string
  assigneeUsername?: string | null
  linkToHotfix?: boolean
}): Promise<FollowupRootCauseResult> {
  return request('/api/hotfix/followup-ticket', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function savePostMortemToPlaybook(body: {
  hotfixIssueKey: string
  summary: string
  hotfixMeta?: Partial<HotfixMandatoryMeta>
  followupIssueKey?: string | null
}): Promise<PostMortemPlaybookResult> {
  return request('/api/hotfix/post-mortem', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function getGoogleBridgeConfig(): Promise<{
  config: GoogleBridgeConfigView
  providerBinding: WorkspaceProviderBinding
}> {
  return request('/api/google-bridge/config')
}

export function putGoogleBridgeConfig(patch: GoogleBridgeConfigPatch): Promise<{
  config: GoogleBridgeConfigView
  providerBinding: WorkspaceProviderBinding
}> {
  return request('/api/google-bridge/config', {
    method: 'PUT',
    body: JSON.stringify(patch),
  })
}

export function getGoogleAuthStatus(): Promise<GoogleOAuthStatus> {
  return request('/api/google-bridge/auth/status')
}

export function startGoogleOAuth(): Promise<{
  authUrl: string
  redirectUri: string
  expiresInSec: number
  vaultMode: GoogleOAuthStatus['vaultMode']
}> {
  return request('/api/google-bridge/auth/start', { method: 'POST' })
}

export function disconnectGoogleOAuth(): Promise<GoogleOAuthStatus> {
  return request('/api/google-bridge/auth/disconnect', { method: 'POST' })
}

export function getCurrentWorkspaceProvider(): Promise<WorkspaceProviderBinding> {
  return request('/api/workspace-providers/current')
}

export function putCurrentWorkspaceProvider(
  provider: WorkspaceProviderKind,
): Promise<WorkspaceProviderBinding> {
  return request('/api/workspace-providers/current', {
    method: 'PUT',
    body: JSON.stringify({ provider }),
  })
}

export function getGoogleBacklog(opts?: { refresh?: boolean }): Promise<GoogleBacklogResponse> {
  const qs = opts?.refresh ? '?refresh=1' : ''
  return request(`/api/google-bridge/backlog${qs}`)
}

export function pullGoogleTaskSpec(
  taskId: string,
  body?: { originKind?: OriginKind; refreshBacklog?: boolean },
): Promise<PullGoogleSpecResult> {
  return request(`/api/google-bridge/tasks/${encodeURIComponent(taskId)}/pull-spec`, {
    method: 'POST',
    body: JSON.stringify(body ?? {}),
  })
}

export function syncGoogleTaskResult(
  taskId: string,
  body: {
    dryRun: true
    status?: string
    branchPrTag?: string
    acNotes?: string
    progressSummary?: string
    appendDocLog?: boolean
    originKind?: OriginKind
  },
): Promise<SyncGoogleResultDryRunResponse>
export function syncGoogleTaskResult(
  taskId: string,
  body: {
    dryRun: false
    status?: string
    branchPrTag?: string
    acNotes?: string
    progressSummary?: string
    appendDocLog?: boolean
    originKind?: OriginKind
    skipStepIds?: Array<'sheets_update' | 'docs_append'>
  },
): Promise<SyncGoogleResultExecuteResponse>
export function syncGoogleTaskResult(
  taskId: string,
  body: {
    dryRun: boolean
    status?: string
    branchPrTag?: string
    acNotes?: string
    progressSummary?: string
    appendDocLog?: boolean
    originKind?: OriginKind
    skipStepIds?: Array<'sheets_update' | 'docs_append'>
  },
): Promise<SyncGoogleResultDryRunResponse | SyncGoogleResultExecuteResponse> {
  return request(`/api/google-bridge/tasks/${encodeURIComponent(taskId)}/sync-result`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function errorText(error: unknown): string {
  if (error instanceof ApiClientError) {
    const detail = typeof error.detail === 'string' && error.detail ? ` — ${error.detail}` : ''
    return `${error.message}${detail}`
  }
  if (error instanceof Error) return error.message
  return 'Lỗi không xác định'
}

// ============================================================================
// v1.5.0 Antigravity MCP Bridge, Worktree Scheduler & Self-Evolving Loop
// ============================================================================

export function getMcpConfig(): Promise<McpOrchestratorState> {
  return request('/api/mcp/config')
}

export function putMcpConfig(patch: McpOrchestratorConfigPatch): Promise<McpOrchestratorState> {
  return request('/api/mcp/config', {
    method: 'PUT',
    body: JSON.stringify(patch),
  })
}

export function getMcpReadyTasks(opts?: { refresh?: boolean }): Promise<McpReadyTasksResponse> {
  const qs = opts?.refresh ? '?refresh=1' : ''
  return request(`/api/mcp/tasks/ready${qs}`)
}

export function listMcpWorktrees(): Promise<{
  managed: McpInspectedWorktree[]
  records: McpManagedWorktreeRecord[]
}> {
  return request('/api/mcp/worktrees')
}

export function prepareMcpWorktree(body: {
  taskId: string
  repoId?: string
  title?: string
  baseRef?: string
}): Promise<PrepareMcpWorktreeResponse> {
  return request('/api/mcp/worktrees/prepare', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function cleanupMcpWorktree(
  taskId: string,
  repoId?: string,
): Promise<{ ok: true; taskId: string; repoId: string; worktreePath: string; removed: boolean }> {
  const qs = repoId ? `?repoId=${encodeURIComponent(repoId)}` : ''
  return request(`/api/mcp/worktrees/${encodeURIComponent(taskId)}${qs}`, {
    method: 'DELETE',
  })
}

export function getMcpPendingLessons(): Promise<{ lessons: McpPendingLesson[] }> {
  return request('/api/mcp/lessons/pending')
}

export function approveMcpLesson(
  id: string,
): Promise<{ lesson: McpPendingLesson; note: { id: string; title: string } }> {
  return request(`/api/mcp/lessons/${encodeURIComponent(id)}/approve`, {
    method: 'POST',
    body: JSON.stringify({}),
  })
}

export function dismissMcpLesson(id: string): Promise<McpPendingLesson> {
  return request(`/api/mcp/lessons/${encodeURIComponent(id)}/dismiss`, {
    method: 'POST',
    body: JSON.stringify({}),
  })
}

export function createMcpSchedule(body: {
  taskId: string
  scheduledAt?: string
}): Promise<McpScheduleEntry> {
  return request('/api/mcp/schedules', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export function deleteMcpSchedule(id: string): Promise<{ ok: boolean }> {
  return request(`/api/mcp/schedules/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
}

export function runMcpScheduleNow(id: string): Promise<McpScheduleEntry> {
  return request(`/api/mcp/schedules/${encodeURIComponent(id)}/run-now`, {
    method: 'POST',
    body: JSON.stringify({}),
  })
}

export function getMcpClientConfigSnippet(): Promise<McpClientConfigSnippet> {
  return request('/api/mcp/client-config-snippet')
}
