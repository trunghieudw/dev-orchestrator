export type StorageSchemaConflict = {
  relativePath: string
  foundVersion: number
  supportedVersion: number
}

export type StorageGuardStatus = {
  ok: boolean
  supportedVersion: number
  conflicts: StorageSchemaConflict[]
}

export type VersionFloorStatus = 'ok' | 'manual_upgrade_required' | 'unsupported'

export type VersionFloorEvaluation = {
  status: VersionFloorStatus
  currentVersion: string
  minSupportedVersion: string
  minAutoUpdateVersion: string
  enforcedAt: string
  reason: string
  downloadUrl: string
}

export type DiagnosticLogEntry = {
  id: number
  timestamp: string
  level: 'info' | 'warn' | 'error'
  source: string
  message: string
}

export type DiagnosticsBundle = {
  generatedAt: string
  app: {
    name: string
    version: string
    commitSha: string
    channel: string
    runtimeMode: 'single-server' | 'dev'
  }
  environment: {
    platform: string
    arch: string
    nodeVersion: string
  }
  storageGuard: StorageGuardStatus
  versionFloor: VersionFloorEvaluation
  configSummary: {
    port: number | null
    repoCount: number
    hasJiraBaseUrl: boolean
    hasConfluenceBaseUrl: boolean
    allowSelfSignedSsl: boolean
  }
  recentLogs: DiagnosticLogEntry[]
}

export type DiagnosticsResponse = {
  bundle: DiagnosticsBundle
  markdown: string
}

export type AppAboutInfo = {
  app: string
  version: string
  author: string
  handle: string
  repositoryUrl: string
  commitSha: string
  builtAt: string
  channel: string
  runtimeMode: 'single-server' | 'dev'
  nodeVersion: string
  appHomeDir: string
  storageGuard?: StorageGuardStatus
  versionFloor?: VersionFloorEvaluation
}

export type HealthRepo = {
  id: string
  name: string
  path: string
  exists: boolean
  branch: string | null
  dirty: boolean
  dirtyFiles: string[]
  /** Nhánh gốc dùng để tính `behindBaseCount` (nhánh riêng của repo hoặc nhánh gốc chung). */
  baseBranch?: string
  behindBaseCount?: number
  aheadCount?: number
  hasUpstream?: boolean
  message: string | null
}

export type HealthResponse = {
  jira: {
    ok: boolean
    displayName: string | null
    name: string | null
    emailAddress: string | null
    message: string | null
  }
  confluence: {
    ok: boolean
    displayName: string | null
    username: string | null
    message: string | null
  }
  aiTasksRoot: { ok: boolean; path: string; message: string | null }
  repos: HealthRepo[]
  storageGuard?: StorageGuardStatus
  versionFloor?: VersionFloorEvaluation
}

export type RepoRuntimeRole = 'backend' | 'frontend' | 'fullstack' | 'mobile' | 'other'

export type RepoRuntimeStack =
  | 'dotnet'
  | 'angular'
  | 'react-vite'
  | 'react-cra'
  | 'nextjs'
  | 'flutter'
  | 'react-native'
  | 'expo'
  | 'dotnet-maui'
  | 'android-native'
  | 'maven'
  | 'gradle'
  | 'node'
  | 'other'

export type RepoPackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun' | 'dotnet' | 'flutter' | 'gradle' | 'maven'

export type DotnetStartupCandidate = {
  projectPath: string
  name: string
  launchProfile?: string
  startCmd: string
  healthUrl?: string
  isWeb: boolean
}

export type MobilePlatform = 'android' | 'ios' | 'both'

export type MobileUiTestTool = 'maestro' | 'integration_test' | 'uiautomator' | 'none'

export type RepoMobileRuntimeConfig = {
  platform?: MobilePlatform
  avdName?: string
  appId?: string
  uiTestTool?: MobileUiTestTool
  reversePorts?: number[]
}

export type RepoRuntimeConfig = {
  role?: RepoRuntimeRole
  stack?: RepoRuntimeStack
  packageManager?: RepoPackageManager
  startupProjectPath?: string
  launchProfile?: string
  proxyConfigPath?: string
  hasUnitTests?: boolean
  buildCmd?: string
  testCmd?: string
  startCmd?: string
  healthUrl?: string
  readyTimeoutSec?: number
  notes?: string
  mobile?: RepoMobileRuntimeConfig
}

export type RepoRuntimeDetectionResult = {
  exists: boolean
  detected: RepoRuntimeConfig | null
  source: string | null
  message: string | null
  candidates?: DotnetStartupCandidate[]
}

export type PromptProfile = 'light' | 'standard' | 'strict'

export type VerificationReportStatus = 'PASS' | 'PARTIAL' | 'BLOCKED' | 'UNKNOWN'

export type VerificationReportSections = {
  build: boolean
  test: boolean
  runtime: boolean
  edgeCases: boolean
  bugsFixed: boolean
}

export type VerificationScreenshotItem = {
  filename: string
  label: string
  url: string
}

export type VerificationReportSummary = {
  folderKey: string
  exists: boolean
  path: string
  status: VerificationReportStatus | null
  updatedAt: string | null
  checkedCount: number
  totalChecks: number
  sections: VerificationReportSections
  screenshots: VerificationScreenshotItem[]
  previewMarkdown: string | null
  error: string | null
}

export type SetupRepoConfig = {
  id: string
  name: string
  path: string
  matchKeywords: string[]
  /** Nhánh gốc riêng của repo; bỏ trống thì dùng `defaultBaseBranch`. */
  baseBranch?: string
  /** Hồ sơ khởi chạy / build / test cục bộ cho AI Prompt. */
  runtime?: RepoRuntimeConfig
}

export type SetupStatus = {
  needsOnboarding: boolean
  onboardingCompleted: boolean
  hasJiraPat: boolean
  maskedJiraPat: string | null
  hasConfluencePat: boolean
  maskedConfluencePat: string | null
  hasGitlabPat?: boolean
  maskedGitlabPat?: string | null
  allowSelfSignedSsl: boolean
  jiraBaseUrl: string
  confluenceBaseUrl: string
  gitlabBaseUrl?: string
  aiTasksRoot: string
  defaultBaseBranch: string
  repos: SetupRepoConfig[]
}

export type SetupTestGitLabResult =
  | { ok: true; user: { id: number; username: string; name: string; webUrl?: string; host?: string } }
  | { ok: false; error: string }

export type SetupTestJiraResult =
  | { ok: true; user: { displayName: string; name: string | null; emailAddress: string | null } }
  | { ok: false; error: string }

export type SetupTestConfluenceResult =
  | { ok: true; user: { displayName: string; username: string | null } }
  | { ok: false; error: string }

export type SetupRepoValidation = {
  path: string
  exists: boolean
  isGitRepo: boolean
  currentBranch: string | null
  /** Nhánh `origin/*` đã có trên máy, để gợi ý nhánh gốc. */
  remoteBranches?: string[]
  message: string | null
}

export type TaskSummary = {
  key: string
  summary: string
  status: string
  statusCategory: string | null
  issueType: string
  subtask: boolean
  priority: string | null
  parentKey: string | null
  parentSummary: string | null
  estimate: string | null
  updated: string | null
  components: string[]
  url: string
}

export type ConfluencePagePreview = {
  url: string
  pageId: string | null
  title: string | null
  markdown: string | null
  spaceKey: string | null
  error: string | null
}

export type SuggestedRepo = {
  id: string
  name: string
  path: string
  selected: boolean
  branchName: string
  commitPrefix: string
  dirty: boolean
  dirtyFiles: string[]
  currentBranch: string | null
  exists: boolean
  /** Nhánh gốc mặc định của repo khi checkout nhánh task. */
  baseBranch?: string
  /** Nhánh `origin/*` đã có trên máy, để chọn nhánh gốc. */
  remoteBranches?: string[]
  /** Hồ sơ khởi chạy / build / test cục bộ cho AI Prompt. */
  runtime?: RepoRuntimeConfig
}

export type TaskAttachment = {
  id: string
  filename: string
  mimeType: string
  size: number
  contentUrl: string
  thumbnailUrl: string
}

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
  dailyTargetHours?: number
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

export type BulkSubtaskItemPayload = {
  summary: string
  description?: string
  scope?: string | null
  originalEstimate?: string | null
  priority?: string | null
  components?: string[]
  labels?: string[]
  assignee?: AssigneeTarget | null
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
  transitions: JiraTransition[]
  suggestedCloseTransitionId: string | null
}

export type MergeExistingSubtasksPreviewResponse = {
  parentKey: string
  dailyTargetHours?: number
  defaultTargetKey: string | null
  sources: MergeSubtaskPreviewSource[]
  suggestedSummary: string
  suggestedDescription: string
  totalOriginalEstimate: string | null
  totalOriginalEstimateSeconds?: number
  exceedsOneDayLimit?: boolean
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

export type SaveBreakdownPromptResult = {
  ok: true
  folderKey: string
  issueKey: string
  promptPath: string
  resultPath: string
  agentCommand: string
  secretsRedacted: boolean
}

export type BreakdownSyncState = {
  folderKey: string
  issueKey: string
  promptPath: string
  resultPath: string
  promptExists: boolean
  exists: boolean
  rawText: string | null
  updatedAt: string | null
  contentHash: string | null
  alreadyApplied: boolean
  appliedAt: string | null
  appliedKeys: string[]
  error: string | null
}

export type TaskIssueLink = {
  type: string
  key: string
}

export type TaskGraphStatus = 'legacy' | 'draft' | 'active' | 'verified'

export type TaskGraphEntry = {
  folderKey: string
  issueKey: string
  summary: string
  issueType: string
  parentKey?: string
  epicKey?: string
  jiraLinks?: TaskIssueLink[]
  components?: string[]
  labels?: string[]
  repos?: string[]
  touchedFiles?: string[]
  apiEndpoints?: string[]
  keywords?: string[]
  status: TaskGraphStatus
  hasHandover: boolean
  hasVerification: boolean
  linkedFromKeys?: string[]
  updatedAt: string
}

export type RelatedTaskMatch = {
  entry: TaskGraphEntry
  score: number
  reasons: string[]
  handoverPath: string | null
  specPath: string | null
}

export type RelatedTasksResponse = {
  matches: RelatedTaskMatch[]
  indexTotal: number
  dossierAvailable: boolean
  dossierGroupKey: string | null
}

export type HandoverFileResponse = {
  folderKey: string
  exists: boolean
  path: string
  markdown: string | null
}

export type RebuildTaskGraphResponse = {
  ok: true
  indexPath: string
  totalEntries: number
  dossiersUpdated: string[]
}

export type TaskContext = {
  issue: TaskSummary & {
    descriptionMarkdown: string
    attachments?: TaskAttachment[]
    labels?: string[]
    jiraLinks?: TaskIssueLink[]
  }
  parent: (TaskSummary & { descriptionMarkdown: string; attachments?: TaskAttachment[] }) | null
  subtasks?: ExistingSubtaskSummary[]
  folderKey: string
  branchType: 'feature' | 'bugfix'
  suggestedBranch: string
  suggestedRepos: SuggestedRepo[]
  confluencePages: ConfluencePagePreview[]
  figmaUrls: string[]
  warnings: string[]
}

export type PackResult = {
  folderKey: string
  specPath: string | null
  kickoffPath: string | null
  assetsPath: string | null
  specMarkdown: string
  kickoffMarkdown: string
  wrote: boolean
  savedAssets?: string[]
  warnings?: string[]
  promptProfile?: PromptProfile
  bugReproEnforced?: boolean
  secretsRedacted?: boolean
  relatedContextPath?: string | null
  relatedContextMarkdown?: string | null
  dossierPath?: string | null
}

export type BatchPackItemResult = {
  issueKey: string
  folderKey: string
  ok: boolean
  specPath?: string | null
  kickoffPath?: string | null
  error?: string | null
}

export type BatchPackResult = {
  parentKey: string
  total: number
  succeededCount: number
  failedCount: number
  results: BatchPackItemResult[]
}

export type BranchResult = {
  repoId: string
  repoName: string
  path: string
  branchName: string
  status: 'created' | 'switched_existing' | 'blocked_dirty' | 'invalid_branch' | 'error'
  message: string
  dirtyFiles: string[]
  log: Array<{ cmd: string; stdout: string; stderr: string; code: number }>
}

export type GitResponse = { results: BranchResult[] }

export type BranchType = 'feature' | 'bugfix' | 'hotfix'

export type TimeTracking = {
  originalEstimate: string | null
  remainingEstimate: string | null
  timeSpent: string | null
  originalEstimateSeconds: number | null
  remainingEstimateSeconds: number | null
  timeSpentSeconds: number | null
}

export type WorklogAuthor = {
  name: string | null
  key: string | null
  displayName: string | null
  emailAddress: string | null
  accountId: string | null
}

export type WorklogEntry = {
  id: string
  author: WorklogAuthor
  started: string | null
  created: string | null
  updated: string | null
  timeSpent: string | null
  timeSpentSeconds: number
  comment: string
}

export type JiraTransition = {
  id: string
  name: string
  toName: string | null
  toCategory?: 'todo' | 'inprogress' | 'done' | 'unknown'
}

export type AssigneeTarget = {
  name?: string | null
  accountId?: string | null
  displayName?: string | null
}

export type IssueHandoffMeta = {
  issueType: string | null
  subtask: boolean
  statusName: string | null
  statusCategory?: 'todo' | 'inprogress' | 'done' | 'unknown'
  originalEstimateSeconds: number | null
  reporter: WorklogAuthor | null
  assignee?: WorklogAuthor | null
}

export type WorklogView = {
  timetracking: TimeTracking
  worklogs: WorklogEntry[]
  transitions: JiraTransition[]
  transitionError: string | null
  issueMeta?: IssueHandoffMeta
}

export type LogWorkResult = {
  worklog: WorklogEntry
  transition: { ok: true; targetName?: string } | { ok: false; error: string } | null
  assigned?: { ok: true; assignee: string } | { ok: false; error: string } | null
  autoEstimated?: { applied: boolean; estimate?: string }
  comment: { ok: true } | { ok: false; error: string } | null
  warnings: string[]
}

export type TaskCommit = {
  hash: string
  date: string
  subject: string
}

export type RepoTaskCommits = {
  repoId: string
  repoName: string
  branch: string | null
  via: 'branch' | 'grep' | 'none'
  commits: TaskCommit[]
  error: string | null
  /** Nhánh dùng để lọc commit riêng của task. */
  baseBranch?: string
}

export type TaskCommitsResponse = {
  taskKey: string
  repos: RepoTaskCommits[]
  suggestedComment: string
}

export type TimerView = {
  key: string
  elapsedSeconds: number
  runningSince?: number
  updatedAt: string
  running: boolean
  displaySeconds: number
}

export type CurrentJiraUser = {
  name: string | null
  displayName: string | null
  emailAddress: string | null
}

export type DailySource = 'fixed' | 'timer' | 'git' | 'in_progress' | 'fallback' | 'manual'

export type DailyWorkBlock = { start: string; end: string }

export type DailyFixedTask = { issueKey: string; minutes: number; comment: string }

export type DailyConfig = {
  dailyTargetHours: number
  workBlocks: DailyWorkBlock[]
  autoEnabled: boolean
  autoMode: 'remind_only' | 'auto_submit'
  triggerTime: string
  workDays: number[]
  requireActivityForAutoSubmit: boolean
  respectRemainingEstimate: boolean
  defaultAdjustEstimate: 'auto' | 'leave' | 'new'
  fixedTasks: DailyFixedTask[]
  fallbackTaskKey: string
  skipDates: string[]
  gitAuthor: string
}

export type RecommendedHandoffSummary = {
  kind: 'done' | 'review'
  targetLabel: string
  assignToReporter: boolean
}

export type DailyExistingWorklog = {
  issueKey: string
  id?: string
  summary?: string
  started: string | null
  timeSpentSeconds: number
  timeSpent?: string | null
  comment?: string
  authorDisplayName?: string | null
  remainingEstimateSeconds?: number | null
  url?: string
  author?: WorklogAuthor
  issueType?: string | null
  subtask?: boolean
  statusName?: string | null
  statusCategory?: 'todo' | 'inprogress' | 'done' | 'unknown'
  assigneeName?: string | null
  reporterName?: string | null
  recommendedHandoff?: RecommendedHandoffSummary | null
  needsTransition?: boolean
  needsAssignToReporter?: boolean
}

export type DailyDraft = {
  issueKey: string
  summary: string
  source: DailySource
  remainingEstimateSeconds: number | null
  timeSpentSeconds: number
  started: string
  comment: string
  adjustEstimate: 'auto' | 'leave' | 'new'
  warnings: string[]
  url?: string
  sourceNoteId?: string
  issueType?: string | null
  subtask?: boolean
  originalEstimateSeconds?: number | null
  reporterName?: string | null
  recommendedHandoff?: RecommendedHandoffSummary | null
  autoHandoffDefault?: boolean
}

export type DailyPlan = {
  date: string
  targetSeconds: number
  alreadyLoggedSeconds: number
  missingSeconds: number
  existingWorklogs: DailyExistingWorklog[]
  draftEntries: DailyDraft[]
  adhocNotes: AdhocPlanNote[]
  hasActivityToday: boolean
  warnings: string[]
  config: Pick<DailyConfig, 'dailyTargetHours' | 'respectRemainingEstimate' | 'defaultAdjustEstimate' | 'autoEnabled' | 'autoMode' | 'fallbackTaskKey'>
}

export type DailyHistoryEntry = {
  issueKey: string
  worklogId: string | null
  timeSpentSeconds: number
  started: string
  comment: string
  ok: boolean
  error: string | null
  reverted?: boolean
}

export type DailyHistoryRun = {
  runId: string
  date: string
  mode: 'manual' | 'auto_submit' | 'remind_only'
  executedAt: string
  status: 'submitted' | 'partial' | 'failed' | 'reverted' | 'pending_no_activity'
  warning: string | null
  entries: DailyHistoryEntry[]
}

export type SchedulerStatus = {
  lastRunDate: string | null
  status: 'idle' | 'skipped_already_full' | 'pending_no_activity' | 'reminder_ready' | 'submitted' | 'error'
  message: string | null
  alreadyLoggedSeconds: number | null
  targetSeconds: number | null
  missingSeconds: number | null
  updatedAt: string | null
  runId: string | null
  autoEnabled: boolean
  autoMode: 'remind_only' | 'auto_submit'
  triggerTime: string
  reminder: boolean
  today: string
  dueNotes: Array<{ id: string; title: string; remindAt: string }>
}

export type WorklogReportEntry = {
  worklogId: string
  issueKey: string
  summary: string
  status: string
  timeSpentSeconds: number
  started: string
  ended: string
  comment: string
  jiraUrl: string
}

export type WorklogReportDay = {
  date: string
  totalSeconds: number
  targetSeconds: number
  missingSeconds: number
  isWorkDay: boolean
  isSkipDate: boolean
  entries: WorklogReportEntry[]
}

export type WorklogReport = {
  from: string
  to: string
  dailyTargetHours: number
  targetSeconds: number
  days: WorklogReportDay[]
}

export type SprintTask = {
  key: string
  summary: string
  statusName: string
  statusCategory: string
  issueType: string
  priority: string | null
  parentKey: string | null
  parentSummary: string | null
  parentType: string | null
  originalEstimateSeconds: number
  timeSpentSeconds: number
  remainingEstimateSeconds: number
  dueDate: string | null
  isOverEstimate: boolean
  jiraUrl: string
}

export type SprintReport = {
  sprint: {
    id: number | null
    name: string
    state: string | null
    startDate: string | null
    endDate: string | null
    goal: string | null
  } | null
  totalTasks: number
  doneTasks: number
  remainingTasks: number
  totalOriginalSeconds: number
  totalLoggedSeconds: number
  totalRemainingSeconds: number
  remainingWorkDays: number
  dailyTargetHours: number
  availableCapacitySeconds: number
  isOverloaded: boolean
  tasks: SprintTask[]
}

export type NoteCategory = 'urgent' | 'todo' | 'waiting' | 'tech'
export type NoteStatus = 'todo' | 'in_progress' | 'done' | 'skipped'
export type NoteScope = 'daybook' | 'task' | 'playbook'
export type NoteKind = 'note' | 'breadcrumb' | 'debug_recipe' | 'leader_private'

export type NoteGitContext = {
  branch: string
  repoName?: string | null
  dirtyFiles?: string[]
  commitSha?: string | null
}

export type NoteDebugRecipe = {
  method: string
  url: string
  environmentName?: string | null
  status?: number | null
  durationMs?: number | null
  requestSummary?: string
  responseSnippet?: string
  curl?: string
}

export type SecretWarning = {
  type: string
  label: string
  preview: string
}

export type NoteChecklistItem = {
  id: string
  text: string
  done: boolean
}

export type DevNote = {
  id: string
  title: string
  body: string
  category: NoteCategory
  status: NoteStatus
  scope: NoteScope
  kind: NoteKind
  pinned: boolean
  linkedIssueKey: string | null
  targetMemberUsername: string | null
  tags: string[]
  checklist: NoteChecklistItem[]
  trackedSeconds: number
  runningSince: number | null
  remindAt: string | null
  reminderFired: boolean
  targetDate: string
  createdAt: string
  updatedAt: string
  completedAt: string | null
  loggedToWorklog: boolean
  queuedForWorklog?: boolean
  sortOrder?: number | null
  archived?: boolean
  gitContext?: NoteGitContext | null
  debugRecipe?: NoteDebugRecipe | null
  secretWarnings?: SecretWarning[]
  sensitiveRedacted?: boolean
  mdRelativePath?: string | null
  overdueDays: number
  displaySeconds: number
  running: boolean
}

export type AdhocPlanNote = {
  id: string
  title: string
  suggestedIssueKey: string
  suggestedSeconds: number
  suggestedComment: string
  queuedForWorklog?: boolean
}

export type NotePatch = {
  title?: string
  body?: string
  category?: NoteCategory
  status?: NoteStatus
  scope?: NoteScope
  kind?: NoteKind
  pinned?: boolean
  linkedIssueKey?: string | null
  targetMemberUsername?: string | null
  tags?: string[]
  checklist?: Array<{ id?: string; text: string; done?: boolean }>
  remindAt?: string | null
  targetDate?: string | null
  loggedToWorklog?: boolean
  queuedForWorklog?: boolean
  archived?: boolean
  gitContext?: NoteGitContext | null
  debugRecipe?: NoteDebugRecipe | null
  maskSecrets?: boolean
}

export type AppendNoteToTaskPackResult = {
  ok: true
  folderKey: string
  targetFile: 'spec.md' | 'kickoff-prompt.md'
  targetPath: string
  existed: boolean
  appendedMarkdown: string
  secretsRedacted: boolean
}

export type NoteAttachmentUploadResult = {
  ok: true
  filename: string
  url: string
  markdown: string
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp'
  sizeBytes: number
}

export type DeferRemindersResult = {
  ok: true
  deferredCount: number
  nextWorkDay: string
  nextRemindAt: string
  noteIds: string[]
}

export type StandupSummary = {
  date: string
  summary: string
  notes: Array<{ id: string; title: string; linkedIssueKey: string | null }>
  commits: string[]
}

export type LogWorkBody = {
  timeSpent?: string
  timeSpentSeconds?: number
  started: string
  comment?: string
  adjustEstimate: 'auto' | 'leave' | 'new'
  newEstimate?: string
  transitionId?: string
  autoEstimateIfMissing?: boolean
  assignToReporter?: boolean
  assignee?: AssigneeTarget
  alsoPostComment?: boolean
  commentBody?: string
}

export type UpdateWorklogBody = {
  timeSpent?: string
  timeSpentSeconds?: number
  started: string
  comment?: string
  adjustEstimate?: 'auto' | 'leave' | 'new'
  newEstimate?: string
}

export type ActivityDay = {
  date: string
  worklogSeconds: number
  commitCount: number
  commitByRepo: Record<string, number>
  noteCount: number
  isWorkDay: boolean
  isSkipDate: boolean
}

export type ActivitySummary = {
  totalWorklogSeconds: number
  totalCommits: number
  totalNotes: number
  mostActiveMonth: {
    month: string
    worklogSeconds: number
    workDaysMet: number
    commits: number
  } | null
  mostActiveCommitDay: {
    date: string
    commitCount: number
  } | null
  longestStreakDays: number
  currentStreakDays: number
}

export type BreakdownSegment = {
  id: string
  label: string
  seconds: number
  percent: number
  color: string
}

export type TodayBreakdown = {
  totalLoggedSeconds: number
  unloggedNoteSeconds: number
  segments: BreakdownSegment[]
}

export type ActivityReport = {
  from: string
  to: string
  today: string
  dailyTargetHours: number
  targetSeconds: number
  jiraOk: boolean
  jiraError: string | null
  days: ActivityDay[]
  summary: ActivitySummary
  todayBreakdown: TodayBreakdown
  todayCommits: {
    total: number
    byRepo: Record<string, number>
  }
  repos: HealthRepo[]
}

export type DailyReportConfig = {
  reporterPrefix: string
  teamName: string
  moduleName: string
  confluenceReportUrl: string
  includeCommitBullets: boolean
}

export type DailyReportDraft = {
  reportDate: string
  previousDate?: string
  yesterdayKeys: string[]
  yesterdayCustomLines: string[]
  todayKeys: string[]
  todayCustomLines: string[]
  blockerText: string
  updatedAt?: string
}

export type YesterdayReportSource = 'jira_done' | 'git_commit' | 'worklog'

export type YesterdayReportItem = {
  issueKey: string
  summary: string
  statusName: string
  statusCategory: string
  issueType: string
  priority: string | null
  jiraUrl: string
  sources: YesterdayReportSource[]
  commitCount: number
  commits: Array<{ repo: string; hash: string; subject: string }>
  worklogSeconds: number
  defaultIncluded: boolean
}

export type TriageReportItem = {
  issueKey: string
  summary: string
  statusName: string
  statusCategory: string
  issueType: string
  priority: string | null
  parentKey: string | null
  parentSummary: string | null
  originalEstimateSeconds: number
  remainingEstimateSeconds: number
  inActiveSprint: boolean
  jiraUrl: string
  defaultSelectedForToday: boolean
}

export type MorningReportResponse = {
  reportDate: string
  previousDate: string
  config: DailyReportConfig
  yesterdayItems: YesterdayReportItem[]
  yesterdayNotes: DevNote[]
  triage: {
    inProgress: TriageReportItem[]
    bugsAndReopen: TriageReportItem[]
    todoSprint: TriageReportItem[]
  }
  waitingNotes: DevNote[]
  savedDraft: DailyReportDraft | null
  warnings: string[]
}

export type PickAndStartResult = {
  ok: boolean
  key: string
  transitioned: boolean
  transition: JiraTransition | null
  availableTransitions: JiraTransition[]
  issue: TriageReportItem | null
  message: string
}

export type QaHandoffFlags = {
  hasMigrations: boolean
  hasConfigOrEnv: boolean
  hasPermissionsOrAuth: boolean
  hasUncommittedChanges: boolean
}

export type QaHandoffReport = {
  taskKey: string
  summary: string
  scopes: Array<'BE' | 'FE' | 'Other'>
  totalFiles: number
  totalAdded: number
  totalDeleted: number
  flags: QaHandoffFlags
  impactedAreas: string[]
  commitBullets: string[]
  suggestedChecklist: string[]
  repos: Array<{
    repoId: string
    repoName: string
    scope: 'BE' | 'FE' | 'Other'
    branch: string | null
    via: 'branch' | 'grep' | 'none'
    fileCount: number
    added: number
    deleted: number
    commitCount: number
    dirtyCount: number
    error: string | null
  }>
  apiEvidence?: QaApiTestEvidence | null
  renderedComment: string
}

export type DirectHandoffResult = {
  ok: boolean
  comment: { ok: boolean; error?: string } | null
  transition: { ok: boolean; targetName?: string; error?: string } | null
  assigned?: { ok: true; assignee: string } | { ok: false; error: string } | null
  warnings: string[]
}

export type ShutdownRunningTimer = {
  kind: 'task' | 'note'
  id: string
  label: string
}

export type ShutdownPendingReminder = {
  id: string
  title: string
  remindAt: string
  linkedIssueKey: string | null
}

export type ShutdownStopTimersResult = {
  ok: true
  stoppedCount: number
  stoppedTimers: ShutdownRunningTimer[]
}

export type ShutdownRepoStatus = HealthRepo & {
  lastConflict?: RepoConflictCheckResult | null
}

export type ShutdownStatus = {
  date: string
  nextWorkDay: string
  allClear: boolean
  repos: ShutdownRepoStatus[]
  dirtyRepoCount: number
  unpushedRepoCount: number
  logwork: {
    ok: boolean
    loggedSeconds: number
    targetSeconds: number
    missingSeconds: number
    complete: boolean
    error: string | null
  }
  runningTimers: ShutdownRunningTimer[]
  pendingReminders?: ShutdownPendingReminder[]
  existingCheckpoint: {
    id: string
    title: string
    body: string
    targetDate: string
    linkedIssueKey: string | null
  } | null
}

export type ShutdownCompleteResult = {
  ok: boolean
  date: string
  nextWorkDay: string
  stoppedCount: number
  checkpointNote: DevNote | null
}

export type WipRepoState = {
  repoId: string
  repoName: string
  path: string
  branch: string
  hadDirtyChanges: boolean
  stashRef: string | null
  stashMessage: string | null
  dirtyFilesCount: number
  dirtyFiles?: string[]
  includedUntracked: boolean
}

export type WipSnapshot = {
  id: string
  taskKey: string | null
  label: string
  checkpoint: string
  createdAt: string
  status: 'saved' | 'restored'
  restoredAt: string | null
  pausedTaskTimerKey: string | null
  pausedNoteTimerId: string | null
  breadcrumbNoteId?: string | null
  repos: WipRepoState[]
}

export type WipSnapshotListResponse = {
  snapshots: WipSnapshot[]
  liveRepos: HealthRepo[]
  runningTaskTimer: TimerView | null
  runningNoteTimer: DevNote | null
}

export type WipRestoreRepoResult = {
  repoId: string
  repoName: string
  branch: string
  checkedOut: boolean
  stashRestored: boolean
  stashDropped: boolean
  warning: string | null
  error: string | null
}

export type WipRestoreResult = {
  ok: boolean
  snapshot: WipSnapshot
  repoResults: WipRestoreRepoResult[]
  timerResumed: string | null
  noteTimerResumed: string | null
  warnings: string[]
}

export type ConflictStatus =
  | 'clean'
  | 'auto_mergeable'
  | 'dirty_risk'
  | 'push_diverged'
  | 'conflict'

export type RecentFileCommit = {
  hash: string
  author: string
  relativeTime: string
  subject: string
}

export type ConflictFileDetail = {
  path: string
  conflictType: string
  detail: string | null
  source: 'target' | 'upstream' | 'dirty_overlap'
  recentAuthors: RecentFileCommit[]
}

export type SuggestedGitCommand = {
  label: string
  command: string
  note: string
}

export type RepoBranchScopeInfo = {
  commitsToTarget: number
  filesToTargetCount: number
  filesToTarget: string[]
  stagingAheadOfDevelop: number
  leakWarning: string | null
}

export type RepoConflictCheckResult = {
  repoId: string
  repoName: string
  exists: boolean
  currentBranch: string | null
  targetBranch: string
  upstreamBranch: string | null
  hasUpstream: boolean
  isDirty: boolean
  dirtyFileCount: number
  behindTarget: number
  aheadTarget: number
  behindUpstream: number
  aheadUpstream: number
  status: ConflictStatus
  conflictFiles: ConflictFileDetail[]
  upstreamConflictFiles: ConflictFileDetail[]
  dirtyOverlapFiles: ConflictFileDetail[]
  branchScope?: RepoBranchScopeInfo | null
  suggestedCommands: SuggestedGitCommand[]
  fetchWarning: string | null
  error: string | null
  checkedAt: string
}

export type ConflictCheckSummary = {
  clean: number
  autoMergeable: number
  dirtyRisk: number
  pushDiverged: number
  conflict: number
}

export type ConflictCheckResponse = {
  checkedAt: string
  targetBranch: string
  summary: ConflictCheckSummary
  repos: RepoConflictCheckResult[]
}

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export type KeyValueEntry = {
  key: string
  value: string
  enabled: boolean
}

export type JwtStatus = 'empty' | 'opaque' | 'valid' | 'expiring_soon' | 'expired'

export type JwtMeta = {
  status: JwtStatus
  exp?: number
  iat?: number
  sub?: string
  remainingSeconds?: number
}

export type AuthMode = 'refresh_token' | 'credentials' | 'manual'

export type AuthMeta = {
  tokenRefreshed: boolean
  refreshRotated: boolean
  retriedAfter401: boolean
  jwtMeta: JwtMeta
}

export type ApiTestLastRun = {
  executedAt: string
  environmentId: string
  environmentName: string
  method: HttpMethod
  resolvedUrl: string
  status: number
  statusText: string
  ok: boolean
  durationMs: number
  responseHeaders: Record<string, string>
  responseBody: string
  truncated?: boolean
  error?: string | null
  requestBodyPreview?: string
  authMeta?: AuthMeta
  unresolvedVariables?: string[]
}

export type ApiTestCase = {
  id: string
  name: string
  method: HttpMethod
  url: string
  headers: KeyValueEntry[]
  queryParams: KeyValueEntry[]
  body: string
  description?: string
  source: 'swagger' | 'curl' | 'postman' | 'manual'
  swaggerOperationId?: string
  matchedFromFile?: string
  lastRun?: ApiTestLastRun | null
}

export type ApiEnvironment = {
  id: string
  name: string
  kind: 'local' | 'staging' | 'custom'
  baseUrl: string
  swaggerUrl: string
  loginUrl: string
  loginMethod: 'POST' | 'GET'
  loginContentType: 'application/json' | 'application/x-www-form-urlencoded'
  loginBodyTemplate: string
  tokenPath: string
  accessToken: string
  variables: Record<string, string> | KeyValueEntry[]
  authMode?: AuthMode
  refreshToken?: string
  refreshBodyTemplate?: string
  refreshTokenPath?: string
  autoRefresh?: boolean
  consoleCopySnippet?: string
}

export type TaskApiSuite = {
  taskKey: string
  updatedAt: string
  postmanUrl: string
  exportedCollectionPath: string | null
  cases: ApiTestCase[]
}

export type SwaggerDiscoveryResponse = {
  discovery: {
    totalOperations: number
    matchedCount: number
    hints: string[]
    cases: ApiTestCase[]
  }
  suite: TaskApiSuite
  swaggerUrl: string
  changedFileCount: number
}

export type QaApiTestEvidence = {
  postmanUrl: string | null
  exportedCollectionPath: string | null
  includeSnippets?: boolean
  cases: Array<{
    name: string
    method: HttpMethod
    url: string
    lastRun: ApiTestLastRun
  }>
}

export type AuditRange = '7d' | 'sprint' | '30d'
export type CheckState = 'pass' | 'warn' | 'fail' | 'na'

export type CheckResult = {
  state: CheckState
  label: string
  detail: string
}

export type TaskAuditChecks = {
  staging: CheckResult
  logwork: CheckResult
  qa: CheckResult
  apiTest: CheckResult
}

export type TaskAuditSummary = {
  key: string
  summary: string
  statusName: string
  statusCategory: 'todo' | 'inprogress' | 'done' | 'unknown'
  issueType: string
  updated: string | null
  url: string
  parentKey: string | null
  parentSummary: string | null
  assigneeDisplayName: string | null
  timeSpentSeconds: number
  originalEstimateSeconds: number | null
  estimateLabel: string | null
  checks: TaskAuditChecks
}

export type AuditBranchView = {
  name: string
  isCurrent: boolean
  isDefaultBranch: boolean
  isMergedToStaging: boolean
  aheadOfStaging: number
  canDeleteBranch: boolean
  deleteBlockedReason: string | null
}

export type AuditRepoDetail = {
  repoId: string
  repoName: string
  scope: 'BE' | 'FE' | 'Other'
  exists: boolean
  targetBranch: string
  stagingCommits: TaskCommit[]
  unmergedLocalCommits: TaskCommit[]
  localBranches: AuditBranchView[]
  files: Array<{ path: string; added: number; deleted: number; binary: boolean }>
  fetchWarning: string | null
  error: string | null
}

export type TaskAuditDetail = TaskAuditSummary & {
  checkedAt: string
  fetched: boolean
  targetBranch: string
  isDoneOnJira: boolean
  hasMergedBranchInStaging: boolean
  repos: AuditRepoDetail[]
  taskPack: {
    folderKey: string
    dirPath: string
    specPath: string | null
    kickoffPath: string | null
    collectionPath: string | null
  }
  links: {
    jiraUrl: string
    confluenceUrls: Array<{ url: string; title?: string }>
    figmaUrls: string[]
    postmanUrl: string | null
  }
  apiTestSummary: {
    totalCases: number
    passedCases: number
    failedCases: number
    unrunCases: number
    hasCases: boolean
  }
}

// ---------------------------------------------------------------------------
// Jira Live Sync (khớp server/src/services/jira-sync*.ts)
// ---------------------------------------------------------------------------

export const JIRA_SYNC_EVENT_TYPES = ['status_changed', 'assigned_to_me', 'comment_added', 'issue_updated'] as const
export type JiraSyncEventType = (typeof JIRA_SYNC_EVENT_TYPES)[number]
export type JiraSyncIntervalSec = 60 | 180 | 300

export type JiraSyncConfig = {
  schemaVersion: number
  enabled: boolean
  intervalSec: JiraSyncIntervalSec
  desktopNotifications: boolean
  dnd: boolean
  notifyEventTypes: JiraSyncEventType[]
}

export type JiraSyncConfigPatch = Partial<Omit<JiraSyncConfig, 'schemaVersion'>>

export type JiraSyncState = 'stopped' | 'idle' | 'polling' | 'backoff' | 'disabled' | 'demo' | 'missing_pat'

export type JiraSyncStatus = {
  state: JiraSyncState
  enabled: boolean
  visible: boolean
  intervalSec: number
  effectiveIntervalSec: number
  baselineReady: boolean
  trackedIssues: number
  lastSuccessAt: string | null
  nextPollAt: string | null
  consecutiveFailures: number
  lastError: { status: number | null; message: string } | null
}

export type JiraSyncEvent = {
  type: JiraSyncEventType
  issueKey: string
  issueSummary: string
  message: string
  fromStatus?: string
  toStatus?: string
  commentCount?: number
  notify: boolean
}

export type JiraSyncEventsPayload = {
  cycleId: number
  at: string
  events: JiraSyncEvent[]
  issueKeys: string[]
  coalesced: boolean
  summary: string | null
}

export type JiraSyncTriggerResult = {
  accepted: boolean
  reason?: 'stopped' | 'in_flight' | 'throttled' | 'rate_limited' | 'demo'
  retryAfterSec?: number
  status: JiraSyncStatus
}

export type JiraNotificationItem = {
  id: string
  type: JiraSyncEventType
  issueKey: string
  issueSummary: string
  message: string
  fromStatus?: string
  toStatus?: string
  commentCount?: number
  createdAt: string
  read: boolean
}

export type JiraNotificationsListResponse = {
  items: JiraNotificationItem[]
  unreadCount: number
}

export type LeaderModeSetting = 'auto' | 'on' | 'off'

export type LeaderMemberConfig = {
  username: string
  displayName: string
  role: string
  dailyTargetHours: number
}

export type LeaderBaUserConfig = {
  username: string
  displayName: string
}

export type LeaderThresholdsConfig = {
  staleInProgressDays: number
  staleReviewDays: number
  overloadTaskCount: number
  overloadRemainingHours: number
  dailyLogworkTargetHours: number
}

export type LeaderModeConfig = {
  mode: LeaderModeSetting
  projectKey: string
  members: LeaderMemberConfig[]
  baUsers: LeaderBaUserConfig[]
  triageJqlOverride: string
  thresholds: LeaderThresholdsConfig
}

export type LeaderPermissionFlags = {
  manageSprints: boolean
  startStopSprints: boolean
  administerProjects: boolean
  assignIssues: boolean
  editAllWorklogs: boolean
  transitionIssues: boolean
}

export type LeaderCapabilitiesSource = 'jira' | 'cache' | 'unconfigured' | 'error'

export type LeaderCapabilities = {
  mode: LeaderModeSetting
  projectKey: string
  autoDetected: boolean
  effectiveEnabled: boolean
  permissions: LeaderPermissionFlags
  actions: {
    canDispatch: boolean
    canReassign: boolean
    canTransition: boolean
    canEditAllWorklogs: boolean
  }
  source: LeaderCapabilitiesSource
  checkedAt: string
  reason: string
  error: string | null
}

export type LeaderStatusBucket = 'todo' | 'in_progress' | 'waiting_qa' | 'done'

export type CapacityLoadLevel = 'normal' | 'warning' | 'overloaded'

export type LeaderJiraUser = {
  username: string
  displayName: string
  emailAddress?: string | null
}

export type LeaderPriorityOption = {
  id: string
  name: string
}

export type LeaderTaskCard = {
  key: string
  summary: string
  issueType: string
  statusName: string
  statusCategory: string
  statusBucket: LeaderStatusBucket
  priority: string | null
  assigneeUsername: string | null
  assigneeDisplayName: string | null
  reporterUsername: string | null
  reporterDisplayName: string | null
  dueDate: string | null
  originalEstimateSeconds: number
  remainingEstimateSeconds: number
  timeSpentSeconds: number
  created: string | null
  updated: string | null
  inActiveSprint: boolean
  inOpenSprint: boolean
  sprintName?: string
  isScopeCreep: boolean
  isStale: boolean
  isStaleInProgress: boolean
  isStaleReview: boolean
  staleDays: number
  staleReason: string | null
  isOverdue: boolean
  overdueDays: number
  isDueSoon: boolean
  missingEstimate: boolean
  missingDueDate: boolean
  isMissingInput: boolean
  needsLeaderAction: boolean
  leaderActionReasons: string[]
  jiraUrl: string
}

export type LeaderHandedOffQaIssue = LeaderTaskCard & {
  currentHolderUsername: string | null
  currentHolderDisplayName: string | null
  waitingDays: number
}

export type LeaderMemberCapacity = {
  username: string
  displayName: string
  role: string
  dailyTargetHours: number
  isConfigured: boolean
  totalOpenCount: number
  inProgressCount: number
  todoCount: number
  waitingQaCount: number
  doneCount: number
  remainingSeconds: number
  spentSeconds: number
  overdueCount: number
  staleCount: number
  loadLevel: CapacityLoadLevel
  loadRatio: number
  tasks: LeaderTaskCard[]
}

export type LeaderTriageItem = LeaderTaskCard & {
  waitingHours: number
  dedupeKey: string
}

export type LeaderSprintHealth = {
  sprint: {
    id: number | null
    name: string
    state: string | null
    startDate: string | null
    endDate: string | null
    goal: string | null
  } | null
  sprintName: string | null
  sprintStartDate: string | null
  sprintEndDate: string | null
  totalTasks: number
  counts: {
    done: number
    waitingQa: number
    inProgress: number
    todo: number
  }
  scopeCreepCount: number
  scopeCreepPercent: number
  staleCount: number
  overdueCount: number
  totalRemainingSeconds: number
}

export type LeaderBoardFilter = 'all' | 'action' | 'stale' | 'overdue'

export type LeaderBottleneckSummary = {
  staleInProgressCount: number
  staleReviewCount: number
  overdueCount: number
  dueSoonCount: number
  missingInputCount: number
}

export type LeaderTodayLogworkProgress = {
  loggedMembers: number
  completeMembers: number
  totalMembers: number
  targetHours: number
  available: boolean
}

export type LeaderRhythmHighlights = {
  flowHealthPercent: number
  qaBlockedCount: number
  activeSprintCompletionPercent: number
  todayLogworkProgress: LeaderTodayLogworkProgress
}

export type LeaderBoardResponse = {
  projectKey: string
  capabilities: LeaderCapabilities
  sprintHealth: LeaderSprintHealth
  bottlenecks: LeaderBottleneckSummary
  rhythmHighlights: LeaderRhythmHighlights
  needsLeaderActionCount: number
  outsideSprintCount: number
  activeFilter: LeaderBoardFilter
  members: LeaderMemberCapacity[]
  triageQueue: LeaderTriageItem[]
  tasks: LeaderTaskCard[]
  handedOffToQaIssues: LeaderHandedOffQaIssue[]
  cache: {
    cached: boolean
    fetchedAt: string
    ttlSeconds: number
  }
  warnings: string[]
}

export type LeaderStandupDigestMode = 'standup' | 'eod'

export type LeaderStandupDigestStats = {
  doneCount: number
  handedOffCount: number
  inProgressCount: number
  blockerCount: number
  scopeCreepCount: number
  loggedMembersCount: number
  totalMembersCount: number
}

export type LeaderStandupDigestResponse = {
  projectKey: string
  date: string
  previousWorkDate: string
  mode: LeaderStandupDigestMode
  generatedAt: string
  markdown: string
  stats: LeaderStandupDigestStats
  warnings: string[]
}

export type LeaderComplianceStatus = 'complete' | 'partial' | 'missing' | 'weekend' | 'future'

export type LeaderComplianceDayColumn = {
  date: string
  weekday: number
  label: string
  isWeekend: boolean
  isToday: boolean
  isFuture: boolean
}

export type LeaderComplianceCell = {
  date: string
  loggedSeconds: number
  targetSeconds: number
  status: LeaderComplianceStatus
}

export type LeaderComplianceMemberRow = {
  username: string
  displayName: string
  role: string
  dailyTargetHours: number
  dailyTargetSeconds: number
  cells: LeaderComplianceCell[]
  totalLoggedSeconds: number
  totalTargetSeconds: number
  complianceRate: number
  completeDaysCount: number
  partialDaysCount: number
  missingDaysCount: number
  streakDays: number
}

export type LeaderOverEstimateIssue = {
  issueKey: string
  summary: string
  statusName: string
  issueType: string
  assigneeUsername: string | null
  assigneeDisplayName: string | null
  originalEstimateSeconds: number
  spentSeconds: number
  overrunSeconds: number
  overrunPercent: number
  jiraUrl: string
}

export type LeaderComplianceSummary = {
  totalLoggedSeconds: number
  totalTargetSeconds: number
  complianceRate: number
  elapsedWorkdaysCount: number
  completeCells: number
  partialCells: number
  missingCells: number
  fullyCompliantMembersCount: number
  bestStreakDays: number
  todayLoggedMembersCount: number
  todayCompleteMembersCount: number
  totalMembersCount: number
}

export type LeaderLogworkComplianceResponse = {
  projectKey: string
  from: string
  to: string
  today: string
  days: LeaderComplianceDayColumn[]
  members: LeaderComplianceMemberRow[]
  overEstimateIssues: LeaderOverEstimateIssue[]
  summary: LeaderComplianceSummary
  cache: {
    cached: boolean
    fetchedAt: string
    ttlSeconds: number
  }
  warnings: string[]
}

export type LeaderStepResult = {
  ok: boolean
  detail?: string
  error?: string
}

export type LeaderActionResult = {
  ok: boolean
  partial: boolean
  issueKey: string
  steps: {
    assign?: LeaderStepResult
    fields?: LeaderStepResult
    transition?: LeaderStepResult
    comment?: LeaderStepResult
  }
  warnings: string[]
}

export type LeaderDispatchBody = {
  assigneeUsername: string
  priorityName?: string
  dueDate?: string
  transitionId?: string
  note?: string
}

export type LeaderQuickActionBody = {
  action: 'reassign' | 'transition'
  assigneeUsername?: string
  transitionId?: string
  note?: string
}

// --- v1.3.0 Enterprise Workflow Policy, Git Guardrails & Release Manifests (DO-067..069) ---

export type WorkflowPolicy = {
  schemaVersion: 1
  enabled: boolean
  profileName: string
  workflowMode?: 'standard' | 'diverged_dev_draft'
  mrTitleFormat?: 'bracket' | 'dash'
  automationLevel?: AutomationLevel
  radar?: RadarPolicyConfig
  updatedAt?: string
  branches: {
    develop: string
    staging: string
    production: string
    allowedPrefixes: string[]
    defaultFeaturePrefix: string
    defaultBugfixPrefix: string
    conflictSuffix: string
    cleanRebuildSuffix: string
    devBranchSuffix?: string
    stagingConflictSuffix?: string
  }
  tags: {
    qcPattern: string
    prodPattern: string
  }
  jiraStatuses: {
    subtask: {
      todo: string
      inProgress: string
      done: string
    }
    story: {
      inProgress: string
      inReview: string
      readyForStaging?: string
      onStaging: string
      readyForProd: string
      done: string
      reopenedKeywords?: string[]
      cancelledKeywords?: string[]
    }
    hotfixIssueType: string
  }
  schedule: {
    timezone: string
    stagingCutoffDay: number
    stagingCutoffHour: number
    stagingCutoffMinute: number
    releaseDay: number
    releaseWindowStart: string
    releaseWindowEnd: string
    blockOnStagingCutoff: boolean
  }
  approvals: {
    minMrApprovals: number
    requireRollbackForMigration: boolean
    maxCommitAgeWarningDays: number
  }
  gitlab: {
    enabled: boolean
    baseUrl: string
    projectMappings: Record<string, string>
  }
  stgFreeze?: {
    manualOverride: boolean
    manualUnfreezeOverride?: boolean
    autoSyncFromJiraHotfix?: boolean
    reason: string
  }
  hotfixSlaMinutes?: {
    critical: number
    high: number
  }
}

export type WorkflowPolicyInput = {
  enabled?: boolean
  profileName?: string
  workflowMode?: 'standard' | 'diverged_dev_draft'
  mrTitleFormat?: 'bracket' | 'dash'
  automationLevel?: AutomationLevel
  radar?: Partial<RadarPolicyConfig>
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
  stgFreeze?: {
    manualOverride?: boolean
    reason?: string
  }
}

export type ManifestChecklist = {
  localBuildPass: boolean
  unitTestsPass: boolean
  selfTestedAc: boolean
}

export type ManifestServiceImpact = {
  repoId: string
  repoName?: string
  branch?: string
  baseBranch?: string
  headCommitSha?: string
  role?: string
  buildProfile?: string
  deployTarget?: string
  changedFilesCount?: number
  deployOrder?: number
  dependsOn?: string[]
  previousProdTag?: string | null
  qcTag?: string | null
}

export type ReleaseManifestRecord = {
  schemaVersion: 1
  issueKey: string
  parentKey?: string | null
  folderKey: string
  workspaceRootHash: string
  checklist: ManifestChecklist
  services: ManifestServiceImpact[]
  dependencyOrder: string[]
  migration: {
    hasMigration: boolean
    scripts: string[]
    rollbackSteps: string
  }
  configChange: {
    hasConfigChange: boolean
    keys: string[]
    note: string
  }
  releaseNotesInternal: string
  releaseNotesUser: string
  rollbackPlan: string
  rollbackTag?: string | null
  qcTag?: string | null
  riskLevel?: 'low' | 'medium' | 'high'
  hasDowntime?: boolean
  dependsOnIssueKey?: string | null
  dependsOnBranch?: string | null
  devMr?: {
    iid: number
    webUrl: string
    sourceBranch: string
    targetBranch: string
    repoId: string
  } | null
  stagingMr?: {
    iid: number
    webUrl: string
    sourceBranch: string
    targetBranch: string
    isDraft: boolean
    repoId: string
  } | null
  aiDraftUsed: boolean
  aiDraftWarnings: string[]
  approvedByUser: boolean
  approvedAt?: string | null
  updatedAt: string
  exportedPath?: string | null
}

export type RepoTagScanResult = {
  repoId?: string
  repoName?: string
  latestQcTag: string | null
  previousStableProdTag: string | null
  qcTags: string[]
  prodTags: string[]
  fetched: boolean
  warnings: string[]
}

export type BranchContaminationAudit = {
  branchName: string
  branchExists: boolean
  stagingRef: string | null
  developRef: string | null
  clean: boolean
  reason: 'clean' | 'develop_merged' | 'branched_from_develop' | 'missing_refs'
  suspiciousCommits: Array<{ sha: string; subject: string }>
  aheadOfStagingCount: number
  ownCommitCount: number
  recommendedAction: 'none' | 'rebuild_v2' | 'create_branch'
  warnings: string[]
}

export type WorkflowStepId = 'branch' | 'code' | 'develop' | 'manifest' | 'staging' | 'qa' | 'release'
export type WorkflowStepStatus = 'done' | 'current' | 'pending' | 'blocked'

export type WorkflowStepItem = {
  id: WorkflowStepId
  label: string
  status: WorkflowStepStatus
  detail?: string
}

export type PreflightChipAction =
  | 'create_guarded_branch'
  | 'create_conflict_branch'
  | 'rebuild_v2'
  | 'abort_git_op'
  | 'review_manifest'
  | 'audit_staging'
  | 'scan_tags'
  | 'open_settings'
  | 'start_task'
  | 'complete_subtask'
  | 'complete_subtask_and_handoff_us'
  | 'handoff_qc'
  | 'create_dev_mr'
  | 'create_stg_mr'
  | 'create_dual_mrs'
  | 'undraft_staging_mr'
  | 'replace_staging_mr'
  | 'check_dependency'
  | 'sync_dev_branch'
  | 'create_staging_conflict_branch'
  | 'promote_staging'
  | 'open_gitlab_mr'
  | 'configure_gitlab'

export type PreflightChip = {
  id: string
  label: string
  severity: 'pass' | 'warn' | 'fail'
  message: string
  action?: PreflightChipAction
  actionLabel?: string
}

export type NextBestActionKind = PreflightChipAction | 'copy_kickoff_hint'

export type NextBestAction = {
  id: string
  kind: NextBestActionKind
  label: string
  description: string
  tone: 'primary' | 'warning' | 'danger' | 'success' | 'neutral'
  disabled?: boolean
}

export type RepoWorkflowSnapshot = {
  repoId: string
  repoName: string
  repoPath: string
  exists: boolean
  expectedBranch: string
  isHotfix: boolean
  currentBranch: string | null
  branchExistsForIssue: boolean
  dirty: boolean
  dirtyFilesCount: number
  inProgress: 'merge' | 'cherry-pick' | 'rebase' | null
  conflictedFiles: string[]
  contamination: BranchContaminationAudit | null
  tagScan: RepoTagScanResult
}

export type WorkflowEntityKind = 'subtask' | 'story'

export type ParentSubtaskGate = {
  parentKey: string
  totalSubtasks: number
  doneCount: number
  remainingSubtasks: Array<{ key: string; summary: string; status: string }>
  allSubtasksDone: boolean
  isLastOpenSubtask: boolean
  canHandoffParentAfterComplete: boolean
}

export type ReopenDetectionResult = {
  reopenDetected: boolean
  reason: string | null
  verificationNeedsRefresh: boolean
}

export type TaskWorkflowState = {
  enabled: boolean
  issueKey: string
  folderKey: string
  entityKind: WorkflowEntityKind
  currentStatus: string | null
  parentKey: string | null
  isHotfix: boolean
  policySummary: {
    profileName: string
    developBranch: string
    stagingBranch: string
    productionBranch: string
    defaultFeaturePrefix: string
    defaultBugfixPrefix: string
  }
  steps: WorkflowStepItem[]
  chips: PreflightChip[]
  nextBestAction: NextBestAction | null
  secondaryActions: NextBestAction[]
  cutoff: {
    isPastCutoff: boolean
    shouldBlock: boolean
    currentWeekday: number
    currentTimeLabel: string
    cutoffTimeLabel: string
    reason: string | null
  }
  repos: RepoWorkflowSnapshot[]
  verification: {
    exists: boolean
    status: string | null
    checkedCount: number
    totalChecks: number
  }
  manifest: ReleaseManifestRecord | null
  parentSubtaskGate: ParentSubtaskGate | null
  reopen: ReopenDetectionResult
  gitlab?: {
    configured: boolean
    baseUrl: string | null
    developMr: GitLabMergeRequestInspection | null
    stagingMr: GitLabMergeRequestInspection | null
    preStagingGate: PreStagingGateResult | null
    warnings: string[]
  }
  evaluatedAt: string
}

export type WorkflowExecutionActionKind =
  | 'start_task'
  | 'complete_subtask'
  | 'complete_subtask_and_handoff_us'
  | 'handoff_qc'
  | 'create_dev_mr'
  | 'create_stg_mr'
  | 'create_dual_mrs'
  | 'undraft_staging_mr'
  | 'replace_staging_mr'
  | 'check_dependency'
  | 'sync_dev_branch'
  | 'create_staging_conflict_branch'
  | 'promote_staging'

export type WorkflowExecutionStepResult = {
  id: string
  label: string
  issueKey?: string
  status: 'done' | 'skipped' | 'failed'
  detail?: string
  error?: string
  retryable: boolean
}

export type WorkflowActionExecutionResult = {
  ok: boolean
  partialSuccess: boolean
  actionKind: WorkflowExecutionActionKind
  issueKey: string
  parentKey: string | null
  steps: WorkflowExecutionStepResult[]
  warnings: string[]
  commentRedactedCount: number
}

export type WorkflowDryRunPreflightCheck = {
  id: string
  label: string
  severity: 'pass' | 'warn' | 'fail'
  message: string
  blocking: boolean
}

export type WorkflowDryRunTransition = {
  issueKey: string
  entityLabel: string
  fromStatus: string
  toStatus: string
  transitionId: string | null
  transitionName: string | null
  willSkip: boolean
}

export type WorkflowActionDryRunPreview = {
  actionKind: WorkflowExecutionActionKind
  issueKey: string
  entityKind: WorkflowEntityKind
  currentStatus: string
  parentKey: string | null
  parentCurrentStatus: string | null
  preflightChecks: WorkflowDryRunPreflightCheck[]
  canExecute: boolean
  jiraTransitions: WorkflowDryRunTransition[]
  commentPreview: string
  commentRedactedCount: number
  subtaskGate: ParentSubtaskGate | null
  reopen: ReopenDetectionResult
  canCombineParentHandoff: boolean
  defaultCombineParentHandoff: boolean
  verification: {
    exists: boolean
    status: string | null
    checkedCount: number
    totalChecks: number
  }
  mrPreview?: {
    repoId: string
    repoName: string
    sourceBranch: string
    targetBranch: string
    isStagingTarget: boolean
    title: string
    description: string
    redactedCount: number
  } | null
  preStagingGate?: PreStagingGateResult | null
  suggestedQcTag?: string | null
}

export type GuardedBranchResult = {
  repoId?: string
  status: 'created' | 'checked_out' | 'dirty' | 'invalid_branch' | 'missing_base_ref' | 'exists' | 'error'
  branchName: string
  baseRef: string | null
  headSha: string | null
  dirtyFiles: string[]
  contamination: BranchContaminationAudit | null
  tagScan: RepoTagScanResult | null
  log: string[]
  message: string
}

export type ConflictBranchResult = {
  repoId?: string
  status: 'merged_clean' | 'conflict_ready_for_ide' | 'dirty' | 'invalid_branch' | 'missing_ref' | 'error'
  sourceBranch: string
  conflictBranch: string
  targetRef: string
  headSha: string | null
  conflictedFiles: string[]
  instructions: string[]
  log: string[]
  message: string
}

export type RebuildV2Result = {
  repoId?: string
  status: 'rebuilt_clean' | 'conflict_ready_for_ide' | 'dirty' | 'invalid_branch' | 'no_commits' | 'missing_ref' | 'error'
  sourceBranch: string
  v2Branch: string
  baseRef: string
  headSha: string | null
  appliedCommits: string[]
  pendingCommits: string[]
  conflictingCommit: string | null
  conflictedFiles: string[]
  instructions: string[]
  log: string[]
  message: string
}

export type AbortGitOperationResult = {
  repoId?: string
  status: 'aborted' | 'nothing_to_abort' | 'error'
  abortedType: 'merge' | 'cherry-pick' | 'rebase' | null
  currentBranch: string | null
  cleanAfterAbort: boolean
  message: string
}

export type StagingCommitAuditResult = {
  repoId?: string
  branchName: string
  stagingRef: string | null
  clean: boolean
  commits: Array<{
    sha: string
    shortSha: string
    subject: string
    authorDate: string
    ageDays: number
    isMerge: boolean
    matchesPrefix: boolean
    mentionsIssueKey: boolean
    warnings: string[]
  }>
  warnings: string[]
}

export type GitLabUserInfo = {
  id: number
  username: string
  name: string
  webUrl?: string
  host: string
}

export type GitLabResolvedProject = {
  projectId: string
  pathWithNamespace: string
  webUrl: string
  defaultBranch?: string
  host: string
}

export type GitLabMergeRequestInspection = {
  iid: number
  id: number
  title: string
  description: string
  state: 'opened' | 'merged' | 'closed' | string
  sourceBranch: string
  targetBranch: string
  webUrl: string
  mergeStatus?: string
  detailedMergeStatus?: string
  hasConflicts: boolean
  draft?: boolean
  mergeCommitSha: string | null
  createdAt?: string
  updatedAt?: string
  approvalsCount: number
  approvalsRequired: number
  approved: boolean
  unresolvedDiscussionsCount: number
  pipeline: {
    id: number
    status: string
    webUrl: string
  } | null
}

export type PreStagingGateCheck = {
  id: string
  label: string
  severity: 'pass' | 'warn' | 'fail'
  message: string
  blocking: boolean
}

export type PreStagingGateResult = {
  ready: boolean
  blocked: boolean
  repoPath: string
  branchName: string
  stagingRef: string | null
  stgFreezeActive: boolean
  stgFreezeReason: string | null
  pastCutoff: {
    isPastCutoff: boolean
    shouldBlock: boolean
    currentWeekday: number
    currentTimeLabel: string
    cutoffTimeLabel: string
    reason: string | null
  }
  contamination: BranchContaminationAudit
  foreignCommitsCount: number
  hasConflictInProgress: boolean
  checks: PreStagingGateCheck[]
  recommendedAction: 'create_staging_mr' | 'rebuild_v2' | 'wait_unfreeze' | 'resolve_conflicts'
  repoId?: string
}

export type GitLabStatusResponse = {
  configured: boolean
  connected: boolean
  baseUrl: string | null
  user: GitLabUserInfo | null
  error: string | null
}

export type CreateGitLabMrResult = {
  ok: boolean
  created: boolean
  repoId: string
  projectId: string
  targetKind: 'develop' | 'staging'
  mr: GitLabMergeRequestInspection
  redactedCount: number
  preStagingGate: PreStagingGateResult | null
  warnings: string[]
}

export type GitLabRevertResult = {
  ok?: boolean
  mrIid: number
  webUrl: string
  branchName: string
  revertedCommitSha: string
}

export type DependencyCheckResult = {
  repoId?: string
  hasDivergence: boolean
  stagingRef: string | null
  developRef: string | null
  changedFiles: Array<{ status: string; path: string }>
  developOnlyCommits: Array<{ sha: string; subject: string }>
  fileOwners: Array<{ file: string; sha: string; author: string; summary: string }>
  warnings: string[]
}

export type CherryPickDevResult = {
  repoId?: string
  status: 'synced' | 'up_to_date' | 'conflict' | 'dirty' | 'in_progress' | 'missing_refs' | 'error'
  sourceBranch: string
  devBranch: string
  developRef: string | null
  baseRef: string | null
  appliedCommits: string[]
  skippedCommits: string[]
  conflictedFiles: string[]
  headSha: string | null
  log: string[]
}

export type StagingConflictBranchResult = {
  repoId?: string
  status: 'created' | 'conflict' | 'dirty' | 'in_progress' | 'missing_refs' | 'error'
  sourceBranch: string
  stagingConflictBranch: string
  stagingRef: string | null
  conflictedFiles: string[]
  headSha: string | null
  log: string[]
}

export type PreUndraftAuditResult = {
  repoId?: string
  activeBranch: string
  isUsingStagingConflictBranch: boolean
  stagingRef: string | null
  developRef: string | null
  developCommits: Array<{ sha: string; subject: string }>
  stagingPendingCommits: Array<{ sha: string; subject: string }>
  missingOnStagingFromDevelop: Array<{ sha: string; subject: string }>
  touchedFiles: string[]
  mergeTreeSupported: boolean
  mergeTreeConflict: boolean
  stagingVsDevelopDiffs: Array<{ status: string; path: string }>
  stackReminders: string[]
  readyToUndraft: boolean
  blockingReasons: string[]
  warnings: string[]
}

export type CreateDualMrsResult = {
  ok: boolean
  issueKey: string
  repoId: string
  projectId: string
  devBranch: string
  sourceBranch: string
  devMr: GitLabMergeRequestInspection
  stagingMr: GitLabMergeRequestInspection
  jiraCommented: boolean
  redactedCount: number
  warnings: string[]
}

export type UndraftStagingMrResult = {
  ok: boolean
  issueKey: string
  repoId: string
  mr: GitLabMergeRequestInspection
  audit: PreUndraftAuditResult
}

export type ReplaceStagingMrResult = {
  ok: boolean
  issueKey: string
  repoId: string
  newMr: GitLabMergeRequestInspection
  closedOldMr: GitLabMergeRequestInspection | null
  jiraCommented: boolean
  warnings: string[]
}

// --- v1.3.2 Live Task Radar & Event Watchers ---

export type AutomationLevel = 'copilot' | 'smart_auto'

export type RadarPolicyConfig = {
  artifactPollEnabled: boolean
  artifactPollIntervalMs: number
  staleDraftWarningDays: number
  autoFetchOnStatusChange: boolean
  autoRecheckOnCommit: boolean
}

export type PipelineAlertFlag =
  | 'dev_drift'
  | 'missing_code_risk'
  | 'ai_proof_missing'
  | 'draft_stale'
  | 'reopen_pending'
  | 'dependency_blocked'
  | 'staging_conflict'

export type PipelineBucket = 'active' | 'done_cleanup'

export type PipelineRepoStatus = {
  repoId: string
  repoName: string
  role: string
  rootBranch: string | null
  devBranch: string | null
  inProgressGitOp: 'merge' | 'cherry-pick' | 'rebase' | null
  hasConflict: boolean
  unappliedDevCommits: number
  missingOnStagingCount: number
  stagingVsDevelopDiffCount: number
  mergeTreeConflict: boolean
  preUndraftReady: boolean
  blockingReasons: string[]
}

export type PipelineNextAction = {
  kind:
    | 'create_staging_conflict_branch'
    | 'sync_dev_branch'
    | 'check_dependency'
    | 'undraft_staging_mr'
    | 'create_dual_mrs'
    | 'review_manifest'
    | 'audit_staging'
    | 'open_workspace'
  label: string
  tone: 'primary' | 'warning' | 'danger' | 'success' | 'neutral'
  focusAction?: string
}

export type PipelineTaskRow = {
  issueKey: string
  parentKey: string | null
  folderKey: string
  summary: string
  jiraStatus: string
  jiraStatusCategory: string | null
  bucket: PipelineBucket
  dependsOnIssueKey: string | null
  repos: PipelineRepoStatus[]
  aiArtifacts: {
    hasVerificationReport: boolean
    hasHandover: boolean
    verdict: 'PASS' | 'PARTIAL' | 'BLOCKED' | 'MISSING'
    checks: { build: boolean; test: boolean; runtime: boolean; edgeCases: boolean }
    uiNotTested: boolean
    visualProofCount: number
    summaryExcerpt?: string
    locked: boolean
  }
  mrs: {
    devMr: ReleaseManifestRecord['devMr'] | null
    stagingMr: ReleaseManifestRecord['stagingMr'] | null
    draftAgeDays: number | null
  }
  flags: PipelineAlertFlag[]
  needsAction: boolean
  nextAction: PipelineNextAction
  updatedAt: string
}

export type PipelineSummaryResponse = {
  enabled: boolean
  automationLevel: AutomationLevel
  stgFreeze: {
    active: boolean
    source: string | null
    reason: string | null
    activeHotfixes: Array<{ issueKey: string; summary: string; status: string; severity: 'critical' | 'high'; createdAt?: string | null }>
  }
  activeCount: number
  doneCleanupCount: number
  needsActionCount: number
  flagCounts: Record<PipelineAlertFlag, number>
  lastScannedAt: string
}

export type PipelineRadarResponse = PipelineSummaryResponse & {
  rows: PipelineTaskRow[]
  visible: boolean
}

export type PromoteStagingResult = WorkflowActionExecutionResult & {
  qcTag: string
}

// --- v1.3.3 Phase 4: Release & Hotfix Hub, Production DoR & Bulk [Build] Subtasks (DO-074) ---

export type DorStatus = 'ready' | 'warning' | 'blocked'

export type DorCheckItem = {
  id: string
  label: string
  severity: 'pass' | 'warn' | 'fail'
  blocking: boolean
  message: string
}

export type DorEvaluation = {
  score: number
  status: DorStatus
  checks: DorCheckItem[]
  missingFields: string[]
}

export type ReleaseCandidateStoryView = {
  issueKey: string
  summary: string
  status: string
  issueType: string
  url: string | null
  assigneeName: string | null
  sprintName: string | null
  updatedAt: string | null
  manifest: ReleaseManifestRecord | null
  verificationStatus: string | null
  dor: DorEvaluation
  missingFields: string[]
}

export type AggregatedMigrationEntry = {
  issueKey: string
  scripts: string[]
  rollbackSteps: string
}

export type AggregatedConfigEntry = {
  issueKey: string
  keys: string[]
  note: string
}

export type AggregatedReleaseService = {
  serviceKey: string
  serviceName: string
  repoId: string
  repoPath: string | null
  role: string | null
  issueKeys: string[]
  branch: string | null
  commitHash: string | null
  qcTag: string | null
  previousProdTag: string | null
  buildProfile: string | null
  deployTarget: string | null
  deployOrder: number | null
  dependsOn: string[]
  migrations: AggregatedMigrationEntry[]
  envOrConfigChanges: AggregatedConfigEntry[]
  releaseNotesInternal: string[]
  releaseNotesUser: string[]
  dor: DorEvaluation
}

export type DependencyIssue = {
  type: 'cycle' | 'order_conflict' | 'external_dependency'
  severity: 'fail' | 'warn'
  services: string[]
  message: string
}

export type ReleaseReadinessResponse = {
  sprintName: string | null
  schedule: {
    cutoff: {
      isPastCutoff: boolean
      shouldBlock: boolean
      currentWeekday: number
      currentTimeLabel: string
      cutoffTimeLabel: string
      reason: string | null
    }
    releaseDayLabel: string
    releaseWindow: string
    stgFreezeActive: boolean
    stgFreezeReason: string | null
  }
  cache: {
    cached: boolean
    fetchedAt: string
    ttlSeconds: number
  }
  readyForProd: ReleaseCandidateStoryView[]
  onStagingWatch: ReleaseCandidateStoryView[]
  services: AggregatedReleaseService[]
  dependencyIssues: DependencyIssue[]
  summary: {
    readyForProdCount: number
    onStagingCount: number
    readyServicesCount: number
    blockedServicesCount: number
    warningServicesCount: number
  }
  warnings: string[]
}

export type ReleaseServiceInlinePatch = {
  serviceName: string
  repoId?: string
  deployOrder?: number | null
  buildProfile?: string
  deployTarget?: string
  dependsOn?: string[]
  previousProdTag?: string | null
  qcTag?: string | null
  headCommitSha?: string
}

export type ReleaseManifestProdPatch = {
  previousProdTag?: string | null
  qcTag?: string | null
  releaseNotesInternal?: string
  releaseNotesUser?: string
  rollbackPlan?: string
  riskLevel?: 'low' | 'medium' | 'high'
  hasDowntime?: boolean
  dependsOnIssueKey?: string | null
  dependsOnBranch?: string | null
  devMr?: {
    iid: number
    webUrl: string
    sourceBranch: string
    targetBranch: string
    repoId: string
  } | null
  stagingMr?: {
    iid: number
    webUrl: string
    sourceBranch: string
    targetBranch: string
    isDraft: boolean
    repoId: string
  } | null
  approvedByUser?: boolean
  migration?: {
    hasMigration?: boolean
    scripts?: string[]
    rollbackSteps?: string
  }
  configChange?: {
    hasConfigChange?: boolean
    keys?: string[]
    note?: string
  }
  servicePatch?: ReleaseServiceInlinePatch
}

export type BuildSubtaskPreviewItem = {
  serviceKey: string
  serviceName: string
  issueKeys: string[]
  deployOrder: number | null
  qcTag: string | null
  previousProdTag: string | null
  summary: string
  description: string
  redactedCount: number
  alreadyExists: boolean
  existingKey: string | null
  dorStatus: DorStatus
}

export type BuildSubtasksPreviewResponse = {
  parentIssueKey: string
  meta: SubtaskCreateMeta
  items: BuildSubtaskPreviewItem[]
  dependencyIssues: DependencyIssue[]
  redactedCount: number
}

export type BuildSubtaskExecutionItem = {
  serviceName: string
  summary: string
  status: 'created' | 'skipped' | 'failed'
  issueKey?: string
  url?: string
  error?: string
  retryable: boolean
}

export type BuildSubtasksExecutionResult = {
  ok: boolean
  partialSuccess: boolean
  parentIssueKey: string
  createdCount: number
  skippedCount: number
  failedCount: number
  items: BuildSubtaskExecutionItem[]
  redactedCount: number
  warnings: string[]
}

export type ProdDeployPackResult = {
  ok: boolean
  title: string
  markdown: string
  redactedCount: number
  publishedIssueKey: string | null
}

// --- v1.3.4 Phase 5: Hotfix Command Mode, STG Freeze Live Sync, Rollback & Post-Mortem (DO-075, DO-076) ---

export type HotfixSeverity = 'critical' | 'high'

export type HotfixMandatoryMeta = {
  reason: string
  impact: string
  linkedBug: string
  expeditedReason: string
  followupIssueKey?: string | null
}

export type HotfixSlaStatus = {
  severity: HotfixSeverity
  targetMinutes: number
  elapsedMinutes: number
  remainingMinutes: number
  status: 'on_track' | 'warning' | 'breached'
  startedAt: string
  deadlineIso: string
}

export type LiveHotfixTicket = {
  issueKey: string
  summary: string
  status: string
  severity: HotfixSeverity
  createdAt: string
  url?: string | null
}

export type EffectiveStgFreezeState = {
  active: boolean
  source: 'manual' | 'jira_live_sync' | 'both' | 'none'
  overriddenOff: boolean
  manualOverride: boolean
  manualUnfreezeOverride: boolean
  autoSyncFromJiraHotfix: boolean
  reason: string | null
  activeHotfixKeys: string[]
  activeHotfixes: LiveHotfixTicket[]
}

export type ActiveHotfixItemView = {
  issueKey: string
  summary: string
  status: string
  severity: HotfixSeverity
  createdAt: string
  url: string | null
  sla: HotfixSlaStatus
  manifest: ReleaseManifestRecord | null
  hotfixMeta: HotfixMandatoryMeta | null
  mandatoryValidation: {
    valid: boolean
    missingFields: Array<'reason' | 'impact' | 'linkedBug' | 'expeditedReason'>
  }
}

export type RollbackCandidateSummary = {
  issueKey: string
  updatedAt: string
  servicesCount: number
  hasMigration: boolean
  previousProdTag: string | null
  qcTag: string | null
}

export type HotfixOverviewResponse = {
  enabled: boolean
  effectiveStgFreeze: EffectiveStgFreezeState
  activeHotfixes: ActiveHotfixItemView[]
  rollbackCandidates: RollbackCandidateSummary[]
  repos: Array<{ id: string; name: string; path: string }>
}

export type BackportBranchStatusItem = {
  key: 'production' | 'staging' | 'develop'
  ref: string
  merged: boolean
  detectionMethod: 'ancestor' | 'cherry_pick_key' | 'none'
  matchedCommitSha?: string | null
  openMr?: {
    iid: number
    webUrl: string
    state: string
  } | null
}

export type ThreeWayBackportInspection = {
  repoId: string | null
  repoPath: string
  issueKey: string | null
  commitHash: string | null
  complete3Way: boolean
  branches: BackportBranchStatusItem[]
  warnings: string[]
}

export type CreateBackportMrResult = {
  ok: boolean
  created: boolean
  targetBranchKey: 'staging' | 'develop'
  targetBranch: string
  mr: {
    iid: number
    title: string
    webUrl: string
    state: string
    sourceBranch: string
    targetBranch: string
  } | null
  fallbackCommand: string | null
  redactedCount: number
  warnings: string[]
}

export type RollbackServiceRow = {
  rollbackOrder: number
  deployOrder: number | null
  serviceName: string
  repoId: string
  deployTarget: string | null
  currentTag: string | null
  previousProdTag: string | null
  hasMigration: boolean
  migrationRollback: string | null
}

export type RollbackRunbookResult = {
  issueKey: string
  servicesOrderedForRollback: RollbackServiceRow[]
  missingPreviousProdTags: string[]
  missingMigrationRollbacks: string[]
  markdown: string
  redactedCount: number
}

export type FollowupRootCauseResult = {
  ok: boolean
  partialSuccess: boolean
  hotfixIssueKey: string
  createdKey: string
  createdUrl: string | null
  linked: boolean
  linkWarning: string | null
  redactedCount: number
}

export type PostMortemPlaybookResult = {
  ok: boolean
  noteId: string
  title: string
  mdRelativePath: string | null
  markdown: string
  redactedCount: number
}

// ============================================================================
// Google Ecosystem Bridge (Wave 4A: DO-019, DO-027, DO-028)
// ============================================================================

export type WorkspaceProviderKind = 'atlassian' | 'google_workspace'
export type OriginKind = 'atlassian' | 'jira' | 'confluence' | 'google_workspace' | 'local'

export type WorkspaceProviderBinding = {
  workspaceRootHash: string
  provider: WorkspaceProviderKind
  updatedAt: string
}

export type GoogleBridgeSheetsConfig = {
  spreadsheetId: string
  sheetTabName: string
  headerRow: number
  columns: {
    taskId: string
    title: string
    status: string
    priorityScore: string
    branchPrTag: string
    acNotes: string
    docSectionRef: string
  }
  dorColumns: {
    objectiveAndNonScope: string
    targetFilesOrModules: string
    acceptanceCriteriaAndEdgeCases: string
    agentMode: string
  }
}

export type GoogleBridgeConfigView = {
  schemaVersion: 1
  enabled: boolean
  oauthClientId: string
  effectiveClientIdConfigured: boolean
  maskedClientId: string | null
  hasClientSecret: boolean
  maskedClientSecret: string | null
  appModeHint: 'testing' | 'production'
  sheets: GoogleBridgeSheetsConfig
  docs: {
    specDocId: string
    appendProgressLog: boolean
  }
  sanitizer: {
    strictBlockOnResidualSecret: boolean
    blockedPatterns: string[]
  }
  authMeta: {
    email: string | null
    scopes: string[]
    connectedAt: string | null
    expiresAt: string | null
    needsReconnect: boolean
  }
  updatedAt?: string
}

export type GoogleBridgeConfigPatch = {
  enabled?: boolean
  oauthClientId?: string
  oauthClientSecret?: string
  clearOauthClientSecret?: boolean
  appModeHint?: 'testing' | 'production'
  sheets?: Partial<Omit<GoogleBridgeSheetsConfig, 'columns' | 'dorColumns'>> & {
    columns?: Partial<GoogleBridgeSheetsConfig['columns']>
    dorColumns?: Partial<GoogleBridgeSheetsConfig['dorColumns']>
  }
  docs?: Partial<GoogleBridgeConfigView['docs']>
  sanitizer?: Partial<GoogleBridgeConfigView['sanitizer']>
}

export type GoogleVaultMode = 'dpapi' | 'session_memory_only' | 'unavailable'

export type GoogleOAuthStatus = {
  connected: boolean
  email: string | null
  scopes: string[]
  connectedAt: string | null
  expiresAt: string | null
  needsReconnect: boolean
  appModeHint: 'testing' | 'production'
  vaultMode: GoogleVaultMode
  testingTokenCheck: {
    expired: boolean
    warningSoon: boolean
    daysElapsed: number | null
    remainingHours: number | null
  }
  clientIdConfigured: boolean
  pendingAuthInProgress: boolean
}

export type GoogleAgentMode = 'auto-safe' | 'supervised' | 'supervised-strict'

export type GoogleDoRFieldKey =
  | 'objectiveAndNonScope'
  | 'targetFilesOrModules'
  | 'acceptanceCriteriaAndEdgeCases'
  | 'agentMode'

export type GoogleTaskDoREvaluation = {
  dorPassed: boolean
  passedCount: number
  totalRequired: 4
  missingFields: GoogleDoRFieldKey[]
  isNonGoal: boolean
  extracted: {
    objectiveAndNonScope: string
    targetFilesOrModules: string
    acceptanceCriteriaAndEdgeCases: string
    agentMode: GoogleAgentMode | null
  }
}

export type GoogleBacklogTaskRow = {
  rowNumber: number
  taskId: string
  title: string
  status: string
  priorityScore: number | null
  branchPrTag: string
  acNotes: string
  docSectionRef: string
  originKind: 'google_workspace'
  dor: GoogleTaskDoREvaluation
}

export type GoogleBacklogResponse = {
  spreadsheetId: string
  sheetTabName: string
  cached: boolean
  fetchedAt: string
  totalCount: number
  readyCount: number
  testingCount: number
  dorFailedCount: number
  tasks: GoogleBacklogTaskRow[]
}

export type PullGoogleSpecResult = {
  taskId: string
  specPath: string
  dorStatusPath: string
  preservedExecutionNotes: boolean
  dor: GoogleTaskDoREvaluation
  specMarkdown: string
}

export type GoogleSheetCellDiff = {
  field: 'status' | 'branchPrTag' | 'acNotes'
  column: string
  cellRef: string
  previousValue: string
  nextValue: string
}

export type SyncGoogleResultDryRunResponse = {
  dryRun: true
  taskId: string
  rowNumber: number
  sheetTabName: string
  cellDiffs: GoogleSheetCellDiff[]
  docAppendPreview: string | null
  redactedCount: number
  residualSecrets: Array<{ type: string; label: string; preview: string }>
  blocked: boolean
}

export type SyncGoogleStepOutcome = {
  id: 'sheets_update' | 'docs_append'
  label: string
  status: 'succeeded' | 'failed' | 'skipped'
  detail: string
  retryable: boolean
}

export type SyncGoogleResultExecuteResponse = {
  dryRun: false
  ok: boolean
  partialSuccess: boolean
  taskId: string
  rowNumber: number
  steps: SyncGoogleStepOutcome[]
  warnings: string[]
  redactedCount: number
}

// ============================================================================
// v1.5.0 Antigravity MCP Bridge, Worktree Scheduler & Self-Evolving Loop
// ============================================================================

export type McpScheduleStatus =
  | 'scheduled'
  | 'ready_for_dispatch'
  | 'dor_blocked'
  | 'completed'
  | 'error'

export type McpScheduleEntry = {
  id: string
  taskId: string
  scheduledAt: string
  enabled: boolean
  status: McpScheduleStatus
  missingFields: string[]
  lastRunAt: string | null
  worktreePath: string | null
  branchName: string | null
  message: string | null
  createdAt: string
}

export type McpManagedWorktreeRecord = {
  taskId: string
  repoId: string
  repoName: string
  repoPath: string
  worktreePath: string
  branchName: string
  baseRef: string
  agentMode: GoogleAgentMode | null
  dispatchMode: 'auto_safe_ready' | 'supervised_1click_only'
  createdAt: string
  lastReportedAt: string | null
}

export type McpInspectedWorktree = {
  path: string
  branch: string | null
  headSha: string | null
  repoId: string
  repoName: string
  repoPath: string
  isMainWorktree: boolean
  isManaged: boolean
  taskId: string | null
  dirty: boolean
  dirtyFiles: string[]
}

export type McpPendingLesson = {
  id: string
  taskId: string
  title: string
  body: string
  tags: string[]
  verificationStatus: 'PASS'
  testsPassed: number
  testsTotal: number
  zeroLeakPassed: true
  commitSha: string
  proposedAt: string
  status: 'pending' | 'approved' | 'dismissed'
  approvedNoteId: string | null
}

export type McpTaskReportRecord = {
  id: string
  taskId: string
  commitSha: string
  prUrl: string | null
  testsPassed: number
  testsTotal: number
  zeroLeakPassed: boolean
  verificationStatus: 'PASS' | 'PARTIAL' | 'BLOCKED'
  summary: string
  sheetSyncStatus: 'not_requested' | 'preview_only' | 'synced' | 'blocked' | 'failed'
  sheetSyncDetail: string | null
  redactedCount: number
  reportedAt: string
}

export type McpOrchestratorState = {
  schemaVersion: 1
  enabled: boolean
  autoSyncReportToSheets: boolean
  worktreeBaseDir: string
  allowedAutoSafe: boolean
  schedules: McpScheduleEntry[]
  worktrees: McpManagedWorktreeRecord[]
  pendingLessons: McpPendingLesson[]
  lastReports: McpTaskReportRecord[]
  updatedAt?: string
}

export type McpOrchestratorConfigPatch = {
  enabled?: boolean
  autoSyncReportToSheets?: boolean
  worktreeBaseDir?: string
  allowedAutoSafe?: boolean
}

export type McpReadyTaskItem = {
  taskId: string
  title: string
  status: string
  priorityScore: number | null
  branchPrTag: string
  originKind: 'google_workspace' | 'local'
  agentMode: GoogleAgentMode | null
  dor: GoogleTaskDoREvaluation
  dispatchEligibility: 'auto_safe_ready' | 'manual_1click_only' | 'dor_blocked'
}

export type McpReadyTasksResponse = {
  enabled: boolean
  provider: WorkspaceProviderKind
  totalCount: number
  readyCount: number
  autoSafeReadyCount: number
  tasks: McpReadyTaskItem[]
  note?: string
}

export type PrepareMcpWorktreeResponse = {
  taskId: string
  repoId: string
  repoName: string
  repoPath: string
  worktreePath: string
  branchName: string
  baseRef: string
  reused: boolean
  runtimeHints: {
    recommendedPort: 0
    demoMode: true
    isolatedHomeDir: string
    envCommandHint: string
  }
  agentMode: GoogleAgentMode | null
  dispatchMode: 'auto_safe_ready' | 'supervised_1click_only'
  autoDispatchAllowed: boolean
  dor: GoogleTaskDoREvaluation
  dispatchPrompt: string
}

export type McpClientConfigSnippet = {
  entryPath: string
  command: string
  args: string[]
  env: Record<string, string>
  mcpServersJson: string
}
