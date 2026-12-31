import crypto from 'node:crypto'
import zlib from 'node:zlib'
import type express from 'express'
import { createEventStreamHandler } from '../routes/sync.route'
import { EventHub } from '../services/event-hub'
import { applyJiraSyncConfigPatch, defaultJiraSyncConfig } from '../services/jira-sync-config.service'
import type { JiraNotificationItem } from '../services/jira-notifications.service'
import { ApiError } from '../utils/http'
import type { JiraSyncStatus } from '../services/jira-sync.service'
import { buildDemoFixtures } from './demo-fixtures'
import { applyLeaderBoardFilter, type LeaderBoardFilter } from '../utils/leader-board'
import { parseSmartNoteCapture } from '../utils/note-parser'
import { detectSecrets, redactText } from '../utils/secret-guard'
import {
  assertSafeAttachmentFilename,
  buildAttachmentFilename,
  parseNoteAttachmentPayload,
  type AllowedAttachmentMime,
} from '../utils/note-attachments'
import { buildNoteSearchDocument, matchSearchDocument } from '../services/notes-logic'
import { isNoteReminderPendingToday, type NoteView } from '../services/notes.service'
import type { WipSnapshot } from '../services/wip-snapshot.service'
import { formatJiraDcTimestamp } from '../utils/jira-time'
import { nextWorkDayIso } from '../utils/jira-sprint'
import { jiraEstimateToSeconds, normalizeJiraEstimate, type BulkSubtaskItemInput, type BulkSubtaskItemResult } from '../utils/us-breakdown'
import { normalizeRepoRuntime, repoRuntimeSchema, type RepoRuntimeConfig } from '../config'
import {
  assertSafeScreenshotFilename,
  isBugLikeIssue,
  parseVerificationReportMarkdown,
  renderKickoff,
  renderSpec,
  type PromptProfile,
  type RepoWithRuntime,
  type TaskPackInput,
} from '../services/taskpack.service'
import {
  buildRelatedContextMarkdown,
  findRelatedAiTasks,
  type RelatedTaskMatch,
} from '../utils/task-graph'
import {
  buildMergedSubtaskDescription,
  buildMergedSubtaskSummary,
  pickCloseMergeTransition,
  sumSubtaskOriginalEstimateSeconds,
  sumSubtaskOriginalEstimates,
  type MergeSourceActionResult,
  type MergeSubtaskPreviewSource,
} from '../utils/merge-subtasks'
import {
  createDefaultWorkflowPolicy,
  isBranchAllowedByPolicy,
  validateWorkflowPolicy,
  type WorkflowPolicy,
} from '../utils/workflow-policy'
import {
  assertCloudSyncAllowed,
  CrossProviderSyncBlockedError,
  type OriginKind,
  type WorkspaceProviderBinding,
} from '../providers/workspace-provider'
import {
  createDefaultGoogleBridgeConfig,
  mergeGoogleBridgeConfig,
  type GoogleBridgeConfig,
  type GoogleBridgeConfigPatch,
} from '../utils/google-bridge-config'
import { sanitizeCloudPayload } from '../utils/cloud-sanitizer'
import { evaluateGoogleTaskDoR } from '../utils/google-task-dor'
import {
  createDefaultMcpOrchestratorState,
  mergeMcpOrchestratorConfig,
  type McpOrchestratorConfigPatch,
  type McpOrchestratorState,
} from '../utils/mcp-orchestrator-config'
import {
  assertNoForbiddenAutonomousAction,
  buildWorktreeBranchName,
} from '../services/worktree-runner.service'
import { formatSheetA1Cell } from '../connectors/google-workspace.connector'
import { buildBranchSlug } from '../utils/slugify'
import type { ReleaseManifestRecord } from '../services/release-manifest.service'
import type { InProgressGitOperation } from '../services/git-guard.service'
import {
  resolveTaskWorkflowState,
  type RepoWorkflowSnapshot,
} from '../services/workflow-state.service'
import {
  classifyWorkflowEntity,
  evaluateSubtaskCompletionGate,
  type ParentSubtaskGate,
} from '../utils/jira-workflow-machine'
import {
  buildActionDryRunPreview,
  completeSubtaskAction,
  createGitLabMrAction,
  handoffStoryToQcAction,
  promoteToStagingAction,
  revertGitLabMrAction,
  startWorkflowTask,
  type WorkflowActionsDeps,
  type WorkflowExecutionActionKind,
} from '../services/workflow-actions.service'
import {
  createBuildSubtasks,
  generateProdDeployPack,
  getReleaseReadiness,
  previewBuildSubtasks,
  type ReleaseManifestProdPatch,
  type ReleasePackIo,
} from '../services/release-pack.service'
import {
  buildPostMortemMarkdown,
  buildRollbackRunbookMarkdown,
  computeHotfixSlaStatus,
  resolveEffectiveStgFreeze,
  validateHotfixMandatoryFields,
  type BackportBranchStatusItem,
  type HotfixMandatoryMeta,
  type HotfixSeverity,
  type LiveHotfixTicket,
} from '../utils/hotfix-rules'
import {
  getHotfixOverview,
  type HotfixServiceIo,
} from '../services/hotfix.service'
import type { ExistingSubtaskSummary } from '../utils/us-breakdown'
import type { GitLabMergeRequestInspection } from '../connectors/gitlab.connector'
import type { PreStagingGateResult } from '../services/git-guard.service'
import type { JiraTransition, TaskContext, WorklogAuthor } from '../services/jira.service'

function demoJiraSyncStatus(): JiraSyncStatus {
  const config = defaultJiraSyncConfig()
  return {
    state: 'demo',
    enabled: config.enabled,
    visible: true,
    intervalSec: config.intervalSec,
    effectiveIntervalSec: config.intervalSec,
    baselineReady: false,
    trackedIssues: 0,
    lastSuccessAt: null,
    nextPollAt: null,
    consecutiveFailures: 0,
    lastError: null,
  }
}

function demoJiraNotifications(): { items: JiraNotificationItem[]; unreadCount: number } {
  const now = Date.now()
  const items: JiraNotificationItem[] = [
    {
      id: 'demo-notif-1',
      type: 'comment_added',
      issueKey: 'ACME-1042',
      issueSummary: 'Implement Batch Receipt API & Idempotency Guard',
      message: 'Có 1 bình luận mới từ QA',
      commentCount: 4,
      createdAt: new Date(now - 4 * 60_000).toISOString(),
      read: false,
    },
    {
      id: 'demo-notif-2',
      type: 'status_changed',
      issueKey: 'ACME-1048',
      issueSummary: 'Fix warehouse stock decimal rounding on goods receipt',
      message: 'Chờ kiểm → Re-open',
      fromStatus: 'Chờ kiểm',
      toStatus: 'Re-open',
      createdAt: new Date(now - 22 * 60_000).toISOString(),
      read: false,
    },
    {
      id: 'demo-notif-3',
      type: 'assigned_to_me',
      issueKey: 'ACME-1051',
      issueSummary: 'Export daily warehouse reconciliation report (CSV)',
      message: 'Vừa được giao cho bạn',
      createdAt: new Date(now - 2 * 3600_000).toISOString(),
      read: true,
    },
  ]
  return { items, unreadCount: items.filter((item) => !item.read).length }
}

// Hub riêng không bao giờ publish: client Demo vẫn mở được stream mà không nhận sự kiện Jira thật.
const demoEventStream = createEventStreamHandler({ hub: new EventHub(), initialStatus: demoJiraSyncStatus })

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i]!
    for (let k = 0; k < 8; k += 1) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0)
    }
  }
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii')
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([len, typeBuf, data, crcBuf])
}

/** Tạo nhanh ảnh PNG wireframe khung điện thoại nhẹ cho Demo Mode (không cần lưu file nhị phân trong repo). */
function buildDemoMobileScreenshotPng(variant: 'initial' | 'loaded'): Buffer {
  const w = 180
  const h = 320
  const stride = w * 4 + 1
  const raw = Buffer.alloc(stride * h)
  const fillPixel = (x: number, y: number, r: number, g: number, b: number) => {
    const off = y * stride + 1 + x * 4
    raw[off] = r
    raw[off + 1] = g
    raw[off + 2] = b
    raw[off + 3] = 255
  }
  for (let y = 0; y < h; y += 1) {
    raw[y * stride] = 0 // filter type 0
    for (let x = 0; x < w; x += 1) {
      // Nền trắng sạch
      let r = 255
      let g = 255
      let b = 255
      // Status bar + header
      if (y < 22) {
        r = 24
        g = 24
        b = 27
      } else if (y < 52) {
        r = 245
        g = 245
        b = 245
      } else if (x >= 14 && x < w - 14 && y >= 68 && y < 120) {
        // Card 1
        r = variant === 'loaded' ? 240 : 244
        g = variant === 'loaded' ? 253 : 244
        b = variant === 'loaded' ? 244 : 245
      } else if (x >= 14 && x < w - 14 && y >= 134 && y < 186) {
        // Card 2
        r = 244
        g = 244
        b = 245
      } else if (variant === 'loaded' && x >= 14 && x < w - 14 && y >= 200 && y < 248) {
        // Card 3 chỉ hiện ở màn đã tải dữ liệu
        r = 239
        g = 246
        b = 255
      } else if (x >= 20 && x < w - 20 && y >= h - 46 && y < h - 18) {
        // Nút CTA chính
        r = variant === 'loaded' ? 29 : 24
        g = variant === 'loaded' ? 139 : 24
        b = variant === 'loaded' ? 241 : 27
      }
      fillPixel(x, y, r, g, b)
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))])
}

const DEMO_MOBILE_SCREENSHOTS: Record<string, Buffer> = {
  '01-initial.png': buildDemoMobileScreenshotPng('initial'),
  '02-loaded.png': buildDemoMobileScreenshotPng('loaded'),
}

export function createDemoMiddleware(options?: { runtimeMode?: 'single-server' | 'dev'; appHomeDir?: string }): express.RequestHandler {
  const initialFx = buildDemoFixtures(new Date(), options)
  let demoNotes: NoteView[] = [...initialFx.notes]
  let demoWipSnapshots: WipSnapshot[] = [...initialFx.wipSnapshots] as WipSnapshot[]
  let demoDirtyRepoIds = new Set<string>(['be'])
  let demoTimersStopped = false
  let demoRemindersDeferred = false
  const demoAttachments = new Map<string, { mimeType: AllowedAttachmentMime; buffer: Buffer }>()
  type DemoCreatedSubtask = {
    key: string
    summary: string
    description: string
    status: string
    statusCategory: string | null
    issueType: string
    subtask: true
    priority: string | null
    parentKey: string
    parentSummary: string
    estimate: string | null
    updated: string
    components: string[]
    url: string
  }
  const demoCreatedSubtasks: DemoCreatedSubtask[] = []
  let demoNextSubtaskNum = 1060
  const demoIssueOverrides = new Map<string, Partial<DemoCreatedSubtask>>()
  const demoBreakdownPrompts = new Set<string>()
  const demoBreakdownResults = new Map<string, { rawText: string; updatedAt: string; contentHash: string }>()
  const demoBreakdownApplied = new Map<string, Array<{ contentHash: string; appliedAt: string; createdKeys: string[] }>>()
  const demoRepoRuntimes = new Map<string, RepoRuntimeConfig | undefined>()
  let demoWorkflowPolicy: WorkflowPolicy = { ...initialFx.workflow.policy }
  let demoGoogleBridgeConfig: GoogleBridgeConfig = {
    ...createDefaultGoogleBridgeConfig(),
    enabled: false,
    oauthClientId: 'demo-desktop-client-id.apps.googleusercontent.com',
    appModeHint: 'testing',
    sheets: {
      ...createDefaultGoogleBridgeConfig().sheets,
      spreadsheetId: 'demo-backlog-sheet-id',
      sheetTabName: 'Backlog',
      headerRow: 1,
    },
    docs: {
      specDocId: 'demo-spec-doc-id',
      appendProgressLog: true,
    },
    authMeta: {
      email: 'user@example.com',
      scopes: [
        'openid',
        'email',
        'https://www.googleapis.com/auth/spreadsheets',
        'https://www.googleapis.com/auth/documents',
      ],
      connectedAt: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString(),
      expiresAt: new Date(Date.now() + 50 * 60 * 1000).toISOString(),
      needsReconnect: false,
    },
  }
  let demoGoogleConnected = true
  let demoProviderBinding: WorkspaceProviderBinding = {
    workspaceRootHash: 'demo-workspace-hash',
    provider: 'atlassian',
    updatedAt: new Date().toISOString(),
  }
  let demoMcpState: McpOrchestratorState = {
    ...createDefaultMcpOrchestratorState(),
    enabled: false,
    autoSyncReportToSheets: false,
    allowedAutoSafe: true,
    worktrees: [
      {
        taskId: 'ACME-001',
        repoId: 'be',
        repoName: 'demo-repo',
        repoPath: '<USER_HOME>/projects/demo-repo',
        worktreePath: '<USER_HOME>/.dev-orchestrator/worktrees/demo-repo/ACME-001',
        branchName: 'feat/ACME-001-toi-uu-bo-nho-dem',
        baseRef: 'origin/staging',
        agentMode: 'auto-safe',
        dispatchMode: 'auto_safe_ready',
        createdAt: new Date(Date.now() - 45 * 60_000).toISOString(),
        lastReportedAt: null,
      },
    ],
    schedules: [
      {
        id: 'sched-demo-1',
        taskId: 'ACME-002',
        scheduledAt: new Date(Date.now() + 2 * 3600_000).toISOString(),
        enabled: true,
        status: 'scheduled',
        missingFields: [],
        lastRunAt: null,
        worktreePath: null,
        branchName: null,
        message: 'Chờ tới giờ hẹn chuẩn bị Task Pack & Worktree cô lập.',
        createdAt: new Date(Date.now() - 20 * 60_000).toISOString(),
      },
    ],
    pendingLessons: [
      {
        id: 'lesson-demo-1',
        taskId: 'ACME-001',
        title: 'Luôn dùng writeJsonAtomic + withFileLock khi cập nhật index cục bộ',
        body: 'Khi agent chạy song song trong worktree, ghi JSON trực tiếp không khóa dễ gây cắt file trên Windows. Dùng withFileLock + writeJsonAtomic giúp an toàn 100%.',
        tags: ['playbook', 'storage', 'windows'],
        verificationStatus: 'PASS',
        testsPassed: 636,
        testsTotal: 636,
        zeroLeakPassed: true,
        commitSha: 'a1b2c3d4e5f6',
        proposedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
        status: 'pending',
        approvedNoteId: null,
      },
      {
        id: 'lesson-demo-2',
        taskId: 'ACME-004',
        title: 'Lọc secret 2 vòng + tiền tố RAW trước khi ghi Google Sheets',
        body: 'Chạy redactText trước, kiểm tra lại residual secrets và gắn dấu nháy đơn cho chuỗi bắt đầu bằng =, +, -, @ giúp tránh Formula Injection hoàn toàn.',
        tags: ['security', 'cloud-sanitizer'],
        verificationStatus: 'PASS',
        testsPassed: 636,
        testsTotal: 636,
        zeroLeakPassed: true,
        commitSha: 'f6e5d4c3b2a1',
        proposedAt: new Date(Date.now() - 12 * 60_000).toISOString(),
        status: 'pending',
        approvedNoteId: null,
      },
    ],
    lastReports: [
      {
        id: 'rpt-demo-1',
        taskId: 'ACME-004',
        commitSha: 'f6e5d4c3b2a1',
        prUrl: 'https://github.com/example/demo-repo/pull/18',
        testsPassed: 636,
        testsTotal: 636,
        zeroLeakPassed: true,
        verificationStatus: 'PASS',
        summary: 'Đã lọc sạch Bearer token & chạy đủ 4 cổng kiểm chứng trên worktree cô lập.',
        sheetSyncStatus: 'preview_only',
        sheetSyncDetail: 'Đã kiểm lọc qua Cloud Sanitizer (autoSyncReportToSheets đang tắt).',
        redactedCount: 1,
        reportedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
      },
    ],
  }
  const demoPulledSpecs = new Set<string>()
  const demoGoogleBacklogRows = [
    {
      rowNumber: 2,
      taskId: 'ACME-001',
      title: 'Tối ưu bộ nhớ đệm chỉ mục tìm kiếm cục bộ',
      status: 'Ready',
      priorityScore: 95,
      branchPrTag: '',
      acNotes:
        '[Goal] Giảm độ trễ truy vấn FTS xuống < 5ms\n[Non-Scope] Không đổi định dạng file lưu trữ\n[Files] server/src/services/notes-logic.ts\n[AC] 1000 ghi chú tìm < 5ms; rỗng không crash',
      docSectionRef: 'ACME-001',
      agentMode: 'auto-safe',
    },
    {
      rowNumber: 3,
      taskId: 'ACME-002',
      title: 'Bổ sung bộ lọc theo nhãn cho bảng điều phối Sprint',
      status: 'Ready',
      priorityScore: 88,
      branchPrTag: '',
      acNotes:
        '[Goal] Cho phép lọc nhanh theo nhiều nhãn kết hợp\n[Non-Scope] Không lưu view lên server ngoài\n[Files] client/src/components/OverviewPage.tsx\n[AC] Chọn 2 nhãn lọc đúng giao điểm; nút Xóa lọc reset mượt',
      docSectionRef: 'ACME-002',
      agentMode: 'supervised',
    },
    {
      rowNumber: 4,
      taskId: 'ACME-003',
      title: 'Thiết kế khung cảnh báo lệch cấu hình môi trường',
      status: 'Ready',
      priorityScore: 72,
      branchPrTag: '',
      acNotes: '[Goal] Cảnh báo khi thiếu biến môi trường bắt buộc\n[Non-Scope] Không tự sửa file .env',
      docSectionRef: 'ACME-003',
      agentMode: 'supervised',
    },
    {
      rowNumber: 5,
      taskId: 'ACME-004',
      title: 'Gia cố hàng đợi đồng bộ kết quả kiểm thử biên',
      status: 'Testing',
      priorityScore: 64,
      branchPrTag: 'feat/acme-004-sync-guard (#18)',
      acNotes:
        '[Goal] Chống rò rỉ token khi ghi biên bản kiểm thử\n[Non-Scope] Không retry nền vô hạn\n[Files] server/src/utils/cloud-sanitizer.ts\n[AC] Sample trace: Authorization: Bearer demo_fake_bearer_token_987654321 at C:/Users/demo/debug.log',
      docSectionRef: 'ACME-004',
      agentMode: 'supervised-strict',
    },
  ]
  const demoManifests = new Map<string, ReleaseManifestRecord>(Object.entries(initialFx.workflow.manifests))
  type DemoRepoBranchState = {
    currentBranch: string | null
    branchExistsForIssue: boolean
    contaminated: boolean
    inProgress: InProgressGitOperation
    conflictedFiles: string[]
  }
  const demoBranchStates = new Map<string, DemoRepoBranchState>()
  const demoGitlabConfig = {
    configured: true,
    baseUrl: 'https://gitlab.example.com',
    maskedPat: '••••demo',
    username: 'dev.demo',
    name: 'Dev Demo',
  }
  const demoMergeRequests = new Map<string, GitLabMergeRequestInspection>()
  const demoGitlabTags = new Map<string, string[]>()
  let demoNextMrIid = 110
  const demoBuildSubtasksByParent = new Map<string, ExistingSubtaskSummary[]>([
    [
      'ACME-1100',
      [
        {
          key: 'ACME-1101',
          summary: '[Build] acme-admin-web',
          status: 'To Do',
          statusCategory: 'new',
          issueType: 'Sub-task',
          url: 'https://jira.example.com/browse/ACME-1101',
        },
      ],
    ],
  ])
  let demoNextBuildSubKeyNum = 1102
  const demoLiveHotfixes: LiveHotfixTicket[] = [
    {
      issueKey: 'ACME-1099',
      summary: 'Critical checkout null guard on zero-tax receipt',
      status: 'In Progress',
      severity: 'critical',
      createdAt: new Date(Date.now() - 45 * 60_000).toISOString(),
      url: 'https://jira.example.com/browse/ACME-1099',
    },
  ]
  const demoBackportOpenMrs = new Map<string, { iid: number; webUrl: string; state: string }>()
  let demoNextBackportMrIid = 120
  let demoNextFollowupNum = 1120

  const mrStoreKey = (repoId: string, sourceBranch: string, targetBranch: string) =>
    `${repoId}:${sourceBranch}->${targetBranch}`

  const ensureDemoBaselineMrs = () => {
    const key1051 = mrStoreKey('be', 'feat/ACME-1051-validate-x-idempotency-key', demoWorkflowPolicy.branches.develop)
    if (!demoMergeRequests.has(key1051)) {
      demoMergeRequests.set(key1051, {
        id: 100104,
        iid: 104,
        title: '[ACME-1051] Validate X-Idempotency-Key',
        description: 'MR chuẩn Mục 5.6 (Demo)',
        state: 'merged',
        sourceBranch: 'feat/ACME-1051-validate-x-idempotency-key',
        targetBranch: demoWorkflowPolicy.branches.develop,
        webUrl: `${demoGitlabConfig.baseUrl}/acme/acme-core-api/-/merge_requests/104`,
        mergeStatus: 'can_be_merged',
        hasConflicts: false,
        mergeCommitSha: 'd4e5f6a1b2c3',
        createdAt: new Date(Date.now() - 7200_000).toISOString(),
        updatedAt: new Date(Date.now() - 3600_000).toISOString(),
        pipeline: {
          id: 90104,
          status: 'success',
          webUrl: `${demoGitlabConfig.baseUrl}/acme/acme-core-api/-/pipelines/90104`,
        },
        approvalsRequired: 1,
        approvalsCount: 1,
        approved: true,
        unresolvedDiscussionsCount: 0,
      })
    }
  }
  ensureDemoBaselineMrs()

  const buildDemoPreStagingGate = (
    repoId: string,
    repoPath: string,
    repoName: string,
    branchName: string,
    issueKey?: string,
  ): PreStagingGateResult => {
    const st = ensureDemoRepoBranchState(repoId, issueKey || 'ACME-1042', branchName)
    const checks: PreStagingGateResult['checks'] = []
    const effectiveFreeze = demoWorkflowPolicy.enabled
      ? resolveEffectiveStgFreeze(demoWorkflowPolicy, demoLiveHotfixes)
      : { active: false, reason: null }
    const stgFreezeActive = effectiveFreeze.active
    const stgFreezeReason = effectiveFreeze.reason
    if (stgFreezeActive) {
      checks.push({
        id: 'stg_freeze',
        label: 'STG Freeze',
        severity: 'fail',
        message: stgFreezeReason || 'Môi trường Staging đang tạm đóng băng (manualOverride).',
        blocking: true,
      })
    } else {
      checks.push({
        id: 'stg_freeze',
        label: 'STG Freeze',
        severity: 'pass',
        message: 'Không có khóa STG Freeze.',
        blocking: false,
      })
    }
    if (st.contaminated) {
      checks.push({
        id: 'contaminated_develop',
        label: 'Nhiễm nhánh develop',
        severity: 'fail',
        message: `Nhánh "${st.currentBranch ?? branchName}" của ${repoName} bị nhiễm ${demoWorkflowPolicy.branches.develop} — cần dựng nhánh ${demoWorkflowPolicy.branches.cleanRebuildSuffix}.`,
        blocking: true,
      })
    } else {
      checks.push({
        id: 'contaminated_develop',
        label: 'Sạch nguồn develop',
        severity: 'pass',
        message: 'Nhánh không chứa commit merge từ develop.',
        blocking: false,
      })
    }
    const blocked = checks.some((c) => c.blocking)
    const recommendedAction: PreStagingGateResult['recommendedAction'] =
      st.contaminated
        ? 'rebuild_v2'
        : stgFreezeActive
          ? 'wait_unfreeze'
          : blocked
            ? 'resolve_conflicts'
            : 'create_staging_mr'
    return {
      ready: !blocked,
      blocked,
      repoPath,
      branchName: st.currentBranch || branchName,
      stagingRef: `origin/${demoWorkflowPolicy.branches.staging}`,
      stgFreezeActive,
      stgFreezeReason,
      pastCutoff: {
        isPastCutoff: false,
        shouldBlock: false,
        currentWeekday: 1,
        currentTimeLabel: '14:30',
        cutoffTimeLabel: `${String(demoWorkflowPolicy.schedule.stagingCutoffHour).padStart(2, '0')}:${String(demoWorkflowPolicy.schedule.stagingCutoffMinute).padStart(2, '0')}`,
        reason: null,
      },
      contamination: {
        branchName: st.currentBranch || branchName,
        branchExists: true,
        developRef: `origin/${demoWorkflowPolicy.branches.develop}`,
        stagingRef: `origin/${demoWorkflowPolicy.branches.staging}`,
        clean: !st.contaminated,
        reason: st.contaminated ? 'develop_merged' : 'clean',
        suspiciousCommits: st.contaminated
          ? [{ sha: 'deadbeef1234', subject: "Merge branch 'develop' into fix/ACME-1048" }]
          : [],
        aheadOfStagingCount: 1,
        ownCommitCount: 1,
        recommendedAction: st.contaminated ? 'rebuild_v2' : 'none',
        warnings: st.contaminated ? ['Nhánh có merge commit từ develop'] : [],
      },
      foreignCommitsCount: 0,
      hasConflictInProgress: false,
      checks,
      recommendedAction,
    }
  }

  const getDemoBranchKey = (repoId: string, issueKey: string) => `${repoId}:${issueKey.toUpperCase()}`
  const ensureDemoRepoBranchState = (repoId: string, issueKey: string, expectedBranch: string): DemoRepoBranchState => {
    const key = getDemoBranchKey(repoId, issueKey)
    const existing = demoBranchStates.get(key)
    if (existing) return existing
    const upper = issueKey.toUpperCase()
    const initial: DemoRepoBranchState =
      upper === 'ACME-1042' || upper === 'ACME-1040' || upper === 'ACME-1051'
        ? {
            currentBranch: expectedBranch,
            branchExistsForIssue: true,
            contaminated: false,
            inProgress: null,
            conflictedFiles: [],
          }
        : upper === 'ACME-1048'
          ? {
              currentBranch: `fix/${upper}-decimal-rounding`,
              branchExistsForIssue: true,
              contaminated: repoId === 'be',
              inProgress: null,
              conflictedFiles: [],
            }
          : {
              currentBranch: demoWorkflowPolicy.branches.staging,
              branchExistsForIssue: false,
              contaminated: false,
              inProgress: null,
              conflictedFiles: [],
            }
    demoBranchStates.set(key, initial)
    return initial
  }

  const resolveDemoTaskContext = (fx: ReturnType<typeof buildDemoFixtures>, rawKey: string): TaskContext => {
    const upperKey = rawKey.trim().toUpperCase()
    const applyIssueOverride = <T extends { key: string; summary: string; status: string; statusCategory: string | null; estimate: string | null; components: string[]; priority: string | null }>(
      item: T,
    ): T & { description?: string } => {
      const ov = demoIssueOverrides.get(item.key.toUpperCase())
      return ov ? { ...item, ...ov } : item
    }

    const createdMatch = demoCreatedSubtasks.find((item) => item.key === upperKey)
    if (createdMatch) {
      const applied = applyIssueOverride(createdMatch)
      const parentBase = fx.taskContextByKey(applied.parentKey)
      const parentApplied = applyIssueOverride(parentBase.issue)
      return {
        ...parentBase,
        issue: {
          ...applied,
          descriptionMarkdown: applied.description || 'Sub-task tạo từ US Breakdown (Demo Mode).',
          attachments: [],
        },
        parent: {
          ...parentBase.parent!,
          ...parentApplied,
        },
        subtasks: [],
        folderKey: applied.parentKey,
      } as TaskContext
    }

    const baseCtx = fx.taskContextByKey(upperKey)
    const appliedIssue = applyIssueOverride(baseCtx.issue)
    const isReopenSample = upperKey === 'ACME-1048' && !demoIssueOverrides.has('ACME-1048')
    const baseSubtasks = baseCtx.subtasks.map((s) => {
      const ov = demoIssueOverrides.get(s.key.toUpperCase())
      return ov
        ? {
            ...s,
            summary: ov.summary ?? s.summary,
            status: ov.status ?? s.status,
            statusCategory: ov.statusCategory !== undefined ? ov.statusCategory : s.statusCategory,
          }
        : s
    })
    const extraChildren = demoCreatedSubtasks
      .filter((item) => item.parentKey === baseCtx.issue.key)
      .map((raw) => {
        const item = applyIssueOverride(raw)
        return {
          key: item.key,
          summary: item.summary,
          status: item.status,
          statusCategory: item.statusCategory,
          issueType: item.issueType,
          url: item.url,
        }
      })

    const parentApplied = baseCtx.parent ? applyIssueOverride(baseCtx.parent) : null
    const mergedRepos = baseCtx.suggestedRepos.map((repo) => {
      if (!demoRepoRuntimes.has(repo.id)) return repo
      const override = demoRepoRuntimes.get(repo.id)
      const { runtime: _prev, ...rest } = repo
      return override ? { ...rest, runtime: override } : rest
    })
    return {
      ...baseCtx,
      issue: {
        ...appliedIssue,
        status: isReopenSample ? 'Reopened' : appliedIssue.status,
        labels: isReopenSample ? ['reopened'] : ((appliedIssue as { labels?: string[] }).labels ?? []),
      },
      parent: baseCtx.parent
        ? {
            ...baseCtx.parent,
            ...parentApplied,
          }
        : null,
      subtasks: [...baseSubtasks, ...extraChildren],
      suggestedRepos: mergedRepos,
    } as TaskContext
  }

  const buildDemoVerification = (folderKey: string) => {
    const upper = folderKey.trim().toUpperCase()
    if (upper === 'ACME-1042' || upper === 'ACME-1040' || upper === 'ACME-1051' || upper === 'ACME-1055') {
      return {
        folderKey: upper,
        exists: true,
        path: `.ai/tasks/${upper}/verification-report.md`,
        status: 'PASS' as const,
        updatedAt: new Date().toISOString(),
        checkedCount: 4,
        totalChecks: 4,
        sections: { build: true, test: true, runtime: true, edgeCases: true, bugsFixed: true },
        screenshots: [],
        previewMarkdown: '- [x] Happy path POST /api/v1/inventory/receipts 200 OK\n- [x] Idempotency retry PASS',
        error: null,
      }
    }
    if (upper === 'ACME-1048') {
      return {
        folderKey: upper,
        exists: true,
        path: `.ai/tasks/${upper}/verification-report.md`,
        status: 'PARTIAL' as const,
        updatedAt: new Date(Date.now() - 3600_000).toISOString(),
        checkedCount: 1,
        totalChecks: 2,
        sections: { build: true, test: true, runtime: false, edgeCases: true, bugsFixed: false },
        screenshots: [],
        previewMarkdown: '- [x] Rounding fix checked\n- [ ] Regression after Re-Open pending',
        error: null,
      }
    }
    return {
      folderKey: upper,
      exists: false,
      path: `.ai/tasks/${upper}/verification-report.md`,
      status: null,
      updatedAt: null,
      checkedCount: 0,
      totalChecks: 0,
      sections: { build: false, test: false, runtime: false, edgeCases: false, bugsFixed: false },
      screenshots: [],
      previewMarkdown: null,
      error: null,
    }
  }

  const demoTransitionsForKey = (): JiraTransition[] => [
    { id: '11', name: demoWorkflowPolicy.jiraStatuses.subtask.todo, toName: demoWorkflowPolicy.jiraStatuses.subtask.todo, toCategory: 'todo' },
    { id: '21', name: demoWorkflowPolicy.jiraStatuses.subtask.inProgress, toName: demoWorkflowPolicy.jiraStatuses.subtask.inProgress, toCategory: 'inprogress' },
    { id: '31', name: demoWorkflowPolicy.jiraStatuses.story.inReview, toName: demoWorkflowPolicy.jiraStatuses.story.inReview, toCategory: 'inprogress' },
    { id: '35', name: demoWorkflowPolicy.jiraStatuses.story.onStaging, toName: demoWorkflowPolicy.jiraStatuses.story.onStaging, toCategory: 'inprogress' },
    { id: '38', name: demoWorkflowPolicy.jiraStatuses.story.readyForProd, toName: demoWorkflowPolicy.jiraStatuses.story.readyForProd, toCategory: 'inprogress' },
    { id: '41', name: demoWorkflowPolicy.jiraStatuses.subtask.done, toName: demoWorkflowPolicy.jiraStatuses.subtask.done, toCategory: 'done' },
  ]

  const createDemoActionsDeps = (
    fx: ReturnType<typeof buildDemoFixtures>,
    opts?: { simulatePartialFailure?: boolean },
  ): Partial<WorkflowActionsDeps> => ({
    readWorkflowPolicy: () => demoWorkflowPolicy,
    getTaskContext: async (rawKey) => resolveDemoTaskContext(fx, rawKey),
    getTransitions: async () => demoTransitionsForKey(),
    transitionIssue: async (rawKey, transitionId) => {
      const upperKey = rawKey.trim().toUpperCase()
      const target = demoTransitionsForKey().find((t) => t.id === transitionId)
      if (!target) throw new Error(`Demo transition ${transitionId} not found`)
      if (
        opts?.simulatePartialFailure &&
        (target.toName === demoWorkflowPolicy.jiraStatuses.story.inReview ||
          target.toName === demoWorkflowPolicy.jiraStatuses.story.onStaging)
      ) {
        throw new Error(`[Demo Partial Simulation] Không thể chuyển ${upperKey} sang "${target.toName}" ở bước thử nghiệm.`)
      }
      demoIssueOverrides.set(upperKey, {
        ...(demoIssueOverrides.get(upperKey) ?? {}),
        status: target.toName || target.name,
        statusCategory: target.toCategory === 'todo' ? 'new' : target.toCategory === 'done' ? 'done' : 'indeterminate',
      })
    },
    addComment: async () => {
      // Demo mode accepts sanitized comment cleanly
    },
    assignIssueToUser: async () => {
      // Demo mode updates assignee cleanly
    },
    searchAssignableUsers: async (_key, q) => {
      const lower = q.trim().toLowerCase()
      return (fx.leader.directoryUsers ?? [])
        .filter((u) => !lower || `${u.username} ${u.displayName}`.toLowerCase().includes(lower))
        .map((u) => ({
          name: u.username,
          key: u.username,
          accountId: null,
          displayName: u.displayName,
          emailAddress: u.emailAddress,
        })) as WorklogAuthor[]
    },
    recordLocalMutation: () => {},
    invalidateActivityCache: () => {},
    createGuardedBranch: async (branchOpts) => {
      const keyMatch = branchOpts.branchName.toUpperCase().match(/[A-Z][A-Z0-9]+-\d+/)
      const issueKey = keyMatch?.[0] ?? 'ACME-1054'
      const matchedRepo = fx.health.repos.find((r) => r.path === branchOpts.repoPath) ?? fx.health.repos[0]
      demoBranchStates.set(getDemoBranchKey(matchedRepo.id, issueKey), {
        currentBranch: branchOpts.branchName,
        branchExistsForIssue: true,
        contaminated: false,
        inProgress: null,
        conflictedFiles: [],
      })
      const baseRef = branchOpts.explicitBaseRef || `origin/${demoWorkflowPolicy.branches.staging}`
      return {
        status: 'created',
        branchName: branchOpts.branchName,
        baseRef,
        headSha: 'abc1234',
        dirtyFiles: [],
        contamination: null,
        tagScan: null,
        log: [`git checkout -b ${branchOpts.branchName} ${baseRef} (demo)`],
        message: `Đã tạo nhánh "${branchOpts.branchName}" từ "${baseRef}" (Demo).`,
      }
    },
    buildHydratedManifestDraft: async (manifestOpts) => {
      const key = manifestOpts.issueKey.trim().toUpperCase()
      const existing = demoManifests.get(key) ?? demoManifests.get(manifestOpts.folderKey?.toUpperCase() || '')
      if (existing) return existing
      return {
        schemaVersion: 1,
        issueKey: key,
        parentKey: manifestOpts.parentKey ?? null,
        folderKey: (manifestOpts.folderKey || key).toUpperCase(),
        workspaceRootHash: 'demo-workspace-hash',
        checklist: { localBuildPass: true, unitTestsPass: true, selfTestedAc: false },
        services: [],
        dependencyOrder: ['be'],
        migration: { hasMigration: false, scripts: [], rollbackSteps: '' },
        configChange: { hasConfigChange: false, keys: [], note: '' },
        releaseNotesInternal: '',
        releaseNotesUser: '',
        rollbackPlan: 'Redeploy tag v2026.12.10',
        rollbackTag: 'v2026.12.10',
        qcTag: 'qc-v1.4.2',
        aiDraftUsed: false,
        aiDraftWarnings: [],
        approvedByUser: false,
        approvedAt: null,
        updatedAt: new Date().toISOString(),
        exportedPath: null,
      }
    },
    readVerificationReport: (folderKey) => buildDemoVerification(folderKey),
    collectRuntimeSecretsList: () => [],
    resolveGitLabRuntimeConfig: () => ({
      configured: demoGitlabConfig.configured,
      baseUrl: demoGitlabConfig.baseUrl,
      pat: demoGitlabConfig.configured ? 'glpat-demo-synthetic-pat' : '',
      allowSelfSignedSsl: true,
      host: 'gitlab.example.com',
    }),
    resolveGitLabProjectId: async (repoPath, projectOpts) => {
      const matched = fx.health.repos.find((r) => r.path === repoPath || r.id === projectOpts?.repoId) ?? fx.health.repos[0]
      const projectPath = `acme/${matched.name}`
      return {
        projectId: matched.id === 'be' ? '101' : '102',
        pathWithNamespace: projectPath,
        webUrl: `${demoGitlabConfig.baseUrl}/${projectPath}`,
        defaultBranch: demoWorkflowPolicy.branches.staging,
        host: 'gitlab.example.com',
      }
    },
    pushGitBranch: async (_repoPath, branchName) => ({
      pushed: true,
      message: `Đã push nhánh "${branchName}" lên origin (Demo).`,
    }),
    createLocalGitTag: async (_repoPath, tagOpts) => {
      const tags = demoGitlabTags.get('local') ?? []
      const alreadyExisted = tags.includes(tagOpts.tagName)
      if (!alreadyExisted) demoGitlabTags.set('local', [tagOpts.tagName, ...tags])
      return {
        created: !alreadyExisted,
        alreadyExisted,
        pushed: Boolean(tagOpts.push),
        message: alreadyExisted ? `Tag "${tagOpts.tagName}" đã tồn tại.` : `Đã tạo tag "${tagOpts.tagName}" (Demo).`,
      }
    },
    evaluatePreStagingGate: async (repoPath, gateOpts) => {
      const matched = fx.health.repos.find((r) => r.path === repoPath) ?? fx.health.repos[0]
      return buildDemoPreStagingGate(
        matched.id,
        matched.path,
        matched.name,
        gateOpts?.branchName || `feat/${gateOpts?.expectedIssueKey || 'ACME-1042'}`,
        gateOpts?.expectedIssueKey,
      )
    },
    scanRepoTags: async () => ({
      latestQcTag: 'qc-v1.4.2',
      previousStableProdTag: 'v2026.12.10',
      qcTags: ['qc-v1.4.2', 'qc-v1.4.1'],
      prodTags: ['v2026.12.10', 'v2026.12.03'],
      fetched: false,
      warnings: [],
    }),
    findLatestMergeRequest: async (projectId, sourceBranch, targetBranch) => {
      const repoId = projectId === '102' ? 'admin' : 'be'
      return demoMergeRequests.get(mrStoreKey(repoId, sourceBranch, targetBranch)) ?? null
    },
    getMergeRequestInspection: async (projectId, mrIid) => {
      const repoId = projectId === '102' ? 'admin' : 'be'
      for (const mr of demoMergeRequests.values()) {
        if (mr.iid === mrIid) return mr
      }
      return {
        id: 100000 + mrIid,
        iid: mrIid,
        title: `[Demo] MR !${mrIid}`,
        description: '',
        state: 'opened',
        sourceBranch: `feat/ACME-1042-${repoId}`,
        targetBranch: demoWorkflowPolicy.branches.develop,
        webUrl: `${demoGitlabConfig.baseUrl}/acme/acme-core-api/-/merge_requests/${mrIid}`,
        mergeStatus: 'can_be_merged',
        hasConflicts: false,
        mergeCommitSha: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        pipeline: { id: 90000 + mrIid, status: 'success', webUrl: `${demoGitlabConfig.baseUrl}/acme/acme-core-api/-/pipelines/${90000 + mrIid}` },
        approvalsRequired: 1,
        approvalsCount: 1,
        approved: true,
        unresolvedDiscussionsCount: 0,
      }
    },
    createMergeRequest: async (projectId, input) => {
      const repoId = projectId === '102' ? 'admin' : 'be'
      const key = mrStoreKey(repoId, input.sourceBranch, input.targetBranch)
      const existing = demoMergeRequests.get(key)
      if (existing && existing.state === 'opened') return { mr: existing, created: false }
      const iid = input.targetBranch === demoWorkflowPolicy.branches.staging ? 109 : demoNextMrIid++
      const repoName = repoId === 'admin' ? 'acme-admin-web' : 'acme-core-api'
      const mr: GitLabMergeRequestInspection = {
        id: 100000 + iid,
        iid,
        title: input.title,
        description: input.description,
        state: 'opened',
        sourceBranch: input.sourceBranch,
        targetBranch: input.targetBranch,
        webUrl: `${demoGitlabConfig.baseUrl}/acme/${repoName}/-/merge_requests/${iid}`,
        mergeStatus: 'can_be_merged',
        hasConflicts: false,
        mergeCommitSha: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        pipeline: {
          id: 90000 + iid,
          status: 'success',
          webUrl: `${demoGitlabConfig.baseUrl}/acme/${repoName}/-/pipelines/${90000 + iid}`,
        },
        approvalsRequired: 1,
        approvalsCount: 1,
        approved: true,
        unresolvedDiscussionsCount: 0,
      }
      demoMergeRequests.set(key, mr)
      return { mr, created: true }
    },
    createRepositoryTag: async (projectId, input) => {
      const repoId = projectId === '102' ? 'admin' : 'be'
      const existingTags = demoGitlabTags.get(repoId) ?? []
      const alreadyExisted = existingTags.includes(input.tagName)
      if (!alreadyExisted) {
        demoGitlabTags.set(repoId, [input.tagName, ...existingTags])
      }
      return {
        name: input.tagName,
        targetCommitSha: 'a1b2c3d4e5f6',
        message: input.message || `Release tag ${input.tagName}`,
        alreadyExisted,
      }
    },
    revertMergeRequest: async (projectId, mrIid, targetBranch) => {
      const repoId = projectId === '102' ? 'admin' : 'be'
      const repoName = repoId === 'admin' ? 'acme-admin-web' : 'acme-core-api'
      const revertIid = demoNextMrIid++
      return {
        mrIid: revertIid,
        webUrl: `${demoGitlabConfig.baseUrl}/acme/${repoName}/-/merge_requests/${revertIid}`,
        branchName: `revert-mr-${mrIid}-${targetBranch}`,
        revertedCommitSha: 'f6e5d4c3b2a1',
      }
    },
    saveManifestQcTag: async (issueKey, qcTag) => {
      const upper = issueKey.trim().toUpperCase()
      const existing = demoManifests.get(upper)
      const next: ReleaseManifestRecord = existing
        ? { ...existing, qcTag, updatedAt: new Date().toISOString() }
        : {
            schemaVersion: 1,
            issueKey: upper,
            parentKey: null,
            folderKey: upper,
            workspaceRootHash: 'demo-workspace-hash',
            checklist: { localBuildPass: true, unitTestsPass: true, selfTestedAc: true },
            services: [],
            dependencyOrder: ['be'],
            migration: { hasMigration: false, scripts: [], rollbackSteps: '' },
            configChange: { hasConfigChange: false, keys: [], note: '' },
            releaseNotesInternal: '',
            releaseNotesUser: '',
            rollbackPlan: 'Redeploy tag v2026.12.10',
            rollbackTag: 'v2026.12.10',
            qcTag,
            aiDraftUsed: false,
            aiDraftWarnings: [],
            approvedByUser: true,
            approvedAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            exportedPath: null,
          }
      demoManifests.set(upper, next)
      return next
    },
  })

  const buildDemoReleaseIo = (fx: ReturnType<typeof buildDemoFixtures>): ReleasePackIo => ({
    readPolicy: () => demoWorkflowPolicy,
    hasJiraPat: () => true,
    getJiraBaseUrl: () => 'https://jira.example.com',
    getRepoPathsById: () => Object.fromEntries(fx.health.repos.map((r) => [r.id, r.path])),
    listManifests: () => {
      const list: ReleaseManifestRecord[] = []
      for (const m of demoManifests.values()) {
        list.push(m.issueKey === 'ACME-1042' && !m.approvedByUser ? { ...m, approvedByUser: true } : m)
      }
      return list
    },
    readVerificationStatus: (folderKey) => buildDemoVerification(folderKey).status,
    searchIssues: async () => [
      {
        key: 'ACME-1042',
        fields: {
          summary: 'Idempotent Batch Receipt API & Admin Modal Guard',
          status: { name: demoWorkflowPolicy.jiraStatuses.story.readyForProd },
          issuetype: { name: 'Story' },
          assignee: { displayName: 'Minh Nguyen', name: 'minh.nguyen' },
          customfield_10020: [`name=${fx.sprintReport.sprint.name}`],
          updated: new Date().toISOString(),
        },
      },
      {
        key: 'ACME-1055',
        fields: {
          summary: 'Async Billing Ledger Sync Worker',
          status: { name: demoWorkflowPolicy.jiraStatuses.story.readyForProd },
          issuetype: { name: 'Story' },
          assignee: { displayName: 'Hieu Le', name: 'hieu.le' },
          customfield_10020: [`name=${fx.sprintReport.sprint.name}`],
          updated: new Date().toISOString(),
        },
      },
      {
        key: 'ACME-1048',
        fields: {
          summary: 'Fix Decimal Rounding on Purchase Line Tax',
          status: { name: demoWorkflowPolicy.jiraStatuses.story.onStaging },
          issuetype: { name: 'Bug' },
          assignee: { displayName: 'Lan Tran', name: 'lan.tran' },
          customfield_10020: [`name=${fx.sprintReport.sprint.name}`],
          updated: new Date().toISOString(),
        },
      },
    ],
    getSubtaskMeta: async (rawParent) => {
      const parentKey = rawParent.trim().toUpperCase()
      return {
        projectKey: 'ACME',
        parentKey,
        parentSummary: `[PROD Deploy] ${fx.sprintReport.sprint.name} Release`,
        parentIssueType: 'Story',
        dailyTargetHours: 9,
        subtaskIssueTypes: [{ id: '10003', name: 'Sub-task', description: 'Build & Deploy Verification' }],
        defaultIssueTypeId: '10003',
        inheritedComponents: ['Inventory', 'Billing'],
        inheritedPriority: 'High',
        availableComponents: ['Inventory', 'Billing', 'Admin Web'],
        availablePriorities: ['Highest', 'High', 'Medium'],
        supportsTimetracking: true,
        requiredCustomFields: [],
        canCreate: true,
        warning: null,
        existingSubtasks: [...(demoBuildSubtasksByParent.get(parentKey) ?? [])],
      }
    },
    addCommentFn: async () => {},
    recordMutation: () => {},
    invalidateCache: () => {},
    runtimeSecrets: () => [],
    getLiveHotfixes: () => (demoWorkflowPolicy.enabled ? demoLiveHotfixes : []),
  })

  const buildDemoHotfixIo = (fx: ReturnType<typeof buildDemoFixtures>): HotfixServiceIo => ({
    readPolicy: () => demoWorkflowPolicy,
    savePolicy: async (patch) => {
      demoWorkflowPolicy = {
        ...validateWorkflowPolicy(patch, demoWorkflowPolicy),
        updatedAt: new Date().toISOString(),
      }
      return demoWorkflowPolicy
    },
    getLiveHotfixes: () => demoLiveHotfixes,
    listManifests: () => Array.from(demoManifests.values()),
    getManifest: (k) => demoManifests.get(k.trim().toUpperCase()) ?? null,
    getRepos: () => fx.health.repos.map((r) => ({ id: r.id, name: r.name, path: r.path })),
    getJiraBaseUrl: () => 'https://jira.example.com',
    runtimeSecrets: () => [],
  })

  const buildDemoWorkflowState = (
    fx: ReturnType<typeof buildDemoFixtures>,
    issueKeyRaw: string,
    opts?: { folderKey?: string; summary?: string; issueType?: string; repoIds?: string[] },
  ) => {
    const issueKey = issueKeyRaw.trim().toUpperCase()
    const ctx = resolveDemoTaskContext(fx, issueKey)
    const effectiveIssueType = opts?.issueType || ctx.issue.issueType
    const effectiveSummary = opts?.summary || ctx.issue.summary
    const folderKey = (opts?.folderKey?.trim() || ctx.folderKey || issueKey).toUpperCase()
    const slug = buildBranchSlug(effectiveSummary || 'task', { issueKey })
    const hotfix = /hotfix/i.test(effectiveIssueType ?? '')
    const isBug = /\bbug\b|\bdefect\b/i.test(effectiveIssueType ?? '')
    const entityKind = classifyWorkflowEntity(effectiveIssueType, ctx.issue.subtask)
    const prefix = hotfix
      ? 'hotfix'
      : isBug
        ? demoWorkflowPolicy.branches.defaultBugfixPrefix
        : demoWorkflowPolicy.branches.defaultFeaturePrefix
    const repoIdFilter = opts?.repoIds?.length ? new Set(opts.repoIds) : null
    const targetRepos = repoIdFilter ? fx.health.repos.filter((r) => repoIdFilter.has(r.id)) : fx.health.repos

    const repos: RepoWorkflowSnapshot[] = targetRepos.map((repo) => {
      const expectedBranch =
        issueKey === 'ACME-1042' && repo.id === 'be'
          ? 'feat/ACME-1042-inventory-receipt'
          : issueKey === 'ACME-1042' && repo.id === 'admin'
            ? 'feat/ACME-1042-receipt-modal'
            : issueKey === 'ACME-1051' && repo.id === 'admin'
              ? 'feat/ACME-1051-receipt-drawer'
              : `${prefix}/${issueKey}-${slug}`
      const st = ensureDemoRepoBranchState(repo.id, issueKey, expectedBranch)
      const activeBranch = st.currentBranch || expectedBranch
      return {
        repoId: repo.id,
        repoName: repo.name,
        repoPath: repo.path,
        exists: true,
        expectedBranch,
        isHotfix: hotfix,
        currentBranch: st.currentBranch,
        branchExistsForIssue: st.branchExistsForIssue,
        dirty: st.inProgress !== null,
        dirtyFilesCount: st.conflictedFiles.length,
        inProgress: st.inProgress,
        conflictedFiles: st.conflictedFiles,
        contamination: st.branchExistsForIssue
          ? {
              branchName: activeBranch,
              branchExists: true,
              stagingRef: `origin/${demoWorkflowPolicy.branches.staging}`,
              developRef: `origin/${demoWorkflowPolicy.branches.develop}`,
              clean: !st.contaminated,
              reason: st.contaminated ? 'develop_merged' : 'clean',
              suspiciousCommits: st.contaminated
                ? [{ sha: 'd3v9988a', subject: `Merge branch '${demoWorkflowPolicy.branches.develop}' into ${activeBranch}` }]
                : [],
              aheadOfStagingCount: 2,
              ownCommitCount: 2,
              recommendedAction: st.contaminated ? 'rebuild_v2' : 'none',
              warnings: [],
            }
          : null,
        tagScan: {
          latestQcTag: 'qc-v1.4.2',
          previousStableProdTag: 'v2026.12.10',
          qcTags: ['qc-v1.4.2', 'qc-v1.4.1'],
          prodTags: ['v2026.12.10', 'v2026.12.03'],
          fetched: false,
          warnings: [],
        },
      }
    })

    const verification = buildDemoVerification(folderKey)

    let parentSubtaskGate: ParentSubtaskGate | null = null
    if (entityKind === 'story' && ctx.subtasks.length > 0) {
      parentSubtaskGate = evaluateSubtaskCompletionGate({
        parentKey: ctx.issue.key,
        subtasks: ctx.subtasks,
        policy: demoWorkflowPolicy,
      })
    } else if (entityKind === 'subtask' && ctx.parent?.key) {
      const parentCtx = resolveDemoTaskContext(fx, ctx.parent.key)
      parentSubtaskGate = evaluateSubtaskCompletionGate({
        parentKey: parentCtx.issue.key,
        subtasks: parentCtx.subtasks,
        currentIssueKey: issueKey,
        policy: demoWorkflowPolicy,
      })
    }

    const manifest = demoManifests.get(issueKey) ?? {
      schemaVersion: 1 as const,
      issueKey,
      parentKey: ctx.parent?.key ?? null,
      folderKey,
      workspaceRootHash: 'demo-workspace-hash',
      checklist: {
        localBuildPass: verification.status === 'PASS',
        unitTestsPass: verification.status === 'PASS',
        selfTestedAc: false,
      },
      services: targetRepos.map((repo) => ({
        repoId: repo.id,
        repoName: repo.name,
        branch: ensureDemoRepoBranchState(repo.id, issueKey, `${prefix}/${issueKey}-${slug}`).currentBranch ?? undefined,
        baseBranch: demoWorkflowPolicy.branches.staging,
        headCommitSha: 'a1b2c3d4e5f6',
        role: repo.id === 'be' ? 'backend' : 'frontend',
        buildProfile: 'production',
        deployTarget: `prod/${repo.name}`,
        changedFilesCount: 2,
      })),
      dependencyOrder: targetRepos.map((r) => r.id),
      migration: { hasMigration: false, scripts: [], rollbackSteps: '' },
      configChange: { hasConfigChange: false, keys: [], note: '' },
      releaseNotesInternal: '',
      releaseNotesUser: '',
      rollbackPlan: 'Redeploy tag v2026.12.10 cho các service bị ảnh hưởng.',
      rollbackTag: 'v2026.12.10',
      qcTag: 'qc-v1.4.2',
      aiDraftUsed: false,
      aiDraftWarnings: [],
      approvedByUser: false,
      approvedAt: null,
      updatedAt: new Date().toISOString(),
      exportedPath: null,
    }

    const primaryRepo = repos[0]
    const primaryBranch = primaryRepo?.currentBranch || primaryRepo?.expectedBranch || `feat/${issueKey}`
    const demoDevelopMr = primaryRepo
      ? demoMergeRequests.get(mrStoreKey(primaryRepo.repoId, primaryBranch, demoWorkflowPolicy.branches.develop)) ?? null
      : null
    const demoStagingMr = primaryRepo
      ? demoMergeRequests.get(mrStoreKey(primaryRepo.repoId, primaryBranch, demoWorkflowPolicy.branches.staging)) ?? null
      : null
    const anyContaminated = repos.some((r) => Boolean(r.contamination && !r.contamination.clean))
    const demoPreStagingGate: PreStagingGateResult | null = primaryRepo
      ? {
          ...buildDemoPreStagingGate(primaryRepo.repoId, primaryRepo.repoPath, primaryRepo.repoName, primaryBranch, issueKey),
          blocked: anyContaminated || Boolean(demoWorkflowPolicy.stgFreeze?.manualOverride),
          ready: !anyContaminated && !demoWorkflowPolicy.stgFreeze?.manualOverride,
          recommendedAction: demoWorkflowPolicy.stgFreeze?.manualOverride
            ? 'wait_unfreeze'
            : anyContaminated
              ? 'rebuild_v2'
              : 'create_staging_mr',
        }
      : null

    return resolveTaskWorkflowState({
      issueKey,
      folderKey,
      summary: effectiveSummary,
      issueType: effectiveIssueType,
      isSubtask: ctx.issue.subtask,
      currentStatus: ctx.issue.status,
      statusCategory: ctx.issue.statusCategory,
      parentKey: ctx.parent?.key ?? null,
      labels: ctx.issue.labels,
      jiraUpdatedAt: ctx.issue.updated,
      policy: demoWorkflowPolicy,
      repos,
      verification,
      manifest,
      parentSubtaskGate,
      gitlab: {
        configured: demoGitlabConfig.configured,
        baseUrl: demoGitlabConfig.configured ? demoGitlabConfig.baseUrl : null,
        developMr: demoDevelopMr,
        stagingMr: demoStagingMr,
        preStagingGate: demoPreStagingGate,
        warnings: [],
      },
    })
  }

  return (req, res, next) => {
    // Chỉ hoạt động khi DEV_ORCHESTRATOR_DEMO_MODE=true; giữ tường rào bảo vệ hai lớp.
    if (process.env.DEV_ORCHESTRATOR_DEMO_MODE !== 'true') {
      next()
      return
    }

    const p = req.path
    const method = req.method.toUpperCase()
    const fx = buildDemoFixtures(new Date(), options)

    const safeDecode = (segment: string): string | null => {
      try {
        return decodeURIComponent(segment)
      } catch {
        return null
      }
    }

    if (method === 'GET' && p === '/about') {
      res.json(fx.about)
      return
    }
    if (method === 'GET' && p === '/diagnostics') {
      res.setHeader('Cache-Control', 'no-store')
      const generatedAt = new Date().toISOString()
      const bundle = {
        generatedAt,
        app: {
          name: fx.about.app,
          version: fx.about.version,
          commitSha: fx.about.commitSha,
          channel: fx.about.channel,
          runtimeMode: fx.about.runtimeMode,
        },
        environment: {
          platform: process.platform,
          arch: process.arch,
          nodeVersion: process.version,
        },
        storageGuard: fx.about.storageGuard,
        versionFloor: fx.about.versionFloor,
        configSummary: {
          port: 3456,
          repoCount: fx.health.repos.length,
          hasJiraBaseUrl: true,
          hasConfluenceBaseUrl: true,
          allowSelfSignedSsl: true,
        },
        recentLogs: [
          {
            id: 1,
            timestamp: generatedAt,
            level: 'info' as const,
            source: 'demo',
            message: 'Demo showcase mode active (read-only synthetic ACME dataset).',
          },
        ],
      }
      res.json({
        bundle,
        markdown: `### Dev Orchestrator — Demo Diagnostics\n\n- **App Version:** v${fx.about.version}\n- **Mode:** Demo (read-only)\n`,
      })
      return
    }
    const applyDemoRuntimeOverrides = <T extends { id: string; runtime?: RepoRuntimeConfig }>(list: T[]): T[] =>
      list.map((repo) => {
        if (!demoRepoRuntimes.has(repo.id)) return repo
        const override = demoRepoRuntimes.get(repo.id)
        const { runtime: _prev, ...rest } = repo
        return (override ? { ...rest, runtime: override } : rest) as T
      })

    if (method === 'GET' && p === '/setup/status') {
      res.json({
        ...fx.setupStatus,
        hasGitlabPat: demoGitlabConfig.configured,
        maskedGitlabPat: demoGitlabConfig.configured ? demoGitlabConfig.maskedPat : null,
        gitlabBaseUrl: demoGitlabConfig.baseUrl,
        repos: applyDemoRuntimeOverrides(fx.setupStatus.repos),
      })
      return
    }
    if (method === 'POST' && p === '/setup/gitlab/test') {
      const body = (req.body ?? {}) as { baseUrl?: string; pat?: string; gitlabBaseUrl?: string; gitlabPat?: string }
      const rawUrl = (body.baseUrl ?? body.gitlabBaseUrl ?? '').trim().replace(/\/+$/, '')
      const rawPat = (body.pat ?? body.gitlabPat ?? '').trim()
      if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
        res.status(400).json({ ok: false, error: 'GitLab Base URL không hợp lệ' })
        return
      }
      if (!rawPat) {
        if (!demoGitlabConfig.configured) {
          res.status(400).json({ ok: false, error: 'Chưa có GitLab PAT để kiểm tra kết nối.' })
          return
        }
        try {
          const targetOrigin = new URL(rawUrl).origin.toLowerCase()
          const savedOrigin = demoGitlabConfig.baseUrl ? new URL(demoGitlabConfig.baseUrl).origin.toLowerCase() : ''
          if (!savedOrigin || targetOrigin !== savedOrigin) {
            res.status(400).json({
              ok: false,
              error: 'Đã đổi GitLab Base URL sang host khác — vui lòng nhập GitLab PAT mới để test kết nối an toàn.',
            })
            return
          }
        } catch {
          res.status(400).json({ ok: false, error: 'GitLab Base URL không hợp lệ' })
          return
        }
      }
      res.json({
        ok: true,
        user: {
          id: 42,
          username: demoGitlabConfig.username,
          name: demoGitlabConfig.name,
          host: 'gitlab.example.com',
        },
      })
      return
    }
    if (method === 'PUT' && p === '/setup/gitlab') {
      const body = (req.body ?? {}) as { gitlabBaseUrl?: string; gitlabPat?: string; clearPat?: boolean }
      const nextUrl = (body.gitlabBaseUrl ?? '').trim().replace(/\/+$/, '')
      if (nextUrl && !/^https?:\/\//i.test(nextUrl)) {
        res.status(400).json({ error: 'GitLab Base URL không hợp lệ', detail: null, status: 400 })
        return
      }
      if (typeof body.gitlabBaseUrl === 'string') {
        demoGitlabConfig.baseUrl = nextUrl
      }
      if (body.clearPat) {
        demoGitlabConfig.configured = false
        demoGitlabConfig.maskedPat = ''
      } else if (typeof body.gitlabPat === 'string' && body.gitlabPat.trim()) {
        const trimmed = body.gitlabPat.trim()
        demoGitlabConfig.configured = true
        demoGitlabConfig.maskedPat = trimmed.length <= 4 ? '••••' : `••••${trimmed.slice(-4)}`
      }
      res.json({
        ...fx.setupStatus,
        hasGitlabPat: demoGitlabConfig.configured,
        maskedGitlabPat: demoGitlabConfig.configured ? demoGitlabConfig.maskedPat : null,
        gitlabBaseUrl: demoGitlabConfig.baseUrl,
        repos: applyDemoRuntimeOverrides(fx.setupStatus.repos),
      })
      return
    }
    if (method === 'POST' && p === '/setup/detect-repo-runtime') {
      const body = (req.body ?? {}) as { path?: string }
      const rawPath = (body.path ?? '').trim()
      if (!rawPath) {
        res.json({ exists: false, detected: null, source: null, message: 'Vui lòng nhập đường dẫn repo trước khi tự nhận diện.' })
        return
      }
      const lower = rawPath.toLowerCase()
      const isFlutter = /flutter/.test(lower)
      const isMaui = /maui/.test(lower)
      const isAngular = /angular|\bng\b/.test(lower)
      const isFe = /(?:web|admin|client|frontend|\bfe\b|vite|react)/.test(lower)
      const isDotnet = /dotnet|csproj|\.net/.test(lower)
      const detected: RepoRuntimeConfig = isFlutter
        ? {
            role: 'mobile',
            stack: 'flutter',
            packageManager: 'flutter',
            buildCmd: 'flutter analyze',
            testCmd: 'flutter test',
            startCmd: 'flutter run',
            readyTimeoutSec: 90,
            mobile: { platform: 'android', avdName: 'Pixel_7_API_34', appId: 'com.acme.mobile', uiTestTool: 'integration_test' },
          }
        : isMaui
          ? {
              role: 'mobile',
              stack: 'dotnet-maui',
              packageManager: 'dotnet',
              buildCmd: 'dotnet build -f net8.0-android',
              startCmd: 'dotnet build -t:Run -f net8.0-android',
              readyTimeoutSec: 120,
              mobile: { platform: 'android', avdName: 'Pixel_7_API_34', appId: 'com.acme.maui', uiTestTool: 'maestro' },
            }
          : isAngular
            ? {
                role: 'frontend',
                stack: 'angular',
                packageManager: 'npm',
                proxyConfigPath: 'proxy.conf.json',
                hasUnitTests: true,
                buildCmd: 'npm run build',
                testCmd: 'npx ng test --watch=false --browsers=ChromeHeadless',
                startCmd: 'npx ng serve --port 4200 --open=false',
                healthUrl: 'http://localhost:4200',
                readyTimeoutSec: 60,
                notes: 'Proxy (proxy.conf.json): http://localhost:5000',
              }
            : isDotnet
              ? {
                  role: 'backend',
                  stack: 'dotnet',
                  packageManager: 'dotnet',
                  startupProjectPath: 'src/Demo.Api/Demo.Api.csproj',
                  launchProfile: 'Demo.Api',
                  hasUnitTests: true,
                  buildCmd: 'dotnet build "Demo.sln"',
                  testCmd: 'dotnet test "Demo.sln" --verbosity minimal',
                  startCmd: 'dotnet run --project "src/Demo.Api/Demo.Api.csproj" --launch-profile "Demo.Api" --no-launch-browser',
                  healthUrl: 'http://localhost:5000/swagger/index.html',
                  readyTimeoutSec: 45,
                }
              : isFe
                ? {
                    role: 'frontend',
                    stack: 'react-vite',
                    packageManager: 'npm',
                    hasUnitTests: true,
                    buildCmd: 'npm run build',
                    testCmd: 'npx vitest run',
                    startCmd: 'npm run dev',
                    healthUrl: 'http://localhost:5173',
                    readyTimeoutSec: 30,
                  }
                : {
                    role: 'backend',
                    stack: 'node',
                    packageManager: 'npm',
                    hasUnitTests: true,
                    buildCmd: 'npm run build',
                    testCmd: 'npm test',
                    startCmd: 'npm run dev',
                    healthUrl: 'http://127.0.0.1:3456/api/health',
                    readyTimeoutSec: 30,
                  }
      const src = isFlutter ? 'pubspec.yaml' : isMaui ? 'Acme.Mobile.csproj' : isAngular ? 'angular.json' : isDotnet ? 'Demo.sln' : 'package.json'
      res.json({
        exists: true,
        detected,
        source: src,
        candidates: isDotnet
          ? [
              {
                projectPath: 'src/Demo.Api/Demo.Api.csproj',
                name: 'Demo.Api',
                launchProfile: 'Demo.Api',
                startCmd: 'dotnet run --project "src/Demo.Api/Demo.Api.csproj" --launch-profile "Demo.Api" --no-launch-browser',
                healthUrl: 'http://localhost:5000/swagger/index.html',
                isWeb: true,
              },
              {
                projectPath: 'src/Demo.AdminApi/Demo.AdminApi.csproj',
                name: 'Demo.AdminApi',
                launchProfile: 'Demo.AdminApi',
                startCmd: 'dotnet run --project "src/Demo.AdminApi/Demo.AdminApi.csproj" --launch-profile "Demo.AdminApi" --no-launch-browser',
                healthUrl: 'http://localhost:5010/swagger/index.html',
                isWeb: true,
              },
            ]
          : undefined,
        message: `[Demo] Đã mô phỏng nhận diện từ ${src} (${detected.role}${detected.stack ? ` · ${detected.stack}` : ''}).`,
      })
      return
    }
    if (method === 'GET' && p === '/setup/repo-runtimes') {
      const merged = applyDemoRuntimeOverrides(fx.setupStatus.repos)
      const runtimes: Record<string, RepoRuntimeConfig> = {}
      for (const r of merged) {
        if (r.runtime) runtimes[r.id] = r.runtime
      }
      res.json({
        schemaVersion: 1,
        repos: merged.map((r) => ({ id: r.id, name: r.name, runtime: r.runtime ?? null })),
        runtimes,
      })
      return
    }
    const singleRtMatch = p.match(/^\/setup\/repo-runtimes\/([^/]+)$/)
    if (method === 'PUT' && singleRtMatch) {
      const repoId = (safeDecode(singleRtMatch[1]!) ?? '').trim()
      const body = (req.body ?? {}) as { runtime?: unknown }
      if (!repoId) {
        res.status(400).json({ error: 'repoId không hợp lệ', detail: null, status: 400 })
        return
      }
      if (body.runtime === null || body.runtime === undefined) {
        demoRepoRuntimes.set(repoId, undefined)
      } else {
        const parsed = repoRuntimeSchema.safeParse(body.runtime)
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Cấu hình runtime không hợp lệ', detail: null, status: 400 })
          return
        }
        demoRepoRuntimes.set(repoId, normalizeRepoRuntime(parsed.data))
      }
      res.json({
        ...fx.setupStatus,
        repos: applyDemoRuntimeOverrides(fx.setupStatus.repos),
      })
      return
    }
    if (method === 'PUT' && p === '/setup/repos-runtime') {
      const body = (req.body ?? {}) as { repos?: Array<{ id?: string; runtime?: unknown }> }
      const items = Array.isArray(body.repos) ? body.repos : []
      for (const item of items) {
        const id = typeof item.id === 'string' ? item.id.trim() : ''
        if (!id) continue
        if (item.runtime === null || item.runtime === undefined) {
          demoRepoRuntimes.set(id, undefined)
          continue
        }
        const parsed = repoRuntimeSchema.safeParse(item.runtime)
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.issues[0]?.message || 'Cấu hình runtime không hợp lệ', detail: null, status: 400 })
          return
        }
        demoRepoRuntimes.set(id, normalizeRepoRuntime(parsed.data))
      }
      res.json({
        ...fx.setupStatus,
        repos: applyDemoRuntimeOverrides(fx.setupStatus.repos),
      })
      return
    }
    if (method === 'GET' && p === '/health') {
      const fastRaw = typeof req.query.fast === 'string' ? req.query.fast.trim().toLowerCase() : ''
      if (fastRaw === '1' || fastRaw === 'true') {
        res.json({
          ok: true,
          fast: true,
          status: 'ok',
          activeSubmissions: 0,
          storageGuard: fx.about.storageGuard,
          versionFloor: fx.about.versionFloor,
          uptimeSeconds: Math.floor(process.uptime()),
        })
        return
      }
      res.json(fx.health)
      return
    }
    if (method === 'GET' && p === '/reports/activity') {
      res.json(fx.activityReport)
      return
    }
    if (method === 'GET' && p === '/reports/sprint') {
      res.json(fx.sprintReport)
      return
    }
    if (method === 'GET' && p === '/reports/worklogs') {
      res.json({
        from: fx.yesterday,
        to: fx.today,
        dailyTargetHours: 9,
        targetSeconds: 32400,
        days: [],
      })
      return
    }

    const applyIssueOverride = <T extends { key: string; summary: string; status: string; statusCategory: string | null; estimate: string | null; components: string[]; priority: string | null }>(
      item: T,
    ): T & { description?: string } => {
      const ov = demoIssueOverrides.get(item.key.toUpperCase())
      return ov ? { ...item, ...ov } : item
    }

    if (method === 'GET' && p === '/jira/my-tasks') {
      const mergedIssues = [...demoCreatedSubtasks, ...fx.activeIssues]
        .map(applyIssueOverride)
        .filter((item) => item.statusCategory !== 'done')
      res.json({
        issues: mergedIssues,
        total: mergedIssues.length,
        jql: 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC',
      })
      return
    }

    const ctxMatch = p.match(/^\/jira\/tasks\/([^/]+)\/context$/)
    if (method === 'GET' && ctxMatch) {
      const decoded = safeDecode(ctxMatch[1]!)
      if (!decoded) {
        res.status(400).json({ error: 'Mã task không hợp lệ', detail: null, status: 400 })
        return
      }
      const upperKey = decoded.toUpperCase()
      const createdMatch = demoCreatedSubtasks.find((item) => item.key === upperKey)
      if (createdMatch) {
        const applied = applyIssueOverride(createdMatch)
        const parentBase = fx.taskContextByKey(applied.parentKey)
        res.json({
          ...parentBase,
          issue: {
            ...applied,
            descriptionMarkdown: applied.description || 'Sub-task tạo từ US Breakdown (Demo Mode).',
            attachments: [],
          },
          parent: parentBase.issue,
          subtasks: [],
          folderKey: applied.parentKey,
        })
        return
      }
      const baseCtx = fx.taskContextByKey(upperKey)
      const appliedIssue = applyIssueOverride(baseCtx.issue)
      const baseSubtasks = baseCtx.subtasks.map((s) => {
        const ov = demoIssueOverrides.get(s.key.toUpperCase())
        return ov
          ? {
              ...s,
              summary: ov.summary ?? s.summary,
              status: ov.status ?? s.status,
              statusCategory: ov.statusCategory !== undefined ? ov.statusCategory : s.statusCategory,
            }
          : s
      })
      const extraChildren = demoCreatedSubtasks
        .filter((item) => item.parentKey === baseCtx.issue.key)
        .map((raw) => {
          const item = applyIssueOverride(raw)
          return {
            key: item.key,
            summary: item.summary,
            status: item.status,
            statusCategory: item.statusCategory,
            issueType: item.issueType,
            url: item.url,
          }
        })
      res.json({
        ...baseCtx,
        suggestedRepos: applyDemoRuntimeOverrides(baseCtx.suggestedRepos),
        issue: {
          ...appliedIssue,
          descriptionMarkdown: demoIssueOverrides.get(upperKey)?.description ?? baseCtx.issue.descriptionMarkdown,
        },
        subtasks: [...baseSubtasks, ...extraChildren],
      })
      return
    }

    const subtaskMetaMatch = p.match(/^\/jira\/tasks\/([^/]+)\/subtask-meta$/)
    if (method === 'GET' && subtaskMetaMatch) {
      const decoded = safeDecode(subtaskMetaMatch[1]!)
      if (!decoded) {
        res.status(400).json({ error: 'Mã task không hợp lệ', detail: null, status: 400 })
        return
      }
      const upperKey = decoded.toUpperCase()
      const createdSelf = demoCreatedSubtasks.find((item) => item.key === upperKey)
      const targetIssue = createdSelf ?? fx.activeIssues.find((item) => item.key === upperKey) ?? fx.activeIssues[0]!
      const existingSubtasks = [
        ...fx.activeIssues
          .filter((item) => item.subtask && item.parentKey === targetIssue.key)
          .map((raw) => {
            const item = applyIssueOverride(raw)
            return {
              key: item.key,
              summary: item.summary,
              status: item.status,
              statusCategory: item.statusCategory,
              issueType: item.issueType,
              url: item.url,
            }
          }),
        ...demoCreatedSubtasks
          .filter((item) => item.parentKey === targetIssue.key)
          .map((raw) => {
            const item = applyIssueOverride(raw)
            return {
              key: item.key,
              summary: item.summary,
              status: item.status,
              statusCategory: item.statusCategory,
              issueType: item.issueType,
              url: item.url,
            }
          }),
      ]
      const isAlreadySubtask = Boolean(targetIssue.subtask)
      res.json({
        projectKey: targetIssue.key.split('-')[0] || 'ACME',
        parentKey: targetIssue.key,
        parentSummary: targetIssue.summary,
        parentIssueType: targetIssue.issueType,
        dailyTargetHours: 9,
        subtaskIssueTypes: isAlreadySubtask
          ? []
          : [
              { id: '10003', name: 'Sub-task', description: 'Sub-task triển khai kỹ thuật chuẩn' },
              { id: '10004', name: 'Technical Sub-task', description: 'Sub-task hạ tầng / database / migration' },
            ],
        defaultIssueTypeId: isAlreadySubtask ? null : '10003',
        inheritedComponents: targetIssue.components ?? [],
        inheritedPriority: targetIssue.priority ?? 'Medium',
        availableComponents: [...new Set(['Inventory', 'API', 'Admin Web', 'Reporting', ...(targetIssue.components ?? [])])],
        availablePriorities: ['Highest', 'High', 'Medium', 'Low'],
        supportsTimetracking: true,
        requiredCustomFields: [],
        canCreate: !isAlreadySubtask,
        warning: isAlreadySubtask
          ? `${targetIssue.key} vốn đã là Sub-task — Jira không cho phép tạo Sub-task lồng bên trong Sub-task.`
          : null,
        existingSubtasks,
      })
      return
    }

    const bulkSubtasksMatch = p.match(/^\/jira\/tasks\/([^/]+)\/subtasks\/bulk$/)
    if (method === 'POST' && bulkSubtasksMatch) {
      const decoded = safeDecode(bulkSubtasksMatch[1]!)
      if (!decoded) {
        res.status(400).json({ error: 'Mã task không hợp lệ', detail: null, status: 400 })
        return
      }
      const parentKey = decoded.toUpperCase()
      const parentIssue = fx.activeIssues.find((item) => item.key === parentKey) ?? fx.activeIssues[0]!
      const body = (req.body ?? {}) as {
        issueTypeId?: string | null
        inheritComponents?: boolean
        inheritPriority?: boolean
        items?: BulkSubtaskItemInput[]
      }
      const items = Array.isArray(body.items) ? body.items : []
      if (items.length === 0) {
        res.status(400).json({ error: 'Cần ít nhất 1 Sub-task để tạo trên Jira', detail: null, status: 400 })
        return
      }
      const issueTypeId = body.issueTypeId?.trim() || '10003'
      const issueTypeName = issueTypeId === '10004' ? 'Technical Sub-task' : 'Sub-task'
      const projectKey = parentIssue.key.split('-')[0] || 'ACME'
      const results: BulkSubtaskItemResult[] = []
      let createdCount = 0
      let failedCount = 0

      for (let idx = 0; idx < items.length; idx += 1) {
        const item = items[idx]!
        const safeSummary = redactText((item.summary ?? '').trim(), { includeEmailsAndPaths: false }).trim()
        if (!safeSummary) {
          failedCount += 1
          results.push({ index: idx, ok: false, summary: '', error: 'Tiêu đề Sub-task không được để trống' })
          continue
        }
        const safeDesc = redactText((item.description ?? '').trim(), { includeEmailsAndPaths: false }).trim()
        const normalizedEst = normalizeJiraEstimate(item.originalEstimate)
        const key = `${projectKey}-${demoNextSubtaskNum++}`
        const url = `https://jira.acme.local/browse/${key}`
        demoCreatedSubtasks.unshift({
          key,
          summary: safeSummary,
          description: safeDesc,
          status: 'To Do',
          statusCategory: 'new',
          issueType: issueTypeName,
          subtask: true,
          priority: item.priority ?? (body.inheritPriority !== false ? parentIssue.priority : 'Medium'),
          parentKey: parentIssue.key,
          parentSummary: parentIssue.summary,
          estimate: normalizedEst,
          updated: new Date().toISOString(),
          components:
            item.components !== undefined
              ? item.components
              : body.inheritComponents !== false
                ? [...(parentIssue.components ?? [])]
                : [],
          url,
        })
        createdCount += 1
        results.push({
          index: idx,
          ok: true,
          key,
          url,
          summary: safeSummary,
          estimateApplied: normalizedEst,
          estimateWarning: null,
          error: null,
        })
      }

      res.json({
        parentKey: parentIssue.key,
        projectKey,
        issueTypeId,
        total: items.length,
        createdCount,
        failedCount,
        results,
      })
      return
    }

    const mergePreviewMatch = p.match(/^\/jira\/tasks\/([^/]+)\/subtasks\/merge-preview$/)
    if (method === 'POST' && mergePreviewMatch) {
      const decoded = safeDecode(mergePreviewMatch[1]!)
      if (!decoded) {
        res.status(400).json({ error: 'Mã task không hợp lệ', detail: null, status: 400 })
        return
      }
      const parentKey = decoded.toUpperCase()
      const body = (req.body ?? {}) as { keys?: string[] }
      const rawKeys = Array.isArray(body.keys) ? body.keys.map((k) => String(k).trim().toUpperCase()).filter(Boolean) : []
      if (rawKeys.length < 2) {
        res.status(400).json({ error: 'Cần chọn ít nhất 2 Sub-task để gộp', detail: null, status: 400 })
        return
      }
      const demoTransitions = [
        { id: '41', name: 'Cancel', toName: 'Cancelled', toCategory: 'done' as const },
        { id: '31', name: 'Done', toName: 'Done', toCategory: 'done' as const },
      ]
      const sources: MergeSubtaskPreviewSource[] = rawKeys.map((key) => {
        const created = demoCreatedSubtasks.find((item) => item.key === key)
        const base = created ?? fx.activeIssues.find((item) => item.key === key)
        const ov = demoIssueOverrides.get(key)
        const summary = ov?.summary ?? base?.summary ?? `Sub-task ${key}`
        const estimate = ov?.estimate ?? base?.estimate ?? '2h'
        const estimateSecs = jiraEstimateToSeconds(estimate)
        const desc = ov?.description ?? (created ? created.description : `Chi tiết triển khai cho ${key}.`)
        const worklogCount = key === 'ACME-1051' ? 1 : 0
        const timeSpentSeconds = key === 'ACME-1051' ? 3600 : 0
        return {
          key,
          summary,
          status: ov?.status ?? base?.status ?? 'To Do',
          statusCategory: ov?.statusCategory ?? base?.statusCategory ?? 'new',
          issueType: base?.issueType ?? 'Sub-task',
          url: `https://jira.acme.local/browse/${key}`,
          descriptionMarkdown: desc,
          originalEstimate: estimate,
          originalEstimateSeconds: estimateSecs,
          timeSpentSeconds,
          worklogCount,
          attachmentCount: 0,
          components: ov?.components ?? base?.components ?? [],
          priority: ov?.priority ?? base?.priority ?? 'Medium',
          labels: [],
          canEdit: true,
          canTransition: true,
          transitions: demoTransitions,
          suggestedCloseTransitionId: pickCloseMergeTransition(demoTransitions)?.id ?? null,
        }
      })
      const defaultTargetKey =
        sources.find((s) => s.timeSpentSeconds > 0)?.key ?? sources[0]?.key ?? null
      const dailyTargetHours = 9
      const totalOriginalEstimate = sumSubtaskOriginalEstimates(sources)
      const totalOriginalEstimateSeconds = sumSubtaskOriginalEstimateSeconds(sources)
      const exceedsOneDayLimit = totalOriginalEstimateSeconds > Math.round(dailyTargetHours * 3600)
      const warnings = sources
        .filter((s) => s.worklogCount > 0)
        .map((s) => `${s.key} đã có ${s.worklogCount} worklog (1h) — nên chọn ${s.key} làm Sub-task Đích (giữ lại).`)
      if (exceedsOneDayLimit && totalOriginalEstimate) {
        warnings.push(
          `Tổng estimate sau khi gộp (${totalOriginalEstimate}) vượt quá 1 ngày làm việc được cấu hình (${dailyTargetHours}h) — khuyến nghị giữ lại tối thiểu 2 Sub-task.`,
        )
      }

      res.json({
        parentKey,
        dailyTargetHours,
        defaultTargetKey,
        sources,
        suggestedSummary: buildMergedSubtaskSummary(sources, defaultTargetKey),
        suggestedDescription: buildMergedSubtaskDescription(sources, defaultTargetKey),
        totalOriginalEstimate,
        totalOriginalEstimateSeconds,
        exceedsOneDayLimit,
        combinedComponents: [...new Set(sources.flatMap((s) => s.components))],
        combinedLabels: [],
        suggestedPriority: sources[0]?.priority ?? 'Medium',
        warnings,
      })
      return
    }

    const mergeExecuteMatch = p.match(/^\/jira\/tasks\/([^/]+)\/subtasks\/merge$/)
    if (method === 'POST' && mergeExecuteMatch) {
      const decoded = safeDecode(mergeExecuteMatch[1]!)
      if (!decoded) {
        res.status(400).json({ error: 'Mã task không hợp lệ', detail: null, status: 400 })
        return
      }
      const parentKey = decoded.toUpperCase()
      const parentIssue = fx.activeIssues.find((item) => item.key === parentKey) ?? fx.activeIssues[0]!
      const projectKey = parentKey.split('-')[0] || 'ACME'
      const body = (req.body ?? {}) as {
        targetMode?: 'existing' | 'new'
        targetKey?: string | null
        sourceKeys?: string[]
        mergedSummary?: string
        mergedDescription?: string
        mergedOriginalEstimate?: string | null
        components?: string[]
        priority?: string | null
        closeSources?: boolean
        sourceTransitions?: Record<string, string>
        addCommentToSources?: boolean
        linkSources?: boolean
      }
      const targetMode = body.targetMode === 'new' ? 'new' : 'existing'
      const safeSummary = redactText((body.mergedSummary ?? '').trim(), { includeEmailsAndPaths: false }).trim()
      if (!safeSummary) {
        res.status(400).json({ error: 'Tiêu đề Sub-task sau khi gộp không được để trống', detail: null, status: 400 })
        return
      }
      const safeDesc = redactText((body.mergedDescription ?? '').trim(), { includeEmailsAndPaths: false }).trim()
      const normalizedEst = normalizeJiraEstimate(body.mergedOriginalEstimate)
      let targetKey = body.targetKey ? body.targetKey.trim().toUpperCase() : null
      let targetCreated = false

      if (targetMode === 'new') {
        targetKey = `${projectKey}-${demoNextSubtaskNum++}`
        targetCreated = true
        demoCreatedSubtasks.unshift({
          key: targetKey,
          summary: safeSummary,
          description: safeDesc,
          status: 'To Do',
          statusCategory: 'new',
          issueType: 'Sub-task',
          subtask: true,
          priority: body.priority ?? parentIssue.priority,
          parentKey,
          parentSummary: parentIssue.summary,
          estimate: normalizedEst,
          updated: new Date().toISOString(),
          components: body.components ?? [...(parentIssue.components ?? [])],
          url: `https://jira.acme.local/browse/${targetKey}`,
        })
      } else if (targetKey) {
        const prev = demoIssueOverrides.get(targetKey) ?? {}
        demoIssueOverrides.set(targetKey, {
          ...prev,
          summary: safeSummary,
          description: safeDesc,
          estimate: normalizedEst ?? prev.estimate ?? '4h',
          components: body.components ?? prev.components,
          priority: body.priority ?? prev.priority,
        })
      }

      const sourceKeys = Array.isArray(body.sourceKeys) ? body.sourceKeys.map((k) => String(k).trim().toUpperCase()) : []
      const closeSources = body.closeSources !== false
      const addCommentToSources = body.addCommentToSources !== false
      const linkSources = body.linkSources !== false
      const sourceResults: MergeSourceActionResult[] = []

      for (const sk of sourceKeys) {
        const tid = body.sourceTransitions?.[sk] || '41'
        const statusName = tid === '31' ? 'Done' : 'Cancelled'
        if (closeSources) {
          const prev = demoIssueOverrides.get(sk) ?? {}
          demoIssueOverrides.set(sk, {
            ...prev,
            status: statusName,
            statusCategory: 'done',
          })
        }
        sourceResults.push({
          key: sk,
          url: `https://jira.acme.local/browse/${sk}`,
          transitioned: closeSources,
          targetStatusName: closeSources ? statusName : null,
          commented: addCommentToSources,
          linked: linkSources,
          warning: null,
          error: null,
        })
      }

      res.json({
        ok: true,
        parentKey,
        targetMode,
        targetKey,
        targetUrl: targetKey ? `https://jira.acme.local/browse/${targetKey}` : null,
        targetCreated,
        updatedTarget: true,
        estimateApplied: normalizedEst,
        estimateWarning: null,
        sourceResults,
        warnings: [],
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/check-dependency') {
      res.json({
        repoId: 'be',
        hasDivergence: false,
        stagingRef: `origin/${demoWorkflowPolicy.branches.staging}`,
        developRef: `origin/${demoWorkflowPolicy.branches.develop}`,
        changedFiles: [],
        developOnlyCommits: [],
        fileOwners: [],
        warnings: [],
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/sync-dev') {
      const body = (req.body ?? {}) as { sourceBranch?: string }
      const sourceBranch = (body.sourceBranch ?? 'feature/ACME-1042-inventory-receipt').trim()
      res.json({
        repoId: 'be',
        status: 'synced',
        sourceBranch,
        devBranch: `${sourceBranch}${demoWorkflowPolicy.branches.devBranchSuffix || '-dev'}`,
        developRef: `origin/${demoWorkflowPolicy.branches.develop}`,
        baseRef: `origin/${demoWorkflowPolicy.branches.staging}`,
        appliedCommits: ['a1b2c3d'],
        skippedCommits: [],
        conflictedFiles: [],
        headSha: 'a1b2c3d4e5f6',
        log: ['Cherry-picked a1b2c3d'],
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/staging-conflict-branch') {
      const body = (req.body ?? {}) as { sourceBranch?: string }
      const sourceBranch = (body.sourceBranch ?? 'feature/ACME-1042-inventory-receipt').trim()
      res.json({
        repoId: 'be',
        status: 'created',
        sourceBranch,
        stagingConflictBranch: `${sourceBranch}${demoWorkflowPolicy.branches.stagingConflictSuffix || '-staging'}`,
        stagingRef: `origin/${demoWorkflowPolicy.branches.staging}`,
        conflictedFiles: [],
        headSha: 'b2c3d4e5f6a1',
        log: ['Merged origin/staging cleanly'],
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/pre-undraft-audit') {
      const body = (req.body ?? {}) as { branchName?: string }
      const activeBranch = (body.branchName ?? 'feature/ACME-1042-inventory-receipt').trim()
      res.json({
        repoId: 'be',
        activeBranch,
        isUsingStagingConflictBranch: activeBranch.endsWith('-staging'),
        stagingRef: `origin/${demoWorkflowPolicy.branches.staging}`,
        developRef: `origin/${demoWorkflowPolicy.branches.develop}`,
        developCommits: [{ sha: 'a1b2c3d', subject: '[ACME-1042] - enforce X-Idempotency-Key' }],
        stagingPendingCommits: [{ sha: 'a1b2c3d', subject: '[ACME-1042] - enforce X-Idempotency-Key' }],
        missingOnStagingFromDevelop: [],
        touchedFiles: ['src/Controllers/ReceiptController.cs'],
        mergeTreeSupported: true,
        mergeTreeConflict: false,
        stagingVsDevelopDiffs: [],
        stackReminders: ['BE (.NET): Chạy `dotnet ef migrations has-pending-model-changes` nếu có sửa Entity/Migration.'],
        readyToUndraft: true,
        blockingReasons: [],
        warnings: [],
      })
      return
    }

    const wlMatch = p.match(/^\/jira\/tasks\/([^/]+)\/worklogs$/)
    if (method === 'GET' && wlMatch) {
      res.json({
        timetracking: {
          originalEstimate: '8h',
          remainingEstimate: '3h',
          timeSpent: '5h',
          originalEstimateSeconds: 28800,
          remainingEstimateSeconds: 10800,
          timeSpentSeconds: 18000,
        },
        worklogs: fx.dailyPlan.existingWorklogs,
        transitions: [
          { id: '21', name: 'Chờ kiểm', toName: 'Chờ kiểm', toCategory: 'inprogress' },
          { id: '31', name: 'Done', toName: 'Done', toCategory: 'done' },
        ],
        transitionError: null,
        issueMeta: {
          issueType: 'Story',
          subtask: false,
          statusName: 'In Progress',
          statusCategory: 'inprogress',
          originalEstimateSeconds: 28800,
          reporter: {
            name: 'qa.lead',
            key: 'qa.lead',
            displayName: 'QA Lead (Demo)',
            emailAddress: 'qa@acme.example',
            accountId: 'demo-qa-1',
          },
          assignee: {
            name: 'alex.le',
            key: 'alex.le',
            displayName: 'Alexandre Le',
            emailAddress: 'alex@acme.example',
            accountId: 'demo-dev-1',
          },
        },
      })
      return
    }

    const assignableMatch = p.match(/^\/jira\/tasks\/([^/]+)\/assignable-users$/)
    if (method === 'GET' && assignableMatch) {
      const q = (typeof req.query.q === 'string' ? req.query.q : '').trim().toLowerCase()
      const demoUsers = [
        { name: 'qa.lead', key: 'qa.lead', displayName: 'QA Lead (Demo)', emailAddress: 'qa@acme.example', accountId: 'demo-qa-1' },
        { name: 'qa.linh', key: 'qa.linh', displayName: 'Linh Tester (Demo)', emailAddress: 'linh@acme.example', accountId: 'demo-qa-2' },
        { name: 'pm.owner', key: 'pm.owner', displayName: 'Product Owner (Demo)', emailAddress: 'pm@acme.example', accountId: 'demo-pm-1' },
      ]
      res.json({
        users: q
          ? demoUsers.filter((u) => `${u.displayName} ${u.name} ${u.emailAddress}`.toLowerCase().includes(q))
          : demoUsers,
      })
      return
    }

    if (method === 'GET' && p === '/task-audit/done') {
      res.json({ range: '7d', total: fx.doneAuditItems.length, items: fx.doneAuditItems })
      return
    }

    const auditMatch = p.match(/^\/task-audit\/([^/]+)$/)
    if (method === 'GET' && auditMatch) {
      const decoded = safeDecode(auditMatch[1]!)
      if (!decoded) {
        res.status(400).json({ error: 'Mã task không hợp lệ', detail: null, status: 400 })
        return
      }
      const key = decoded.toUpperCase()
      const item = fx.doneAuditItems.find((entry) => entry.key === key) ?? fx.doneAuditItems[0]!
      res.json({
        ...item,
        checkedAt: new Date().toISOString(),
        fetched: true,
        targetBranch: 'origin/staging',
        isDoneOnJira: true,
        hasMergedBranchInStaging: true,
        repos: [],
        taskPack: {
          folderKey: item.parentKey || item.key,
          dirPath: `C:/Workspace/.ai/tasks/${item.parentKey || item.key}`,
          specPath: null,
          kickoffPath: null,
          collectionPath: null,
        },
      })
      return
    }

    if (method === 'GET' && p === '/api-test/environments') {
      res.json({ environments: fx.apiEnvironments, postmanSyncConfigured: false })
      return
    }
    if (method === 'PUT' && p === '/api-test/environments') {
      res.json({ environments: fx.apiEnvironments })
      return
    }
    const apiEnvVarMatch = p.match(/^\/api-test\/environments\/([^/]+)\/variables$/)
    if (method === 'PATCH' && apiEnvVarMatch) {
      const target = fx.apiEnvironments.find((e) => e.id === apiEnvVarMatch[1]) ?? fx.apiEnvironments[0]
      res.json({ environment: target, environments: fx.apiEnvironments })
      return
    }
    const apiSuiteMatch = p.match(/^\/api-test\/tasks\/([^/]+)$/)
    if (apiSuiteMatch) {
      const decoded = safeDecode(apiSuiteMatch[1]!)
      if (!decoded) {
        res.status(400).json({ error: 'Mã task không hợp lệ', detail: null, status: 400 })
        return
      }
      const taskKey = decoded.toUpperCase()
      if (method === 'GET' || method === 'PUT') {
        res.json({ ...fx.acme1042Suite, taskKey })
        return
      }
    }
    if (method === 'POST' && p === '/api-test/execute') {
      const lead = fx.acme1042Suite.cases[0]!
      res.json({ run: lead.lastRun, suite: fx.acme1042Suite })
      return
    }

    if (method === 'GET' && p === '/daily-report') {
      res.json(fx.dailyReport)
      return
    }
    if (method === 'PUT' && p === '/daily-report/draft') {
      res.json({ ...(req.body ?? {}), updatedAt: new Date().toISOString() })
      return
    }
    if (method === 'PUT' && p === '/daily-report/config') {
      res.json(req.body ?? fx.dailyReport.config)
      return
    }

    if (method === 'GET' && p === '/daily-logwork/plan') {
      res.json(fx.dailyPlan)
      return
    }
    if (method === 'GET' && p === '/daily-logwork/config') {
      res.json(fx.dailyConfig)
      return
    }
    if (method === 'PUT' && p === '/daily-logwork/config') {
      res.json(req.body ?? fx.dailyConfig)
      return
    }
    if (method === 'GET' && p === '/daily-logwork/history') {
      res.json(fx.dailyHistory)
      return
    }
    if (method === 'GET' && p === '/daily-logwork/scheduler-status') {
      res.json(fx.schedulerStatus)
      return
    }

    // Jira Live Sync: Demo Mode không bao giờ poll Jira thật; stream chỉ gửi trạng thái + heartbeat.
    if (method === 'GET' && p === '/events/stream') {
      demoEventStream(req, res, next)
      return
    }
    if (method === 'GET' && p === '/sync/jira/status') {
      res.json(demoJiraSyncStatus())
      return
    }
    if (method === 'GET' && p === '/sync/jira/config') {
      res.json(defaultJiraSyncConfig())
      return
    }
    if (method === 'PUT' && p === '/sync/jira/config') {
      // Validate y hệt route thật nhưng không ghi file: Demo Mode chỉ đọc.
      try {
        res.json(applyJiraSyncConfigPatch(defaultJiraSyncConfig(), req.body))
      } catch (error) {
        if (!(error instanceof ApiError)) throw error
        res.status(400).json({ error: error.message, detail: error.detail ?? null, status: 400 })
      }
      return
    }
    if (method === 'POST' && p === '/sync/jira/trigger') {
      res.json({ accepted: false, reason: 'demo', status: demoJiraSyncStatus() })
      return
    }
    if (method === 'POST' && p === '/sync/jira/visibility') {
      res.json(demoJiraSyncStatus())
      return
    }
    if (method === 'GET' && p === '/sync/jira/notifications') {
      res.json(demoJiraNotifications())
      return
    }
    if (method === 'POST' && p === '/sync/jira/notifications/read-all') {
      const demo = demoJiraNotifications()
      res.json({ items: demo.items.map((item) => ({ ...item, read: true })), unreadCount: 0 })
      return
    }
    const notifReadMatch = p.match(/^\/sync\/jira\/notifications\/([^/]+)\/read$/)
    if (method === 'POST' && notifReadMatch) {
      const targetId = safeDecode(notifReadMatch[1]!) ?? ''
      const demo = demoJiraNotifications()
      const items = demo.items.map((item) => (item.id === targetId ? { ...item, read: true } : item))
      res.json({ items, unreadCount: items.filter((item) => !item.read).length })
      return
    }
    if (method === 'DELETE' && p === '/sync/jira/notifications') {
      res.json({ items: [], unreadCount: 0 })
      return
    }

    if (method === 'GET' && p === '/notes') {
      const linked = typeof req.query.linkedIssueKey === 'string' ? req.query.linkedIssueKey.trim().toUpperCase() : ''
      const scope = typeof req.query.scope === 'string' ? req.query.scope.trim() : ''
      const kind = typeof req.query.kind === 'string' ? req.query.kind.trim() : ''
      const tag = typeof req.query.tag === 'string' ? req.query.tag.trim().toLowerCase() : ''
      const member = typeof req.query.member === 'string' ? req.query.member.trim().toLowerCase() : ''
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : ''
      const includeClosed = req.query.includeClosed === 'true' || req.query.includeClosed === '1'
      const archivedParam =
        req.query.archived === 'true' || req.query.archived === '1'
          ? true
          : req.query.archived === 'false' || req.query.archived === '0'
            ? false
            : null
      const includeArchived = req.query.includeArchived === 'true' || req.query.includeArchived === '1'

      const filtered = demoNotes.filter((note) => {
        if (archivedParam === true && !note.archived) return false
        if (archivedParam === false && note.archived) return false
        if (archivedParam === null && !includeArchived && note.archived) return false
        if (scope && note.scope !== scope) return false
        if (kind && note.kind !== kind) return false
        if (tag && !(note.tags ?? []).includes(tag)) return false
        if (member && (note.targetMemberUsername ?? '').toLowerCase() !== member) return false
        if (linked && note.linkedIssueKey !== linked) return false
        if (!includeClosed && archivedParam !== true && note.scope !== 'playbook' && (note.status === 'done' || note.status === 'skipped')) {
          return false
        }
        if (q) {
          const doc = buildNoteSearchDocument(note)
          if (!matchSearchDocument(doc, q)) return false
        }
        return true
      })
      res.json({ notes: filtered, today: fx.today })
      return
    }
    if (method === 'GET' && (p === '/notes/standup-summary' || p === '/notes/standup')) {
      const done = demoNotes.filter((n) => n.status === 'done')
      res.json({
        date: fx.today,
        summary: done.map((n) => `- ${n.title}${n.linkedIssueKey ? ` (${n.linkedIssueKey})` : ''}`).join('\n') || '- Implement Batch Receipt API & Idempotency (ACME-1042)',
        notes: (done.length > 0 ? done : demoNotes.slice(0, 2)).map((n) => ({
          id: n.id,
          title: n.title,
          linkedIssueKey: n.linkedIssueKey,
        })),
        commits: ['Add batch receipt endpoint & DTO validation'],
      })
      return
    }
    if (method === 'GET' && p === '/notes/due-reminders') {
      res.json({ notes: [] })
      return
    }
    if (method === 'POST' && p === '/notes/promote') {
      const body = (req.body ?? {}) as {
        id?: string
        scope?: 'daybook' | 'task' | 'playbook'
        linkedIssueKey?: string | null
        category?: 'urgent' | 'todo' | 'waiting' | 'tech'
        pinned?: boolean
        archived?: boolean
      }
      const idx = demoNotes.findIndex((n) => n.id === body.id)
      if (idx < 0) {
        res.status(404).json({ error: 'Không thấy ghi chú', detail: null, status: 404 })
        return
      }
      const current = demoNotes[idx]!
      const updated = {
        ...current,
        scope: body.scope ?? current.scope,
        linkedIssueKey: body.linkedIssueKey !== undefined ? body.linkedIssueKey : current.linkedIssueKey,
        category: body.category ?? (body.scope === 'playbook' ? 'tech' : current.category),
        pinned: body.pinned !== undefined ? body.pinned : current.pinned,
        archived: body.archived !== undefined ? body.archived : false,
        status: body.scope === 'playbook' ? 'todo' : current.status,
        updatedAt: new Date().toISOString(),
      }
      demoNotes = demoNotes.map((n, i) => (i === idx ? updated : n))
      res.json(updated)
      return
    }
    if (method === 'POST' && p === '/notes/from-api-test') {
      const body = (req.body ?? {}) as {
        taskKey?: string | null
        scope?: 'daybook' | 'task' | 'playbook'
        title?: string
        method?: string
        url?: string
        environmentName?: string | null
        status?: number | null
        durationMs?: number | null
        body?: string
        responseBody?: string
        curl?: string
      }
      const safeUrl = redactText(body.url ?? '')
      const nowIso = new Date().toISOString()
      const created = {
        id: `note-demo-${Date.now().toString(36)}`,
        title: (body.title?.trim() || `${body.method || 'GET'} ${safeUrl}`).slice(0, 300),
        body: redactText(`**Endpoint:** \`${body.method || 'GET'} ${safeUrl}\`\n\n${body.responseBody ?? ''}`).slice(0, 8000),
        category: 'tech' as const,
        status: 'todo' as const,
        scope: body.scope ?? (body.taskKey ? ('task' as const) : ('playbook' as const)),
        kind: 'debug_recipe' as const,
        pinned: false,
        linkedIssueKey: body.taskKey ? body.taskKey.trim().toUpperCase() : null,
        targetMemberUsername: null,
        tags: ['api', 'recipe'],
        checklist: [],
        trackedSeconds: 0,
        runningSince: null,
        remindAt: null,
        reminderFired: false,
        targetDate: fx.today,
        createdAt: nowIso,
        updatedAt: nowIso,
        completedAt: null,
        loggedToWorklog: false,
        queuedForWorklog: false,
        sortOrder: -demoNotes.length,
        archived: false,
        gitContext: null,
        debugRecipe: {
          method: (body.method || 'GET').toUpperCase(),
          url: safeUrl,
          environmentName: body.environmentName ?? null,
          status: body.status ?? null,
          durationMs: body.durationMs ?? null,
          requestSummary: redactText(body.body ?? ''),
          responseSnippet: redactText(body.responseBody ?? ''),
        },
        secretWarnings: [],
        sensitiveRedacted: true,
        mdRelativePath: null,
        overdueDays: 0,
        displaySeconds: 0,
        running: false,
      }
      demoNotes = [created, ...demoNotes]
      res.json(created)
      return
    }
    if (method === 'POST' && p === '/notes/checkpoint') {
      const body = (req.body ?? {}) as { title?: string; body?: string; linkedIssueKey?: string | null }
      const nowIso = new Date().toISOString()
      const linked = body.linkedIssueKey ? body.linkedIssueKey.trim().toUpperCase() : null
      const created = {
        id: `note-demo-${Date.now().toString(36)}`,
        title: (body.title ?? '').trim() || 'Checkpoint',
        body: (body.body ?? '').trim(),
        category: 'todo' as const,
        status: 'todo' as const,
        scope: linked ? ('task' as const) : ('daybook' as const),
        kind: 'breadcrumb' as const,
        pinned: true,
        linkedIssueKey: linked,
        targetMemberUsername: null,
        tags: ['checkpoint'],
        checklist: [],
        trackedSeconds: 0,
        runningSince: null,
        remindAt: null,
        reminderFired: false,
        targetDate: fx.today,
        createdAt: nowIso,
        updatedAt: nowIso,
        completedAt: null,
        loggedToWorklog: false,
        queuedForWorklog: false,
        sortOrder: -demoNotes.length,
        archived: false,
        gitContext: null,
        debugRecipe: null,
        secretWarnings: [],
        sensitiveRedacted: false,
        mdRelativePath: null,
        overdueDays: 0,
        displaySeconds: 0,
        running: false,
      }
      demoNotes = [created, ...demoNotes]
      res.json(created)
      return
    }
    if (method === 'POST' && p === '/notes/clear-done') {
      let clearedCount = 0
      demoNotes = demoNotes.map((n) => {
        if (n.status === 'done' && !n.archived && n.scope !== 'playbook') {
          clearedCount += 1
          return { ...n, archived: true }
        }
        return n
      })
      res.json({ clearedCount })
      return
    }
    if (method === 'POST' && p === '/notes/defer-reminders') {
      const nextWorkDay = nextWorkDayIso(fx.today, [1, 2, 3, 4, 5], [])
      const [y, m, d] = nextWorkDay.split('-').map(Number)
      const nextRemindAt = formatJiraDcTimestamp(new Date(y!, (m ?? 1) - 1, d ?? 1, 9, 0, 0, 0))
      const noteIds: string[] = []
      demoNotes = demoNotes.map((n) => {
        if (isNoteReminderPendingToday(n, fx.today)) {
          noteIds.push(n.id)
          return {
            ...n,
            remindAt: nextRemindAt,
            reminderFired: false,
            targetDate: n.targetDate <= fx.today ? nextWorkDay : n.targetDate,
            updatedAt: new Date().toISOString(),
          }
        }
        return n
      })
      demoRemindersDeferred = true
      res.json({
        ok: true,
        deferredCount: Math.max(noteIds.length, 1),
        nextWorkDay,
        nextRemindAt,
        noteIds,
      })
      return
    }
    if (method === 'POST' && p === '/notes/attachments') {
      try {
        const body = (req.body ?? {}) as { noteId?: string | null; mimeType?: string; dataBase64?: string; alt?: string }
        const parsed = parseNoteAttachmentPayload({
          noteId: body.noteId,
          mimeType: body.mimeType,
          dataBase64: typeof body.dataBase64 === 'string' ? body.dataBase64 : '',
          alt: body.alt,
        })
        const filename = buildAttachmentFilename(parsed.safeNoteId, parsed.ext, Date.now())
        demoAttachments.set(filename, { mimeType: parsed.mimeType, buffer: parsed.buffer })
        const url = `/api/notes/attachments/${filename}`
        res.json({
          ok: true,
          filename,
          url,
          markdown: `![${parsed.alt}](${url})`,
          mimeType: parsed.mimeType,
          sizeBytes: parsed.buffer.length,
        })
      } catch (error) {
        if (error instanceof ApiError) {
          res.status(error.status).json({ error: error.message, detail: error.detail ?? null, status: error.status })
          return
        }
        throw error
      }
      return
    }
    const noteAttachmentMatch = p.match(/^\/notes\/attachments\/([^/]+)$/)
    if (method === 'GET' && noteAttachmentMatch) {
      const decoded = safeDecode(noteAttachmentMatch[1]!) ?? ''
      try {
        const { filename } = assertSafeAttachmentFilename(decoded)
        const stored = demoAttachments.get(filename)
        if (!stored) {
          res.status(404).json({ error: 'Không tìm thấy ảnh đính kèm', detail: null, status: 404 })
          return
        }
        res.setHeader('Content-Type', stored.mimeType)
        res.setHeader('X-Content-Type-Options', 'nosniff')
        res.setHeader('Cache-Control', 'private, max-age=86400')
        res.send(stored.buffer)
      } catch (error) {
        if (error instanceof ApiError) {
          res.status(error.status).json({ error: error.message, detail: null, status: error.status })
          return
        }
        throw error
      }
      return
    }
    if (method === 'POST' && p === '/notes/reorder') {
      const orderedIds = Array.isArray((req.body as { orderedIds?: unknown })?.orderedIds)
        ? ((req.body as { orderedIds: string[] }).orderedIds)
        : []
      const rank = new Map(orderedIds.map((id, idx) => [id, idx]))
      demoNotes = [...demoNotes].sort((a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999))
      res.json({ notes: demoNotes, today: fx.today })
      return
    }
    if (method === 'POST' && p === '/notes') {
      const body = (req.body ?? {}) as Record<string, unknown>
      const rawText = typeof body.rawInput === 'string' ? body.rawInput : typeof body.raw === 'string' ? body.raw : ''
      const parsed = rawText.trim() ? parseSmartNoteCapture(rawText) : null
      const title = (parsed?.title || (typeof body.title === 'string' ? body.title : '')).trim() || 'Ghi chú Demo'
      const rawBody = typeof body.body === 'string' ? body.body : parsed?.body ?? ''
      const linked = (parsed?.linkedIssueKey || (typeof body.linkedIssueKey === 'string' ? body.linkedIssueKey.trim().toUpperCase() : '') || null) as string | null
      const nowIso = new Date().toISOString()
      const mask = body.maskSecrets === true
      const safeTitle = mask ? redactText(title) : title
      const safeBody = mask ? redactText(rawBody) : rawBody
      const category = (parsed?.category === 'urgent' ? 'urgent' : typeof body.category === 'string' ? body.category : parsed?.category ?? 'todo') as 'urgent' | 'todo' | 'waiting' | 'tech'
      const scope = (typeof body.scope === 'string' ? body.scope : linked ? 'task' : category === 'tech' ? 'playbook' : 'daybook') as 'daybook' | 'task' | 'playbook'
      const created = {
        id: `note-demo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        title: safeTitle,
        body: safeBody,
        category,
        status: 'todo' as const,
        scope,
        kind: (typeof body.kind === 'string' ? body.kind : 'note') as 'note' | 'breadcrumb' | 'debug_recipe' | 'leader_private',
        pinned: body.pinned === true || parsed?.pinned === true,
        linkedIssueKey: linked,
        targetMemberUsername: typeof body.targetMemberUsername === 'string' ? body.targetMemberUsername : null,
        tags: [...(parsed?.tags ?? []), ...(Array.isArray(body.tags) ? (body.tags as string[]) : [])],
        checklist: Array.isArray(body.checklist)
          ? (body.checklist as Array<{ id?: string; text: string; done?: boolean }>).map((c, idx) => ({
              id: c.id || `chk-${Date.now()}-${idx}`,
              text: c.text,
              done: c.done === true,
            }))
          : [],
        trackedSeconds: 0,
        runningSince: null,
        remindAt: parsed?.remindAt ?? (typeof body.remindAt === 'string' ? body.remindAt : null),
        reminderFired: false,
        targetDate: typeof body.targetDate === 'string' && body.targetDate ? body.targetDate : fx.today,
        createdAt: nowIso,
        updatedAt: nowIso,
        completedAt: null,
        loggedToWorklog: false,
        queuedForWorklog: false,
        sortOrder: -demoNotes.length,
        archived: false,
        gitContext: null,
        debugRecipe: null,
        secretWarnings: detectSecrets(`${safeTitle}\n${safeBody}`),
        sensitiveRedacted: mask,
        mdRelativePath: null,
        overdueDays: 0,
        displaySeconds: 0,
        running: false,
      }
      demoNotes = [created, ...demoNotes]
      res.json(created)
      return
    }
    const noteQueueMatch = p.match(/^\/notes\/([^/]+)\/queue-worklog$/)
    if (method === 'POST' && noteQueueMatch) {
      const id = safeDecode(noteQueueMatch[1]!)
      const idx = demoNotes.findIndex((n) => n.id === id)
      if (idx < 0) {
        res.status(404).json({ error: 'Không thấy ghi chú', detail: null, status: 404 })
        return
      }
      const current = demoNotes[idx]!
      const bodyKey = typeof (req.body as { issueKey?: string | null })?.issueKey === 'string'
        ? (req.body as { issueKey: string }).issueKey.trim().toUpperCase()
        : null
      const targetKey = bodyKey || current.linkedIssueKey || 'ACME-1042'
      const updated = { ...current, linkedIssueKey: targetKey, queuedForWorklog: true, updatedAt: new Date().toISOString() }
      demoNotes = demoNotes.map((n, i) => (i === idx ? updated : n))
      res.json({ note: updated, issueKey: targetKey })
      return
    }
    const noteTimerMatch = p.match(/^\/notes\/([^/]+)\/timer\/(start|pause|reset)$/)
    if (method === 'POST' && noteTimerMatch) {
      const id = safeDecode(noteTimerMatch[1]!)
      const action = noteTimerMatch[2]!
      const idx = demoNotes.findIndex((n) => n.id === id)
      if (idx < 0) {
        res.status(404).json({ error: 'Không thấy ghi chú', detail: null, status: 404 })
        return
      }
      const nowMs = Date.now()
      demoNotes = demoNotes.map((n, i) => {
        if (i !== idx) {
          return action === 'start' && n.runningSince != null
            ? { ...n, trackedSeconds: Math.round(n.trackedSeconds + (nowMs - n.runningSince) / 1000), runningSince: null, running: false }
            : n
        }
        if (action === 'reset') return { ...n, trackedSeconds: 0, displaySeconds: 0, runningSince: null, running: false }
        if (action === 'pause') {
          const secs = n.runningSince != null ? Math.round(n.trackedSeconds + (nowMs - n.runningSince) / 1000) : n.trackedSeconds
          return { ...n, trackedSeconds: secs, displaySeconds: secs, runningSince: null, running: false }
        }
        return n.runningSince == null ? { ...n, runningSince: nowMs, running: true } : n
      })
      res.json(demoNotes[idx])
      return
    }
    const noteIdMatch = p.match(/^\/notes\/([^/]+)$/)
    if (noteIdMatch && (method === 'GET' || method === 'PATCH' || method === 'DELETE')) {
      const id = safeDecode(noteIdMatch[1]!)
      const idx = demoNotes.findIndex((n) => n.id === id)
      if (idx < 0) {
        res.status(404).json({ error: 'Không thấy ghi chú', detail: null, status: 404 })
        return
      }
      if (method === 'GET') {
        res.json(demoNotes[idx])
        return
      }
      if (method === 'DELETE') {
        demoNotes = demoNotes.filter((n) => n.id !== id)
        res.json({ ok: true })
        return
      }
      const current = demoNotes[idx]!
      const patch = (req.body ?? {}) as Record<string, unknown>
      const rawTitle = typeof patch.title === 'string' ? patch.title : current.title
      const rawBody = typeof patch.body === 'string' ? patch.body : current.body
      const mask = patch.maskSecrets === true
      const nextStatus = typeof patch.status === 'string' ? patch.status : current.status
      const updated = {
        ...current,
        title: mask ? redactText(rawTitle) : rawTitle,
        body: mask ? redactText(rawBody) : rawBody,
        category: (typeof patch.category === 'string' ? patch.category : current.category) as 'urgent' | 'todo' | 'waiting' | 'tech',
        status: nextStatus as 'todo' | 'in_progress' | 'done' | 'skipped',
        scope: (typeof patch.scope === 'string' ? patch.scope : current.scope) as 'daybook' | 'task' | 'playbook',
        kind: (typeof patch.kind === 'string' ? patch.kind : current.kind) as 'note' | 'breadcrumb' | 'debug_recipe' | 'leader_private',
        pinned: typeof patch.pinned === 'boolean' ? patch.pinned : current.pinned,
        linkedIssueKey: patch.linkedIssueKey !== undefined ? (typeof patch.linkedIssueKey === 'string' ? patch.linkedIssueKey.trim().toUpperCase() || null : null) : current.linkedIssueKey,
        tags: Array.isArray(patch.tags) ? (patch.tags as string[]) : current.tags,
        checklist: Array.isArray(patch.checklist) ? (patch.checklist as Array<{ id?: string; text: string; done?: boolean }>).map((c, cIdx) => ({ id: c.id || `chk-${cIdx}`, text: c.text, done: c.done === true })) : current.checklist,
        archived: typeof patch.archived === 'boolean' ? patch.archived : nextStatus !== 'done' ? false : current.archived,
        completedAt: nextStatus === 'done' ? (current.completedAt ?? new Date().toISOString()) : null,
        updatedAt: new Date().toISOString(),
        sensitiveRedacted: mask || current.sensitiveRedacted,
        secretWarnings: detectSecrets(`${mask ? redactText(rawTitle) : rawTitle}\n${mask ? redactText(rawBody) : rawBody}`),
      }
      demoNotes = demoNotes.map((n, i) => (i === idx ? updated : n))
      res.json(updated)
      return
    }
    if (method === 'POST' && p === '/task-pack/generate') {
      const raw = (req.body ?? {}) as Partial<TaskPackInput>
      const folderKey = String(raw.folderKey || raw.issue?.key || 'ACME-1040').trim().toUpperCase()
      if (!/^[A-Z][A-Z0-9]+-\d+$/.test(folderKey)) {
        res.status(400).json({ error: 'folderKey không hợp lệ', detail: 'Chỉ nhận dạng ACME-1042', status: 400 })
        return
      }
      const demoRepos = applyDemoRuntimeOverrides(fx.setupStatus.repos) as RepoWithRuntime[]
      const profile: PromptProfile =
        raw.promptProfile === 'light' || raw.promptProfile === 'strict' ? raw.promptProfile : 'standard'
      const normalizedInput: TaskPackInput = {
        issue: {
          key: raw.issue?.key || 'ACME-1042',
          summary: raw.issue?.summary || 'Implement Batch Receipt API & Idempotency Guard',
          url: raw.issue?.url,
          issueType: raw.issue?.issueType,
          status: raw.issue?.status,
          estimate: raw.issue?.estimate,
          descriptionMarkdown: raw.issue?.descriptionMarkdown,
        },
        parent: raw.parent ?? null,
        includedSubtasks: Array.isArray(raw.includedSubtasks) ? raw.includedSubtasks : [],
        folderKey,
        confluenceDocs: Array.isArray(raw.confluenceDocs) ? raw.confluenceDocs : [],
        figmaUrls: Array.isArray(raw.figmaUrls) ? raw.figmaUrls : [],
        selectedRepos: Array.isArray(raw.selectedRepos) ? raw.selectedRepos : [],
        extraNotes: raw.extraNotes,
        pastedImages: Array.isArray(raw.pastedImages) ? raw.pastedImages : [],
        jiraAttachments: Array.isArray(raw.jiraAttachments) ? raw.jiraAttachments : [],
        specMarkdown: raw.specMarkdown,
        dryRun: Boolean(raw.dryRun),
        promptProfile: profile,
        acceptanceCriteria: Array.isArray(raw.acceptanceCriteria) ? raw.acceptanceCriteria : [],
        relatedFolderKeys: Array.isArray(raw.relatedFolderKeys) ? raw.relatedFolderKeys : [],
        includeParentDossier: raw.includeParentDossier,
      }
      const demoAllMatches = findRelatedAiTasks(
        {
          folderKey,
          issueKey: normalizedInput.issue.key,
          parentKey: normalizedInput.parent?.key ?? null,
          summary: normalizedInput.issue.summary,
          description: normalizedInput.issue.descriptionMarkdown,
          components: normalizedInput.issue.components,
          labels: normalizedInput.issue.labels,
          jiraLinks: normalizedInput.issue.jiraLinks,
        },
        fx.taskGraphEntries,
      )
      const selectedKeys = new Set(
        (normalizedInput.relatedFolderKeys ?? []).map((k) => k.trim().toUpperCase()).filter((k) => k && k !== folderKey),
      )
      const selectedMatches: RelatedTaskMatch[] = []
      for (const k of selectedKeys) {
        const hit = demoAllMatches.find((m) => m.entry.folderKey.toUpperCase() === k)
        if (hit) selectedMatches.push(hit)
      }
      const otherMatches = demoAllMatches.filter((m) => !selectedKeys.has(m.entry.folderKey.toUpperCase()))
      const parentUpper = (normalizedInput.parent?.key || '').trim().toUpperCase()
      const dossierGroupKey =
        normalizedInput.includeParentDossier !== false && parentUpper === 'ACME-1040' ? 'ACME-1040' : null
      const relatedContextMarkdown =
        selectedMatches.length > 0
          ? buildRelatedContextMarkdown({
              folderKey,
              selectedMatches,
              otherMatches,
              handoverOverrides: fx.handoverMarkdownByFolder,
              specOverrides: fx.specExcerptByFolder,
              dossierGroupKey,
              runtimeSecretsOverride: [],
            })
          : null

      const specMarkdown =
        typeof normalizedInput.specMarkdown === 'string'
          ? normalizedInput.specMarkdown
          : renderSpec(normalizedInput, folderKey)
      const kickoffMarkdown = renderKickoff(normalizedInput, folderKey, fx.setupStatus.defaultBaseBranch, {
        reposOverride: demoRepos,
        aiTasksRootOverride: fx.setupStatus.aiTasksRoot,
        runtimeSecretsOverride: [],
        hasRelatedContext: Boolean(relatedContextMarkdown),
        dossierGroupKey,
      })
      const bugReproEnforced = profile === 'strict' && isBugLikeIssue(normalizedInput.issue)
      const rawCheckBlob = `${normalizedInput.extraNotes ?? ''}\n${(normalizedInput.acceptanceCriteria ?? []).join('\n')}\n${normalizedInput.issue.summary}`
      const secretsRedacted = detectSecrets(rawCheckBlob).length > 0
      res.json({
        folderKey,
        specPath: normalizedInput.dryRun ? null : `${fx.setupStatus.aiTasksRoot}/${folderKey}/spec.md`,
        kickoffPath: normalizedInput.dryRun ? null : `${fx.setupStatus.aiTasksRoot}/${folderKey}/kickoff-prompt.md`,
        assetsPath: normalizedInput.dryRun ? null : `${fx.setupStatus.aiTasksRoot}/${folderKey}/assets`,
        specMarkdown,
        kickoffMarkdown,
        wrote: !normalizedInput.dryRun,
        savedAssets: normalizedInput.dryRun ? undefined : [],
        warnings: [],
        promptProfile: profile,
        bugReproEnforced,
        secretsRedacted,
        relatedContextPath:
          !normalizedInput.dryRun && relatedContextMarkdown
            ? `${fx.setupStatus.aiTasksRoot}/${folderKey}/related-context.md`
            : null,
        relatedContextMarkdown,
        dossierPath: dossierGroupKey ? `C:/Workspace/.ai/dossiers/${dossierGroupKey}-dossier.md` : null,
      })
      return
    }

    if (method === 'POST' && p === '/task-pack/generate-batch') {
      const raw = (req.body ?? {}) as {
        parentIssue?: { key?: string; summary?: string }
        subtasks?: Array<{ key?: string; summary?: string }>
      }
      const parentKey = String(raw.parentIssue?.key || 'ACME-1040').trim().toUpperCase()
      const subtasks = Array.isArray(raw.subtasks) ? raw.subtasks : []
      const results = subtasks.map((sub) => {
        const subKey = String(sub.key || '').trim().toUpperCase()
        if (!/^[A-Z][A-Z0-9]+-\d+$/.test(subKey)) {
          return {
            issueKey: subKey || 'UNKNOWN',
            folderKey: subKey || 'UNKNOWN',
            ok: false,
            error: 'Mã Sub-task không hợp lệ',
          }
        }
        return {
          issueKey: subKey,
          folderKey: subKey,
          ok: true,
          specPath: `${fx.setupStatus.aiTasksRoot}/${subKey}/spec.md`,
          kickoffPath: `${fx.setupStatus.aiTasksRoot}/${subKey}/kickoff-prompt.md`,
        }
      })
      const succeededCount = results.filter((r) => r.ok).length
      res.json({
        parentKey,
        total: results.length,
        succeededCount,
        failedCount: results.length - succeededCount,
        results,
      })
      return
    }

    if (method === 'GET' && p === '/task-pack/related') {
      const issueKey = (typeof req.query.issueKey === 'string' ? req.query.issueKey.trim() : 'ACME-1042').toUpperCase()
      const parentKey = typeof req.query.parentKey === 'string' ? req.query.parentKey.trim().toUpperCase() : ''
      const folderKey = typeof req.query.folderKey === 'string' ? req.query.folderKey.trim().toUpperCase() : ''
      const summary = typeof req.query.summary === 'string' ? req.query.summary : ''
      const parseCsv = (val: unknown) =>
        typeof val === 'string' ? val.split(',').map((s) => s.trim()).filter(Boolean) : []
      const matches = findRelatedAiTasks(
        {
          folderKey: folderKey || undefined,
          issueKey,
          parentKey: parentKey || null,
          summary,
          components: parseCsv(req.query.components),
          labels: parseCsv(req.query.labels),
          devNoteBacklinks: issueKey === 'ACME-1042' || issueKey === 'ACME-1048' ? ['ACME-1041'] : [],
        },
        fx.taskGraphEntries,
      )
      const dossierAvailable = parentKey === 'ACME-1040' || issueKey === 'ACME-1042' || issueKey === 'ACME-1048'
      res.json({
        matches,
        indexTotal: fx.taskGraphEntries.length,
        dossierAvailable,
        dossierGroupKey: dossierAvailable ? 'ACME-1040' : null,
      })
      return
    }

    if (method === 'POST' && (p === '/task-pack/knowledge/rebuild' || p === '/task-pack/graph/rebuild')) {
      res.json({
        ok: true,
        indexPath: 'C:/Workspace/.dev-orchestrator-demo/data/task-graph.json',
        totalEntries: fx.taskGraphEntries.length,
        dossiersUpdated: ['C:/Workspace/.ai/dossiers/ACME-1040-dossier.md'],
      })
      return
    }

    if (method === 'GET' && p === '/task-pack/handover') {
      const folderKey = (typeof req.query.folderKey === 'string' ? req.query.folderKey.trim() : '').toUpperCase()
      if (!/^[A-Z][A-Z0-9]+-\d+$/.test(folderKey)) {
        res.status(400).json({ error: 'folderKey không hợp lệ', detail: 'Chỉ nhận dạng ACME-1042', status: 400 })
        return
      }
      const md = fx.handoverMarkdownByFolder.get(folderKey) ?? null
      res.json({
        folderKey,
        exists: Boolean(md),
        path: `${fx.setupStatus.aiTasksRoot}/${folderKey}/handover.md`,
        markdown: md,
      })
      return
    }

    if (method === 'GET' && p === '/task-pack/verification-report') {
      const folderKey = (typeof req.query.folderKey === 'string' ? req.query.folderKey.trim() : '').toUpperCase()
      if (!/^[A-Z][A-Z0-9]+-\d+$/.test(folderKey)) {
        res.status(400).json({ error: 'folderKey không hợp lệ', detail: 'Chỉ nhận dạng ACME-1042', status: 400 })
        return
      }
      const reportPath = `${fx.setupStatus.aiTasksRoot}/${folderKey}/verification-report.md`
      if (folderKey === 'ACME-1042' || folderKey === 'ACME-1040') {
        const sample = [
          '---',
          'status: PASS',
          'profile: standard',
          `issueKey: ${folderKey}`,
          `updatedAt: ${new Date().toISOString()}`,
          '---',
          '',
          `# Verification Report — ${folderKey}`,
          '',
          '## Build & Unit Test',
          '| Repo | Build | Unit Test | Ghi chú |',
          '|------|-------|-----------|---------|',
          '| acme-core-api | PASS | 42/42 | Clean strict build |',
          '| acme-admin-web | PASS | 28/28 | Zero TS errors |',
          '',
          '## Runtime Start & Healthcheck',
          '- `acme-core-api`: URL `http://127.0.0.1:3456/api/health` · ready sau 3s · đã tắt PID nền: `[x]`',
          '- `acme-admin-web`: URL `http://127.0.0.1:5173` · ready sau 2s · đã tắt PID nền: `[x]`',
          '',
          '## Bằng chứng ảnh chụp màn hình (Mobile UI)',
          '- ![Màn hình đầu](./screenshots/01-initial.png) — Không tràn khung, header rõ nét.',
          '- ![Danh sách đã tải](./screenshots/02-loaded.png) — Hiển thị đủ card dữ liệu, nút CTA không bị che.',
          '',
          '## Kịch bản đã test thật (API / UI / Edge Cases)',
          '- [x] Happy path: POST `/api/receipts` với `X-Idempotency-Key` trả `200 OK`',
          '- [x] Negative case 1: Gửi trùng key trả đúng bản ghi cũ, không tạo double receipt',
          '- [x] Negative case 2: Thiếu trường số lượng trả `400 Bad Request` rõ ràng',
          '- [x] UI flow: 0 `console.error`, 0 `pageerror`, 0 HTTP 5xx',
          '',
          '## Bug đã tự phát hiện & tự sửa trong Phase 4',
          '- Vòng 1: Modal submit chưa disable nút khi đang gọi API — đã bổ sung guard `submitting` và test lại PASS.',
          '',
          '## Cần Dev test tay thêm',
          '- Kiểm tra lại dữ liệu mẫu số lượng lớn (>500 dòng) trên Staging trước khi bàn giao QA.',
        ].join('\n')
        res.json(parseVerificationReportMarkdown(sample, folderKey, reportPath, new Date().toISOString(), []))
        return
      }
      if (folderKey === 'ACME-1048') {
        const samplePartial = [
          '---',
          'status: PARTIAL',
          'profile: strict',
          'issueKey: ACME-1048',
          `updatedAt: ${new Date().toISOString()}`,
          '---',
          '',
          '# Verification Report — ACME-1048',
          '',
          '## Build & Unit Test',
          '- acme-core-api: PASS (19/19)',
          '',
          '## Runtime Start & Healthcheck',
          '- Chưa kết nối được DB local cho ca batch decimal 3 số lẻ.',
          '',
          '## Kịch bản đã test thật (Edge Cases)',
          '- [x] Làm tròn số lẻ 0.335 → 0.34 đúng theo spec',
          '- [ ] Kiểm thử concurrent update trên Staging DB',
          '',
          '## Bug đã tự phát hiện & tự sửa trong Phase 4',
          '- Không phát sinh lỗi mới.',
        ].join('\n')
        res.json(parseVerificationReportMarkdown(samplePartial, folderKey, reportPath, new Date().toISOString(), []))
        return
      }
      res.json({
        folderKey,
        exists: false,
        path: reportPath,
        status: null,
        updatedAt: null,
        checkedCount: 0,
        totalChecks: 0,
        sections: { build: false, test: false, runtime: false, edgeCases: false, bugsFixed: false },
        screenshots: [],
        previewMarkdown: null,
        error: null,
      })
      return
    }

    if (method === 'GET' && p === '/task-pack/verification-asset') {
      const folderKey = (typeof req.query.folderKey === 'string' ? req.query.folderKey.trim() : '').toUpperCase()
      const fileRaw = typeof req.query.file === 'string' ? req.query.file.trim() : ''
      if (!/^[A-Z][A-Z0-9]+-\d+$/.test(folderKey)) {
        res.status(400).json({ error: 'folderKey không hợp lệ', detail: 'Chỉ nhận dạng ACME-1042', status: 400 })
        return
      }
      let safeFile = ''
      try {
        safeFile = assertSafeScreenshotFilename(fileRaw)
      } catch (err) {
        const msg = err instanceof ApiError ? err.message : 'Tên file ảnh không hợp lệ'
        res.status(400).json({ error: msg, detail: null, status: 400 })
        return
      }
      const imgBuf =
        folderKey === 'ACME-1042' || folderKey === 'ACME-1040'
          ? DEMO_MOBILE_SCREENSHOTS[safeFile.toLowerCase()]
          : undefined
      if (!imgBuf) {
        res.status(404).json({ error: 'Không tìm thấy ảnh screenshot demo', detail: null, status: 404 })
        return
      }
      res.setHeader('Content-Type', 'image/png')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Cache-Control', 'no-store')
      res.send(imgBuf)
      return
    }

    if (method === 'POST' && (p === '/task-pack/append-note' || p === '/taskpack/append-note')) {
      const body = (req.body ?? {}) as { folderKey?: string; targetFile?: 'spec.md' | 'kickoff-prompt.md'; title?: string; body?: string }
      const safeTitle = redactText((body.title ?? '').trim())
      const safeBody = redactText((body.body ?? '').trim())
      const appendedMarkdown = safeBody ? `### ${safeTitle}\n\n${safeBody}` : `### ${safeTitle}`
      res.json({
        ok: true,
        folderKey: (body.folderKey || 'ACME-1042').toUpperCase(),
        targetFile: body.targetFile === 'kickoff-prompt.md' ? 'kickoff-prompt.md' : 'spec.md',
        targetPath: `~/.dev-orchestrator/tasks/${(body.folderKey || 'ACME-1042').toUpperCase()}/${body.targetFile === 'kickoff-prompt.md' ? 'kickoff-prompt.md' : 'spec.md'}`,
        existed: true,
        appendedMarkdown,
        secretsRedacted: safeTitle !== (body.title ?? '').trim() || safeBody !== (body.body ?? '').trim(),
      })
      return
    }

    if (method === 'POST' && p === '/task-pack/save-breakdown-prompt') {
      const body = (req.body ?? {}) as { folderKey?: string; issueKey?: string; promptMarkdown?: string }
      const rawPrompt = (body.promptMarkdown ?? '').trim()
      const safePrompt = redactText(rawPrompt, { includeEmailsAndPaths: false })
      const folderKey = (body.folderKey || 'ACME-1042').toUpperCase()
      const issueKey = (body.issueKey || folderKey).toUpperCase()
      const syncKey = `${folderKey}:${issueKey}`
      demoBreakdownPrompts.add(syncKey)
      const promptPath = `C:/Workspace/.ai/tasks/${folderKey}/${issueKey}-breakdown-prompt.md`
      const resultPath = `C:/Workspace/.ai/tasks/${folderKey}/${issueKey}-breakdown-subtasks.json`
      res.json({
        ok: true,
        folderKey,
        issueKey,
        promptPath,
        resultPath,
        agentCommand: `Đọc yêu cầu phân rã trong "${promptPath}", quét codebase thực tế và ghi kết quả JSON Sub-task hợp lệ vào "${resultPath}".`,
        secretsRedacted: safePrompt !== rawPrompt,
      })
      return
    }

    if (method === 'GET' && p === '/task-pack/breakdown-sync') {
      const folderKey = (typeof req.query.folderKey === 'string' && req.query.folderKey.trim()
        ? req.query.folderKey.trim()
        : 'ACME-1042'
      ).toUpperCase()
      const issueKey = (typeof req.query.issueKey === 'string' && req.query.issueKey.trim()
        ? req.query.issueKey.trim()
        : folderKey
      ).toUpperCase()
      const syncKey = `${folderKey}:${issueKey}`
      const promptPath = `C:/Workspace/.ai/tasks/${folderKey}/${issueKey}-breakdown-prompt.md`
      const resultPath = `C:/Workspace/.ai/tasks/${folderKey}/${issueKey}-breakdown-subtasks.json`
      const stored = demoBreakdownResults.get(syncKey) ?? null
      const appliedList = demoBreakdownApplied.get(syncKey) ?? []
      const matched = stored ? appliedList.find((item) => item.contentHash === stored.contentHash) ?? null : null
      res.json({
        folderKey,
        issueKey,
        promptPath,
        resultPath,
        promptExists: demoBreakdownPrompts.has(syncKey),
        exists: Boolean(stored),
        rawText: stored?.rawText ?? null,
        updatedAt: stored?.updatedAt ?? null,
        contentHash: stored?.contentHash ?? null,
        alreadyApplied: Boolean(matched),
        appliedAt: matched?.appliedAt ?? null,
        appliedKeys: matched?.createdKeys ?? [],
        error: null,
      })
      return
    }

    if (method === 'POST' && p === '/task-pack/breakdown-sync/applied') {
      const body = (req.body ?? {}) as {
        folderKey?: string
        issueKey?: string
        contentHash?: string
        createdKeys?: string[]
      }
      const folderKey = (body.folderKey || 'ACME-1042').toUpperCase()
      const issueKey = (body.issueKey || folderKey).toUpperCase()
      const contentHash = (body.contentHash || '').trim().toLowerCase()
      if (!/^[a-f0-9]{64}$/.test(contentHash)) {
        res.status(400).json({ error: 'contentHash không hợp lệ', detail: null, status: 400 })
        return
      }
      const syncKey = `${folderKey}:${issueKey}`
      const appliedAt = new Date().toISOString()
      const createdKeys = Array.isArray(body.createdKeys) ? body.createdKeys.map((k) => String(k).toUpperCase()) : []
      const prev = (demoBreakdownApplied.get(syncKey) ?? []).filter((item) => item.contentHash !== contentHash)
      demoBreakdownApplied.set(syncKey, [{ contentHash, appliedAt, createdKeys }, ...prev].slice(0, 20))
      res.json({ ok: true, folderKey, issueKey, contentHash, appliedAt, createdKeys })
      return
    }

    if (method === 'POST' && p === '/task-pack/breakdown-sync/demo-seed') {
      const body = (req.body ?? {}) as { folderKey?: string; issueKey?: string; rawText?: string }
      const folderKey = (body.folderKey || 'ACME-1042').toUpperCase()
      const issueKey = (body.issueKey || folderKey).toUpperCase()
      const rawText = (body.rawText || '').trim()
      if (!rawText) {
        res.status(400).json({ error: 'Thiếu nội dung JSON mô phỏng', detail: null, status: 400 })
        return
      }
      const syncKey = `${folderKey}:${issueKey}`
      const contentHash = crypto.createHash('sha256').update(rawText, 'utf8').digest('hex')
      const updatedAt = new Date().toISOString()
      demoBreakdownResults.set(syncKey, { rawText, updatedAt, contentHash })
      res.json({ ok: true, folderKey, issueKey, contentHash, updatedAt })
      return
    }

    const gitCommitsMatch = p.match(/^\/git\/tasks\/([^/]+)\/commits$/)
    if (method === 'GET' && gitCommitsMatch) {
      const decoded = safeDecode(gitCommitsMatch[1]!)
      if (!decoded) {
        res.status(400).json({ error: 'Mã task không hợp lệ', detail: null, status: 400 })
        return
      }
      const taskKey = decoded.toUpperCase()
      res.json({
        taskKey,
        repos: [
          {
            repoId: 'be',
            repoName: 'acme-core-api',
            branch: `feature/${taskKey}-batch-receipt`,
            via: 'branch',
            commits: [
              { hash: 'a1b2c3d', date: fx.today, subject: `[${taskKey}] - Add batch receipt endpoint & idempotency guard` },
              { hash: 'd4e5f6a', date: fx.today, subject: `[${taskKey}] - Add DTO validation and unit tests` },
            ],
            error: null,
          },
        ],
        suggestedComment: '- Add batch receipt endpoint & idempotency guard\n- Add DTO validation and unit tests',
      })
      return
    }

    const gitQaMatch = p.match(/^\/git\/tasks\/([^/]+)\/qa-handoff$/)
    if (method === 'GET' && gitQaMatch) {
      const decoded = safeDecode(gitQaMatch[1]!)
      if (!decoded) {
        res.status(400).json({ error: 'Mã task không hợp lệ', detail: null, status: 400 })
        return
      }
      const taskKey = decoded.toUpperCase()
      const summary = typeof req.query.summary === 'string' && req.query.summary.trim()
        ? req.query.summary.trim()
        : 'Batch Receipt API & Idempotency Guard'
      res.json({
        taskKey,
        summary,
        scopes: ['BE'],
        totalFiles: 4,
        totalAdded: 186,
        totalDeleted: 24,
        flags: {
          hasMigrations: false,
          hasConfigOrEnv: false,
          hasPermissionsOrAuth: false,
          hasUncommittedChanges: false,
        },
        impactedAreas: ['BatchReceiptController', 'BatchReceiptService'],
        commitBullets: [
          'Add batch receipt endpoint & idempotency guard',
          'Add DTO validation and unit tests',
        ],
        suggestedChecklist: [
          'Kiểm tra replay idempotency key không tạo trùng bản ghi',
          'Kiểm tra validate số lượng âm / trống',
        ],
        repos: [
          {
            repoId: 'be',
            repoName: 'acme-core-api',
            scope: 'BE',
            branch: `feature/${taskKey}-batch-receipt`,
            via: 'branch',
            fileCount: 4,
            added: 186,
            deleted: 24,
            commitCount: 2,
            dirtyCount: 0,
            error: null,
          },
        ],
        apiEvidence: null,
        renderedComment: `[QA Handoff] ${taskKey} - ${summary}\n\n1. Phạm vi thay đổi: BE (4 files, +186/-24)\n2. Nội dung triển khai:\n- Add batch receipt endpoint & idempotency guard\n- Add DTO validation and unit tests`,
      })
      return
    }

    if (method === 'GET' && p === '/timers') {
      res.json({ timers: fx.timers })
      return
    }
    if (method === 'GET' && p === '/wip-snapshots') {
      res.json({
        snapshots: demoWipSnapshots,
        liveRepos: fx.health.repos,
        runningTaskTimer: demoTimersStopped ? null : (fx.timers[0] ?? null),
        runningNoteTimer: demoTimersStopped ? null : (demoNotes.find((n) => n.running) ?? null),
      })
      return
    }
    if (method === 'POST' && p === '/wip-snapshots') {
      const body = (req.body ?? {}) as { taskKey?: string | null; checkpoint?: string; repoIds?: string[] }
      const nowIso = new Date().toISOString()
      const taskKey = body.taskKey ? body.taskKey.trim().toUpperCase() : 'ACME-1042'
      const checkpoint = (body.checkpoint ?? '').trim() || 'Tạm cất cuối ngày trước khi đóng máy'
      const targetRepoIds = Array.isArray(body.repoIds) && body.repoIds.length > 0 ? new Set(body.repoIds) : null
      const reposForSnap = fx.health.repos
        .filter((r) => !targetRepoIds || targetRepoIds.has(r.id))
        .map((r) => ({
          repoId: r.id,
          repoName: r.name,
          path: r.path,
          branch: r.branch || 'feat/ACME-1042-inventory-receipt',
          hadDirtyChanges: demoDirtyRepoIds.has(r.id),
          stashRef: demoDirtyRepoIds.has(r.id) ? 'demo-stash-1' : null,
          stashMessage: demoDirtyRepoIds.has(r.id) ? `dev-orchestrator-wip:demo - ${checkpoint}` : null,
          dirtyFilesCount: demoDirtyRepoIds.has(r.id) ? 2 : 0,
          dirtyFiles: demoDirtyRepoIds.has(r.id) ? [' M src/services/receipt.service.ts', '?? tmp.spec.ts'] : [],
          includedUntracked: true,
        }))
      for (const r of reposForSnap) {
        demoDirtyRepoIds.delete(r.repoId)
      }
      const breadcrumbId = `note-demo-bc-${Date.now().toString(36)}`
      demoNotes = [
        {
          id: breadcrumbId,
          title: checkpoint,
          body: `**Tạm cất WIP (Demo)**\n- **${reposForSnap[0]?.repoName ?? 'acme-core-api'}**: \`${reposForSnap[0]?.branch ?? 'feat/ACME-1042'}\``,
          category: 'todo',
          status: 'todo',
          scope: taskKey ? 'task' : 'daybook',
          kind: 'breadcrumb',
          pinned: true,
          linkedIssueKey: taskKey,
          targetMemberUsername: null,
          tags: ['wip', 'checkpoint'],
          checklist: [],
          trackedSeconds: 0,
          runningSince: null,
          remindAt: null,
          reminderFired: false,
          targetDate: fx.today,
          createdAt: nowIso,
          updatedAt: nowIso,
          completedAt: null,
          loggedToWorklog: false,
          queuedForWorklog: false,
          sortOrder: -demoNotes.length - 1,
          archived: false,
          gitContext: {
            branch: reposForSnap[0]?.branch ?? 'feat/ACME-1042-inventory-receipt',
            repoName: reposForSnap[0]?.repoName ?? 'acme-core-api',
            dirtyFiles: reposForSnap[0]?.dirtyFiles ?? [],
          },
          debugRecipe: null,
          secretWarnings: [],
          sensitiveRedacted: false,
          mdRelativePath: null,
          overdueDays: 0,
          displaySeconds: 0,
          running: false,
        },
        ...demoNotes,
      ]
      const snap = {
        id: `wip-demo-${Date.now().toString(36)}`,
        taskKey,
        label: `${taskKey} · ${checkpoint.slice(0, 60)}`,
        checkpoint,
        createdAt: nowIso,
        status: 'saved' as const,
        restoredAt: null,
        pausedTaskTimerKey: null,
        pausedNoteTimerId: null,
        breadcrumbNoteId: breadcrumbId,
        repos: reposForSnap,
      }
      demoWipSnapshots = [snap, ...demoWipSnapshots]
      res.json(snap)
      return
    }
    if (method === 'GET' && p === '/git/conflicts/last') {
      res.json(fx.conflicts)
      return
    }
    if (method === 'POST' && p === '/git/check-conflicts') {
      res.json(fx.conflicts)
      return
    }
    if (method === 'GET' && p === '/shutdown/status') {
      const nextWorkDay = nextWorkDayIso(fx.today, [1, 2, 3, 4, 5], [])
      const demoRepos = fx.health.repos.map((r) => {
        const isDirty = demoDirtyRepoIds.has(r.id)
        return {
          ...r,
          dirty: isDirty,
          dirtyFiles: isDirty ? [' M src/services/receipt.service.ts', ' M src/dto/receipt.dto.ts'] : [],
          lastConflict: null,
        }
      })
      const dirtyRepoCount = demoRepos.filter((r) => r.dirty).length
      const runningTimers = demoTimersStopped
        ? []
        : [{ kind: 'note' as const, id: demoNotes[0]?.id ?? 'note-demo-1', label: demoNotes[0]?.title ?? 'Debug Batch Receipt' }]
      const realPendingReminders = demoNotes
        .filter((n) => isNoteReminderPendingToday(n, fx.today))
        .map((n) => ({
          id: n.id,
          title: n.title,
          remindAt: n.remindAt ?? '',
          linkedIssueKey: n.linkedIssueKey,
        }))
      const pendingReminders =
        demoRemindersDeferred
          ? realPendingReminders
          : realPendingReminders.length > 0
            ? realPendingReminders
            : [
                {
                  id: 'note-demo-rem-1',
                  title: 'Nhắc review PR idempotency guard với QA',
                  remindAt: `${fx.today}T16:30:00.000+0700`,
                  linkedIssueKey: 'ACME-1042',
                },
              ]
      res.json({
        date: fx.today,
        nextWorkDay,
        allClear: false,
        repos: demoRepos,
        dirtyRepoCount,
        unpushedRepoCount: 2,
        logwork: {
          ok: true,
          loggedSeconds: 27000,
          targetSeconds: 32400,
          missingSeconds: 5400,
          complete: false,
          error: null,
        },
        runningTimers,
        pendingReminders,
        existingCheckpoint: null,
      })
      return
    }
    if (method === 'POST' && p === '/shutdown/stop-timers') {
      const stoppedCount = demoTimersStopped ? 0 : 1
      demoTimersStopped = true
      demoNotes = demoNotes.map((n) => (n.running ? { ...n, running: false, runningSince: null } : n))
      res.json({
        ok: true,
        stoppedCount,
        stoppedTimers: stoppedCount > 0 ? [{ kind: 'note', id: demoNotes[0]?.id ?? 'note-demo-1', label: demoNotes[0]?.title ?? 'Demo Timer' }] : [],
      })
      return
    }
    if (method === 'POST' && p === '/shutdown/defer-reminders') {
      const nextWorkDay = nextWorkDayIso(fx.today, [1, 2, 3, 4, 5], [])
      const [y, m, d] = nextWorkDay.split('-').map(Number)
      const nextRemindAt = formatJiraDcTimestamp(new Date(y!, (m ?? 1) - 1, d ?? 1, 9, 0, 0, 0))
      const noteIds: string[] = []
      demoNotes = demoNotes.map((n) => {
        if (isNoteReminderPendingToday(n, fx.today)) {
          noteIds.push(n.id)
          return {
            ...n,
            remindAt: nextRemindAt,
            reminderFired: false,
            targetDate: n.targetDate <= fx.today ? nextWorkDay : n.targetDate,
            updatedAt: new Date().toISOString(),
          }
        }
        return n
      })
      const deferredCount = demoRemindersDeferred ? noteIds.length : Math.max(noteIds.length, 1)
      demoRemindersDeferred = true
      res.json({
        ok: true,
        deferredCount,
        nextWorkDay,
        nextRemindAt,
        noteIds,
      })
      return
    }
    if (method === 'POST' && p === '/shutdown/complete') {
      const nextWorkDay = nextWorkDayIso(fx.today, [1, 2, 3, 4, 5], [])
      const stoppedCount = demoTimersStopped ? 0 : 1
      demoTimersStopped = true
      res.json({
        ok: true,
        date: fx.today,
        nextWorkDay,
        stoppedCount,
        checkpointNote: null,
      })
      return
    }

    if (method === 'GET' && p === '/leader/config') {
      res.json({ config: fx.leader.config, resolvedProjectKey: fx.leader.config.projectKey })
      return
    }
    if (method === 'PUT' && p === '/leader/config') {
      const patch = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {}
      const nextConfig = { ...fx.leader.config, ...patch }
      const rawMode: string = typeof nextConfig.mode === 'string' ? nextConfig.mode : fx.leader.config.mode
      const nextMode = rawMode === 'off' ? 'off' : rawMode === 'on' ? 'on' : 'auto'
      res.json({
        config: nextConfig,
        capabilities: {
          ...fx.leader.capabilities,
          mode: nextMode,
          effectiveEnabled: nextMode === 'off' ? false : true,
        },
      })
      return
    }
    if (method === 'GET' && p === '/leader/capabilities') {
      res.json(fx.leader.capabilities)
      return
    }
    if (method === 'GET' && p === '/leader/board') {
      const rawFilter = typeof req.query.filter === 'string' ? req.query.filter.trim().toLowerCase() : 'all'
      const filter: LeaderBoardFilter =
        rawFilter === 'action' || rawFilter === 'stale' || rawFilter === 'overdue' ? rawFilter : 'all'
      const full = fx.leader.board
      res.json({
        ...full,
        activeFilter: filter,
        tasks: applyLeaderBoardFilter(full.tasks, filter),
        handedOffToQaIssues: applyLeaderBoardFilter(full.handedOffToQaIssues, filter),
        members:
          filter === 'all'
            ? full.members
            : full.members.map((m) => ({ ...m, tasks: applyLeaderBoardFilter(m.tasks, filter) })),
      })
      return
    }
    if (method === 'GET' && p === '/leader/logwork-compliance') {
      const from = typeof req.query.from === 'string' ? req.query.from : undefined
      const to = typeof req.query.to === 'string' ? req.query.to : undefined
      res.json(fx.leader.getLogworkCompliance(from, to))
      return
    }
    if (method === 'GET' && p === '/leader/standup-digest') {
      const date = typeof req.query.date === 'string' ? req.query.date : undefined
      const rawMode = typeof req.query.mode === 'string' ? req.query.mode.trim().toLowerCase() : 'standup'
      const mode = rawMode === 'eod' ? 'eod' : 'standup'
      res.json(fx.leader.getStandupDigest(date, mode))
      return
    }
    if (method === 'GET' && p === '/workflow/policy') {
      res.json({ policy: demoWorkflowPolicy })
      return
    }
    if (method === 'PUT' && p === '/workflow/policy') {
      try {
        demoWorkflowPolicy = {
          ...validateWorkflowPolicy(req.body ?? {}, demoWorkflowPolicy),
          updatedAt: new Date().toISOString(),
        }
        res.json({ ok: true, policy: demoWorkflowPolicy })
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Workflow Policy không hợp lệ',
          detail: null,
          status: 400,
        })
      }
      return
    }
    if (method === 'POST' && p === '/workflow/policy/reset') {
      demoWorkflowPolicy = {
        ...createDefaultWorkflowPolicy(),
        updatedAt: new Date().toISOString(),
      }
      res.json({ ok: true, policy: demoWorkflowPolicy })
      return
    }
    const wfStateMatch = p.match(/^\/workflow\/task-state\/([^/]+)$/)
    if (method === 'GET' && wfStateMatch) {
      const key = (safeDecode(wfStateMatch[1]!) ?? '').trim().toUpperCase()
      if (!/^[A-Z][A-Z0-9]+-\d+$/.test(key)) {
        res.status(400).json({ error: 'issueKey không hợp lệ', detail: null, status: 400 })
        return
      }
      const repoIdsRaw = typeof req.query.repoIds === 'string' ? req.query.repoIds : ''
      const repoIds = repoIdsRaw.split(',').map((s) => s.trim()).filter(Boolean)
      const state = buildDemoWorkflowState(fx, key, {
        folderKey: typeof req.query.folderKey === 'string' ? req.query.folderKey : key,
        summary: typeof req.query.summary === 'string' ? req.query.summary : undefined,
        issueType: typeof req.query.issueType === 'string' ? req.query.issueType : undefined,
        repoIds,
      })
      res.json(state)
      return
    }
    if (method === 'GET' && p === '/workflow/manifests') {
      const manifests = Array.from(demoManifests.values())
      res.json({ manifests, count: manifests.length })
      return
    }
    const wfApproveMatch = p.match(/^\/workflow\/manifest\/([^/]+)\/approve$/)
    if (method === 'POST' && wfApproveMatch) {
      const key = (safeDecode(wfApproveMatch[1]!) ?? '').trim().toUpperCase()
      if (!/^[A-Z][A-Z0-9]+-\d+$/.test(key)) {
        res.status(400).json({ error: 'issueKey không hợp lệ', detail: null, status: 400 })
        return
      }
      const body = (req.body ?? {}) as Record<string, unknown>
      const baseState = buildDemoWorkflowState(fx, key)
      const baseManifest = baseState.manifest!
      const nextMigration = {
        ...baseManifest.migration,
        ...(typeof body.migration === 'object' && body.migration ? (body.migration as Partial<ReleaseManifestRecord['migration']>) : {}),
      }
      const nextRollbackPlan =
        typeof body.rollbackPlan === 'string' ? body.rollbackPlan.trim() : baseManifest.rollbackPlan
      if (
        demoWorkflowPolicy.approvals.requireRollbackForMigration &&
        nextMigration.hasMigration &&
        !nextRollbackPlan &&
        !nextMigration.rollbackSteps.trim()
      ) {
        res.status(400).json({
          error: 'Policy yêu cầu nhập Rollback Plan hoặc bước Rollback DB khi task có Migration trước khi xác nhận.',
          detail: null,
          status: 400,
        })
        return
      }
      const nowIso = new Date().toISOString()
      const approved: ReleaseManifestRecord = {
        ...baseManifest,
        folderKey: (typeof body.folderKey === 'string' ? body.folderKey.trim() : baseManifest.folderKey).toUpperCase(),
        checklist: {
          ...baseManifest.checklist,
          ...(typeof body.checklist === 'object' && body.checklist ? (body.checklist as Partial<ReleaseManifestRecord['checklist']>) : {}),
        },
        dependencyOrder: Array.isArray(body.dependencyOrder)
          ? body.dependencyOrder.map((x) => String(x))
          : baseManifest.dependencyOrder,
        migration: nextMigration,
        configChange: {
          ...baseManifest.configChange,
          ...(typeof body.configChange === 'object' && body.configChange
            ? (body.configChange as Partial<ReleaseManifestRecord['configChange']>)
            : {}),
        },
        releaseNotesInternal:
          typeof body.releaseNotesInternal === 'string' ? body.releaseNotesInternal : baseManifest.releaseNotesInternal,
        releaseNotesUser:
          typeof body.releaseNotesUser === 'string' ? body.releaseNotesUser : baseManifest.releaseNotesUser,
        rollbackPlan: nextRollbackPlan,
        approvedByUser: true,
        approvedAt: nowIso,
        updatedAt: nowIso,
        exportedPath: `.ai/tasks/${key}/deployment-manifest.json`,
      }
      demoManifests.set(key, approved)
      res.json({ ok: true, manifest: approved, state: buildDemoWorkflowState(fx, key) })
      return
    }
    if (method === 'POST' && p === '/workflow/actions/preview') {
      const body = (req.body ?? {}) as Record<string, unknown>
      const issueKey = typeof body.issueKey === 'string' ? body.issueKey.trim() : ''
      if (!issueKey) {
        res.status(400).json({ error: 'Thiếu issueKey', detail: null, status: 400 })
        return
      }
      const rawKind = typeof body.actionKind === 'string' ? body.actionKind.trim() : ''
      const actionKind = (
        rawKind === 'start_task' ||
        rawKind === 'complete_subtask' ||
        rawKind === 'complete_subtask_and_handoff_us' ||
        rawKind === 'handoff_qc' ||
        rawKind === 'create_dev_mr' ||
        rawKind === 'create_stg_mr' ||
        rawKind === 'promote_staging'
          ? rawKind
          : undefined
      ) as WorkflowExecutionActionKind | undefined
      void buildActionDryRunPreview(
        {
          issueKey,
          actionKind,
          repoId: typeof body.repoId === 'string' ? body.repoId : undefined,
          sourceBranch: typeof body.sourceBranch === 'string' ? body.sourceBranch : undefined,
          targetBranch: typeof body.targetBranch === 'string' ? body.targetBranch : undefined,
          folderKey: typeof body.folderKey === 'string' ? body.folderKey : undefined,
          mrUrls: Array.isArray(body.mrUrls) ? body.mrUrls.map((u) => String(u)) : undefined,
          impactedModulesNote: typeof body.impactedModulesNote === 'string' ? body.impactedModulesNote : undefined,
          summaryPoints: Array.isArray(body.summaryPoints) ? body.summaryPoints.map((s) => String(s)) : undefined,
        },
        createDemoActionsDeps(fx),
      )
        .then((preview) => res.json(preview))
        .catch((err) => {
          const status = err instanceof ApiError ? err.status : 400
          res.status(status).json({ error: err instanceof Error ? err.message : 'Preview lỗi', detail: null, status })
        })
      return
    }
    if (method === 'POST' && p === '/workflow/actions/start-task') {
      const body = (req.body ?? {}) as Record<string, unknown>
      const issueKey = typeof body.issueKey === 'string' ? body.issueKey.trim() : ''
      if (!issueKey) {
        res.status(400).json({ error: 'Thiếu issueKey', detail: null, status: 400 })
        return
      }
      void startWorkflowTask(
        {
          issueKey,
          createBranches: body.createBranches === true,
          repoIds: Array.isArray(body.repoIds) ? body.repoIds.map((r) => String(r)) : undefined,
          isHotfix: typeof body.isHotfix === 'boolean' ? body.isHotfix : undefined,
        },
        createDemoActionsDeps(fx),
      )
        .then((result) => res.json(result))
        .catch((err) => {
          const status = err instanceof ApiError ? err.status : 400
          res.status(status).json({ error: err instanceof Error ? err.message : 'Start task lỗi', detail: null, status })
        })
      return
    }
    if (method === 'POST' && p === '/workflow/actions/complete-subtask') {
      const body = (req.body ?? {}) as Record<string, unknown>
      const issueKey = typeof body.issueKey === 'string' ? body.issueKey.trim() : ''
      if (!issueKey) {
        res.status(400).json({ error: 'Thiếu issueKey', detail: null, status: 400 })
        return
      }
      const simulatePartial = body.simulatePartialFailure === true || body.reviewerUsername === 'qa.partial.fail'
      void completeSubtaskAction(
        {
          issueKey,
          folderKey: typeof body.folderKey === 'string' ? body.folderKey : undefined,
          alsoHandoffParentStory: body.alsoHandoffParentStory === true,
          commentOverride: typeof body.commentOverride === 'string' ? body.commentOverride : undefined,
          reviewerUsername: typeof body.reviewerUsername === 'string' ? body.reviewerUsername : undefined,
          overrideSubtaskGate: body.overrideSubtaskGate === true,
          overrideVerification: body.overrideVerification === true,
          overrideReason: typeof body.overrideReason === 'string' ? body.overrideReason : undefined,
          skipStepIds: Array.isArray(body.skipStepIds) ? body.skipStepIds.map((x) => String(x)) : undefined,
        },
        createDemoActionsDeps(fx, { simulatePartialFailure: simulatePartial }),
      )
        .then((result) => res.json(result))
        .catch((err) => {
          const status = err instanceof ApiError ? err.status : 400
          res.status(status).json({ error: err instanceof Error ? err.message : 'Complete sub-task lỗi', detail: null, status })
        })
      return
    }
    if (method === 'POST' && p === '/workflow/actions/handoff-qc') {
      const body = (req.body ?? {}) as Record<string, unknown>
      const issueKey = typeof body.issueKey === 'string' ? body.issueKey.trim() : ''
      if (!issueKey) {
        res.status(400).json({ error: 'Thiếu issueKey', detail: null, status: 400 })
        return
      }
      const simulatePartial = body.simulatePartialFailure === true || body.reviewerUsername === 'qa.partial.fail'
      void handoffStoryToQcAction(
        {
          issueKey,
          folderKey: typeof body.folderKey === 'string' ? body.folderKey : undefined,
          commentOverride: typeof body.commentOverride === 'string' ? body.commentOverride : undefined,
          reviewerUsername: typeof body.reviewerUsername === 'string' ? body.reviewerUsername : undefined,
          overrideSubtaskGate: body.overrideSubtaskGate === true,
          overrideVerification: body.overrideVerification === true,
          overrideReason: typeof body.overrideReason === 'string' ? body.overrideReason : undefined,
          skipStepIds: Array.isArray(body.skipStepIds) ? body.skipStepIds.map((x) => String(x)) : undefined,
        },
        createDemoActionsDeps(fx, { simulatePartialFailure: simulatePartial }),
      )
        .then((result) => res.json(result))
        .catch((err) => {
          const status = err instanceof ApiError ? err.status : 400
          res.status(status).json({ error: err instanceof Error ? err.message : 'Handoff QC lỗi', detail: null, status })
        })
      return
    }
    if (method === 'POST' && p === '/workflow/actions/promote-staging') {
      const body = (req.body ?? {}) as Record<string, unknown>
      const issueKey = typeof body.issueKey === 'string' ? body.issueKey.trim() : ''
      const tagName = (typeof body.tagName === 'string' ? body.tagName : typeof body.qcTag === 'string' ? body.qcTag : '').trim()
      if (!issueKey || !tagName) {
        res.status(400).json({ error: 'Thiếu issueKey hoặc tagName', detail: null, status: 400 })
        return
      }
      const simulatePartial = body.simulatePartialFailure === true
      void promoteToStagingAction(
        {
          issueKey,
          tagName,
          repoIds: Array.isArray(body.repoIds) ? body.repoIds.map((x) => String(x)) : undefined,
          mrUrls: Array.isArray(body.mrUrls) ? body.mrUrls.map((x) => String(x)) : undefined,
          notes: typeof body.notes === 'string' ? body.notes : undefined,
          commentOverride: typeof body.commentOverride === 'string' ? body.commentOverride : undefined,
          folderKey: typeof body.folderKey === 'string' ? body.folderKey : undefined,
          skipStepIds: Array.isArray(body.skipStepIds) ? body.skipStepIds.map((x) => String(x)) : undefined,
        },
        createDemoActionsDeps(fx, { simulatePartialFailure: simulatePartial }),
      )
        .then((result) => res.json(result))
        .catch((err) => {
          const status = err instanceof ApiError ? err.status : 400
          res.status(status).json({ error: err instanceof Error ? err.message : 'Promote Staging lỗi', detail: null, status })
        })
      return
    }
    if (method === 'GET' && p === '/release/readiness') {
      const baseHandler = buildDemoReleaseIo(fx)
      const selectedRaw = typeof req.query.issueKeys === 'string' ? req.query.issueKeys : ''
      const selectedIssueKeys = selectedRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      void getReleaseReadiness(
        {
          projectKey: typeof req.query.projectKey === 'string' ? req.query.projectKey : undefined,
          selectedIssueKeys: selectedIssueKeys.length > 0 ? selectedIssueKeys : undefined,
          refresh: req.query.refresh === '1' || req.query.refresh === 'true',
        },
        baseHandler,
      )
        .then((result) => res.json(result))
        .catch((err) => {
          const status = err instanceof ApiError ? err.status : 400
          res.status(status).json({ error: err instanceof Error ? err.message : 'Release readiness lỗi', detail: null, status })
        })
      return
    }
    const releasePatchMatch = p.match(/^\/release\/manifest\/([^/]+)$/)
    if (method === 'PATCH' && releasePatchMatch) {
      const rawKey = (safeDecode(releasePatchMatch[1]!) ?? '').trim().toUpperCase()
      if (!/^[A-Z][A-Z0-9]+-\d+$/.test(rawKey)) {
        res.status(400).json({ error: 'issueKey không hợp lệ', detail: null, status: 400 })
        return
      }
      const patch = (req.body ?? {}) as ReleaseManifestProdPatch
      const existing = demoManifests.get(rawKey)
      if (!existing) {
        res.status(404).json({ error: `Không tìm thấy Manifest Demo cho ${rawKey}`, detail: null, status: 404 })
        return
      }
      const cleanStr = (v: string | null | undefined, includeEmailsAndPaths = true) =>
        v ? redactText(v, { runtimeSecrets: [], includeEmailsAndPaths }).trim() : ''
      const nextServices = [...(existing.services ?? [])]
      if (patch.servicePatch?.serviceName?.trim()) {
        const sp = patch.servicePatch
        const idx = nextServices.findIndex(
          (s) =>
            (s.repoName ?? '').toLowerCase() === sp.serviceName.trim().toLowerCase() ||
            s.repoId.toLowerCase() === sp.serviceName.trim().toLowerCase(),
        )
        const cur = idx >= 0 ? nextServices[idx]! : { repoId: sp.repoId || sp.serviceName.trim(), repoName: sp.serviceName.trim() }
        const patchedSvc = {
          ...cur,
          ...(sp.deployOrder !== undefined
            ? { deployOrder: sp.deployOrder === null ? undefined : Math.max(1, Math.trunc(sp.deployOrder)) }
            : {}),
          ...(sp.buildProfile !== undefined ? { buildProfile: cleanStr(sp.buildProfile, false) } : {}),
          ...(sp.deployTarget !== undefined ? { deployTarget: cleanStr(sp.deployTarget, false) } : {}),
          ...(sp.dependsOn !== undefined ? { dependsOn: sp.dependsOn.map((d) => cleanStr(d, false)).filter(Boolean) } : {}),
          ...(sp.previousProdTag !== undefined ? { previousProdTag: sp.previousProdTag ? cleanStr(sp.previousProdTag, false) : null } : {}),
          ...(sp.qcTag !== undefined ? { qcTag: sp.qcTag ? cleanStr(sp.qcTag, false) : null } : {}),
          ...(sp.headCommitSha !== undefined ? { headCommitSha: cleanStr(sp.headCommitSha, false) } : {}),
        }
        if (idx >= 0) nextServices[idx] = patchedSvc
        else nextServices.push(patchedSvc)
      }
      const updatedManifest: ReleaseManifestRecord = {
        ...existing,
        services: nextServices,
        rollbackTag:
          patch.previousProdTag !== undefined
            ? patch.previousProdTag
              ? cleanStr(patch.previousProdTag, false)
              : null
            : patch.servicePatch?.previousProdTag !== undefined
              ? patch.servicePatch.previousProdTag
                ? cleanStr(patch.servicePatch.previousProdTag, false)
                : null
              : existing.rollbackTag,
        qcTag:
          patch.qcTag !== undefined
            ? patch.qcTag
              ? cleanStr(patch.qcTag, false)
              : null
            : patch.servicePatch?.qcTag !== undefined
              ? patch.servicePatch.qcTag
                ? cleanStr(patch.servicePatch.qcTag, false)
                : null
              : existing.qcTag,
        migration: patch.migration
          ? {
              hasMigration: patch.migration.hasMigration ?? existing.migration.hasMigration,
              scripts:
                patch.migration.scripts !== undefined
                  ? patch.migration.scripts.map((s) => cleanStr(s, false)).filter(Boolean)
                  : existing.migration.scripts,
              rollbackSteps:
                patch.migration.rollbackSteps !== undefined
                  ? cleanStr(patch.migration.rollbackSteps)
                  : existing.migration.rollbackSteps,
            }
          : existing.migration,
        configChange: patch.configChange
          ? {
              hasConfigChange: patch.configChange.hasConfigChange ?? existing.configChange.hasConfigChange,
              keys:
                patch.configChange.keys !== undefined
                  ? patch.configChange.keys.map((s) => cleanStr(s, false)).filter(Boolean)
                  : existing.configChange.keys,
              note: patch.configChange.note !== undefined ? cleanStr(patch.configChange.note) : existing.configChange.note,
            }
          : existing.configChange,
        releaseNotesInternal:
          patch.releaseNotesInternal !== undefined ? cleanStr(patch.releaseNotesInternal) : existing.releaseNotesInternal,
        releaseNotesUser:
          patch.releaseNotesUser !== undefined ? cleanStr(patch.releaseNotesUser) : existing.releaseNotesUser,
        rollbackPlan: patch.rollbackPlan !== undefined ? cleanStr(patch.rollbackPlan) : existing.rollbackPlan,
        riskLevel: patch.riskLevel ?? existing.riskLevel,
        hasDowntime: patch.hasDowntime ?? existing.hasDowntime,
        approvedByUser: patch.approvedByUser ?? existing.approvedByUser,
        updatedAt: new Date().toISOString(),
      }
      demoManifests.set(rawKey, updatedManifest)
      void getReleaseReadiness({ refresh: true }, buildDemoReleaseIo(fx))
        .then((readiness) => res.json({ ok: true, manifest: updatedManifest, readiness }))
        .catch((err) => {
          res.status(400).json({ error: err instanceof Error ? err.message : 'Cập nhật Release Manifest lỗi', detail: null, status: 400 })
        })
      return
    }
    if (method === 'POST' && p === '/release/build-subtasks/preview') {
      const baseHandler = buildDemoReleaseIo(fx)
      const body = (req.body ?? {}) as Record<string, unknown>
      const parentIssueKey = typeof body.parentIssueKey === 'string' ? body.parentIssueKey.trim() : ''
      if (!parentIssueKey) {
        res.status(400).json({ error: 'Thiếu parentIssueKey', detail: null, status: 400 })
        return
      }
      void previewBuildSubtasks(
        {
          parentIssueKey,
          issueKeys: Array.isArray(body.issueKeys) ? body.issueKeys.map((x) => String(x)) : undefined,
          serviceNames: Array.isArray(body.serviceNames) ? body.serviceNames.map((x) => String(x)) : undefined,
          projectKey: typeof body.projectKey === 'string' ? body.projectKey : undefined,
          releaseTitle: typeof body.releaseTitle === 'string' ? body.releaseTitle : undefined,
        },
        baseHandler,
      )
        .then((result) => res.json(result))
        .catch((err) => {
          const status = err instanceof ApiError ? err.status : 400
          res.status(status).json({ error: err instanceof Error ? err.message : 'Preview Subtask [Build] lỗi', detail: null, status })
        })
      return
    }
    if (method === 'POST' && p === '/release/build-subtasks') {
      const baseHandler = buildDemoReleaseIo(fx)
      const body = (req.body ?? {}) as Record<string, unknown>
      const parentIssueKey = typeof body.parentIssueKey === 'string' ? body.parentIssueKey.trim() : ''
      if (!parentIssueKey) {
        res.status(400).json({ error: 'Thiếu parentIssueKey', detail: null, status: 400 })
        return
      }
      const simulatePartial = body.simulatePartialFailure === true || parentIssueKey.toUpperCase() === 'ACME-1199'
      const execIo: ReleasePackIo = {
        ...baseHandler,
        createBulkSubtasksFn: async (parentKey, payload) => {
          const upperParent = parentKey.toUpperCase()
          const existing = demoBuildSubtasksByParent.get(upperParent) ?? []
          const results = payload.items.map((item, idx) => {
            if (simulatePartial && idx === payload.items.length - 1 && payload.items.length > 1) {
              return {
                index: idx,
                ok: false,
                summary: item.summary,
                error: '[Demo Partial Simulation] Trường custom field bắt buộc bị thiếu ở dòng cuối.',
              }
            }
            const createdKey = `ACME-${demoNextBuildSubKeyNum++}`
            const url = `https://jira.example.com/browse/${createdKey}`
            existing.push({
              key: createdKey,
              summary: item.summary,
              status: 'To Do',
              statusCategory: 'new',
              issueType: 'Sub-task',
              url,
            })
            return {
              index: idx,
              ok: true,
              key: createdKey,
              url,
              summary: item.summary,
              estimateApplied: null,
              estimateWarning: null,
              error: null,
            }
          })
          demoBuildSubtasksByParent.set(upperParent, existing)
          return {
            parentKey: upperParent,
            projectKey: 'ACME',
            issueTypeId: payload.issueTypeId || '10003',
            total: payload.items.length,
            createdCount: results.filter((r) => r.ok).length,
            failedCount: results.filter((r) => !r.ok).length,
            results,
          }
        },
      }
      void createBuildSubtasks(
        {
          parentIssueKey,
          issueKeys: Array.isArray(body.issueKeys) ? body.issueKeys.map((x) => String(x)) : undefined,
          serviceNames: Array.isArray(body.serviceNames) ? body.serviceNames.map((x) => String(x)) : undefined,
          issueTypeId: typeof body.issueTypeId === 'string' ? body.issueTypeId : undefined,
          assigneeUsername: typeof body.assigneeUsername === 'string' ? body.assigneeUsername : undefined,
          inheritComponents: typeof body.inheritComponents === 'boolean' ? body.inheritComponents : true,
          inheritPriority: typeof body.inheritPriority === 'boolean' ? body.inheritPriority : true,
          releaseTitle: typeof body.releaseTitle === 'string' ? body.releaseTitle : undefined,
        },
        execIo,
      )
        .then((result) => res.json(result))
        .catch((err) => {
          const status = err instanceof ApiError ? err.status : 400
          res.status(status).json({ error: err instanceof Error ? err.message : 'Tạo Subtask [Build] lỗi', detail: null, status })
        })
      return
    }
    if (method === 'POST' && p === '/release/prod-deploy-pack') {
      const baseHandler = buildDemoReleaseIo(fx)
      const body = (req.body ?? {}) as Record<string, unknown>
      void generateProdDeployPack(
        {
          issueKeys: Array.isArray(body.issueKeys) ? body.issueKeys.map((x) => String(x)) : undefined,
          releaseTitle: typeof body.releaseTitle === 'string' ? body.releaseTitle : undefined,
          releaseWindowOverride:
            typeof body.releaseWindowOverride === 'string' ? body.releaseWindowOverride : undefined,
          publishToIssueKey: typeof body.publishToIssueKey === 'string' ? body.publishToIssueKey : undefined,
          projectKey: typeof body.projectKey === 'string' ? body.projectKey : undefined,
        },
        baseHandler,
      )
        .then((result) => res.json(result))
        .catch((err) => {
          const status = err instanceof ApiError ? err.status : 400
          res.status(status).json({ error: err instanceof Error ? err.message : 'Xuất gói PROD Deploy lỗi', detail: null, status })
        })
      return
    }

    if (method === 'GET' && p === '/hotfix/overview') {
      res.json(getHotfixOverview(buildDemoHotfixIo(fx)))
      return
    }
    if (method === 'GET' && p === '/hotfix/freeze-status') {
      res.json(resolveEffectiveStgFreeze(demoWorkflowPolicy, demoLiveHotfixes))
      return
    }
    if (method === 'PUT' && p === '/hotfix/freeze-override') {
      const body = (req.body ?? {}) as {
        manualOverride?: boolean
        manualUnfreezeOverride?: boolean
        autoSyncFromJiraHotfix?: boolean
        reason?: string
      }
      demoWorkflowPolicy = {
        ...validateWorkflowPolicy(
          {
            stgFreeze: {
              ...(body.manualOverride !== undefined ? { manualOverride: body.manualOverride } : {}),
              ...(body.manualUnfreezeOverride !== undefined ? { manualUnfreezeOverride: body.manualUnfreezeOverride } : {}),
              ...(body.autoSyncFromJiraHotfix !== undefined ? { autoSyncFromJiraHotfix: body.autoSyncFromJiraHotfix } : {}),
              ...(body.reason !== undefined ? { reason: body.reason.trim() } : {}),
            },
          },
          demoWorkflowPolicy,
        ),
        updatedAt: new Date().toISOString(),
      }
      res.json({
        ok: true,
        effectiveStgFreeze: resolveEffectiveStgFreeze(demoWorkflowPolicy, demoLiveHotfixes),
        policy: demoWorkflowPolicy,
      })
      return
    }
    if (method === 'POST' && p === '/hotfix/start') {
      const body = (req.body ?? {}) as Record<string, unknown>
      const issueKey = (typeof body.issueKey === 'string' ? body.issueKey : '').trim().toUpperCase()
      if (!/^[A-Z][A-Z0-9]+-\d+$/.test(issueKey)) {
        res.status(400).json({ error: 'Mã ticket Hotfix không hợp lệ', detail: null, status: 400 })
        return
      }
      const metaRaw = (body.hotfixMeta && typeof body.hotfixMeta === 'object' ? body.hotfixMeta : {}) as Partial<HotfixMandatoryMeta>
      const validation = validateHotfixMandatoryFields(metaRaw)
      if (!validation.valid) {
        res.status(400).json({
          error: `Thiếu trường Hotfix bắt buộc: ${validation.missingFields.join(', ')}`,
          detail: { missingFields: validation.missingFields },
          status: 400,
        })
        return
      }
      const severity: HotfixSeverity = body.severity === 'critical' ? 'critical' : 'high'
      const nowIso = new Date().toISOString()
      const existing = demoManifests.get(issueKey)
      const nextManifest: ReleaseManifestRecord = {
        ...(existing ?? {
          schemaVersion: 1 as const,
          issueKey,
          parentKey: null,
          folderKey: issueKey,
          workspaceRootHash: 'demo-workspace-hash',
          checklist: { localBuildPass: true, unitTestsPass: true, selfTestedAc: false },
          services: [
            {
              repoId: 'be',
              repoName: 'acme-core-api',
              branch: `hotfix/${issueKey}-emergency`,
              baseBranch: demoWorkflowPolicy.branches.production,
              headCommitSha: 'c0ffee123456',
              role: 'backend',
              buildProfile: 'production',
              deployTarget: 'prod/orders-api',
              deployOrder: 1,
              previousProdTag: 'v2026.12.10',
              qcTag: 'qc-v1.4.2',
            },
          ],
          dependencyOrder: ['be'],
          migration: { hasMigration: false, scripts: [], rollbackSteps: '' },
          configChange: { hasConfigChange: false, keys: [], note: '' },
          releaseNotesInternal: '',
          releaseNotesUser: '',
          rollbackPlan: 'Redeploy v2026.12.10',
          rollbackTag: 'v2026.12.10',
          qcTag: 'qc-v1.4.2',
          aiDraftUsed: false,
          aiDraftWarnings: [],
          approvedByUser: true,
          approvedAt: nowIso,
          updatedAt: nowIso,
          exportedPath: null,
        }),
        flowType: 'hotfix',
        hotfixSeverity: severity,
        hotfixStartedAt: existing?.hotfixStartedAt || nowIso,
        hotfixMeta: {
          reason: redactText(metaRaw.reason || '', { runtimeSecrets: [], includeEmailsAndPaths: false }).trim(),
          impact: redactText(metaRaw.impact || '', { runtimeSecrets: [], includeEmailsAndPaths: false }).trim(),
          linkedBug: redactText(metaRaw.linkedBug || '', { runtimeSecrets: [], includeEmailsAndPaths: false }).trim().toUpperCase(),
          expeditedReason: redactText(metaRaw.expeditedReason || '', { runtimeSecrets: [], includeEmailsAndPaths: false }).trim(),
          followupIssueKey: existing?.hotfixMeta?.followupIssueKey ?? null,
        },
        updatedAt: nowIso,
      }
      demoManifests.set(issueKey, nextManifest)
      if (!demoLiveHotfixes.some((h) => h.issueKey === issueKey)) {
        demoLiveHotfixes.unshift({
          issueKey,
          summary: typeof body.summary === 'string' && body.summary.trim() ? body.summary.trim() : nextManifest.hotfixMeta!.reason,
          status: 'In Progress',
          severity,
          createdAt: nextManifest.hotfixStartedAt || nowIso,
          url: `https://jira.example.com/browse/${issueKey}`,
        })
      }
      res.json({
        ok: true,
        issueKey,
        manifest: nextManifest,
        sla: computeHotfixSlaStatus({ severity, startedAt: nextManifest.hotfixStartedAt || nowIso, policy: demoWorkflowPolicy }),
        branchResult: body.createBranch
          ? {
              status: 'created',
              branchName: `hotfix/${issueKey}-emergency`,
              baseRef: 'v2026.12.10',
              headSha: 'c0ffee123456',
              dirtyFiles: [],
              contamination: null,
              tagScan: null,
              log: [`git checkout -b hotfix/${issueKey}-emergency v2026.12.10 (Demo)`],
              message: `Đã tạo nhánh hotfix/${issueKey}-emergency từ v2026.12.10 (Demo).`,
            }
          : null,
      })
      return
    }
    if (method === 'POST' && p === '/hotfix/backport/inspect') {
      const body = (req.body ?? {}) as { repoId?: string; issueKey?: string; commitHash?: string }
      const repoId = (body.repoId || 'be').trim()
      const issueKey = (body.issueKey || 'ACME-1099').trim().toUpperCase()
      const stgMr = demoBackportOpenMrs.get(`${issueKey}:staging`) ?? null
      const devMr = demoBackportOpenMrs.get(`${issueKey}:develop`) ?? null
      const branches: BackportBranchStatusItem[] = [
        {
          key: 'production',
          ref: `origin/${demoWorkflowPolicy.branches.production}`,
          merged: true,
          detectionMethod: 'ancestor',
          matchedCommitSha: body.commitHash?.trim() || 'c0ffee123456',
          openMr: null,
        },
        {
          key: 'staging',
          ref: `origin/${demoWorkflowPolicy.branches.staging}`,
          merged: false,
          detectionMethod: 'none',
          matchedCommitSha: null,
          openMr: stgMr,
        },
        {
          key: 'develop',
          ref: `origin/${demoWorkflowPolicy.branches.develop}`,
          merged: false,
          detectionMethod: 'none',
          matchedCommitSha: null,
          openMr: devMr,
        },
      ]
      res.json({
        repoId,
        repoPath: fx.health.repos.find((r) => r.id === repoId)?.path ?? fx.health.repos[0]!.path,
        issueKey,
        commitHash: body.commitHash?.trim() || 'c0ffee123456',
        complete3Way: false,
        branches,
        warnings: [],
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/check-dependency') {
      res.json({
        repoId: 'be',
        hasDivergence: false,
        stagingRef: `origin/${demoWorkflowPolicy.branches.staging}`,
        developRef: `origin/${demoWorkflowPolicy.branches.develop}`,
        changedFiles: [],
        developOnlyCommits: [],
        fileOwners: [],
        warnings: [],
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/sync-dev') {
      const body = (req.body ?? {}) as { sourceBranch?: string }
      const sourceBranch = (body.sourceBranch ?? 'feature/ACME-1042-inventory-receipt').trim()
      res.json({
        repoId: 'be',
        status: 'synced',
        sourceBranch,
        devBranch: `${sourceBranch}${demoWorkflowPolicy.branches.devBranchSuffix || '-dev'}`,
        developRef: `origin/${demoWorkflowPolicy.branches.develop}`,
        baseRef: `origin/${demoWorkflowPolicy.branches.staging}`,
        appliedCommits: ['a1b2c3d'],
        skippedCommits: [],
        conflictedFiles: [],
        headSha: 'a1b2c3d4e5f6',
        log: ['Cherry-picked a1b2c3d'],
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/staging-conflict-branch') {
      const body = (req.body ?? {}) as { sourceBranch?: string }
      const sourceBranch = (body.sourceBranch ?? 'feature/ACME-1042-inventory-receipt').trim()
      res.json({
        repoId: 'be',
        status: 'created',
        sourceBranch,
        stagingConflictBranch: `${sourceBranch}${demoWorkflowPolicy.branches.stagingConflictSuffix || '-staging'}`,
        stagingRef: `origin/${demoWorkflowPolicy.branches.staging}`,
        conflictedFiles: [],
        headSha: 'b2c3d4e5f6a1',
        log: ['Merged origin/staging cleanly'],
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/pre-undraft-audit') {
      const body = (req.body ?? {}) as { branchName?: string }
      const activeBranch = (body.branchName ?? 'feature/ACME-1042-inventory-receipt').trim()
      res.json({
        repoId: 'be',
        activeBranch,
        isUsingStagingConflictBranch: activeBranch.endsWith('-staging'),
        stagingRef: `origin/${demoWorkflowPolicy.branches.staging}`,
        developRef: `origin/${demoWorkflowPolicy.branches.develop}`,
        developCommits: [{ sha: 'a1b2c3d', subject: '[ACME-1042] - enforce X-Idempotency-Key' }],
        stagingPendingCommits: [{ sha: 'a1b2c3d', subject: '[ACME-1042] - enforce X-Idempotency-Key' }],
        missingOnStagingFromDevelop: [],
        touchedFiles: ['src/Controllers/ReceiptController.cs'],
        mergeTreeSupported: true,
        mergeTreeConflict: false,
        stagingVsDevelopDiffs: [],
        stackReminders: ['BE (.NET): Chạy `dotnet ef migrations has-pending-model-changes` nếu có sửa Entity/Migration.'],
        readyToUndraft: true,
        blockingReasons: [],
        warnings: [],
      })
      return
    }
    if (method === 'POST' && p === '/hotfix/backport/mr') {
      const body = (req.body ?? {}) as { issueKey?: string; sourceBranch?: string; targetBranchKey?: string }
      const issueKey = (body.issueKey || 'ACME-1099').trim().toUpperCase()
      const targetBranchKey = body.targetBranchKey === 'develop' ? 'develop' : 'staging'
      const targetBranch = targetBranchKey === 'staging' ? demoWorkflowPolicy.branches.staging : demoWorkflowPolicy.branches.develop
      const mapKey = `${issueKey}:${targetBranchKey}`
      const existingMr = demoBackportOpenMrs.get(mapKey)
      const iid = existingMr ? existingMr.iid : demoNextBackportMrIid++
      const webUrl = `${demoGitlabConfig.baseUrl}/acme/acme-core-api/-/merge_requests/${iid}`
      demoBackportOpenMrs.set(mapKey, { iid, webUrl, state: 'opened' })
      res.json({
        ok: true,
        created: !existingMr,
        targetBranchKey,
        targetBranch,
        mr: {
          iid,
          id: 200000 + iid,
          title: `[Backport][${targetBranch}] ${issueKey} Hotfix backport`,
          description: `Backport ${issueKey} sang ${targetBranch} (Demo).`,
          state: 'opened',
          sourceBranch: body.sourceBranch?.trim() || `hotfix/${issueKey}-emergency`,
          targetBranch,
          webUrl,
          hasConflicts: false,
          mergeCommitSha: null,
        },
        fallbackCommand: null,
        redactedCount: 0,
        warnings: [],
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/check-dependency') {
      res.json({
        repoId: 'be',
        hasDivergence: false,
        stagingRef: `origin/${demoWorkflowPolicy.branches.staging}`,
        developRef: `origin/${demoWorkflowPolicy.branches.develop}`,
        changedFiles: [],
        developOnlyCommits: [],
        fileOwners: [],
        warnings: [],
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/sync-dev') {
      const body = (req.body ?? {}) as { sourceBranch?: string }
      const sourceBranch = (body.sourceBranch ?? 'feature/ACME-1042-inventory-receipt').trim()
      res.json({
        repoId: 'be',
        status: 'synced',
        sourceBranch,
        devBranch: `${sourceBranch}${demoWorkflowPolicy.branches.devBranchSuffix || '-dev'}`,
        developRef: `origin/${demoWorkflowPolicy.branches.develop}`,
        baseRef: `origin/${demoWorkflowPolicy.branches.staging}`,
        appliedCommits: ['a1b2c3d'],
        skippedCommits: [],
        conflictedFiles: [],
        headSha: 'a1b2c3d4e5f6',
        log: ['Cherry-picked a1b2c3d'],
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/staging-conflict-branch') {
      const body = (req.body ?? {}) as { sourceBranch?: string }
      const sourceBranch = (body.sourceBranch ?? 'feature/ACME-1042-inventory-receipt').trim()
      res.json({
        repoId: 'be',
        status: 'created',
        sourceBranch,
        stagingConflictBranch: `${sourceBranch}${demoWorkflowPolicy.branches.stagingConflictSuffix || '-staging'}`,
        stagingRef: `origin/${demoWorkflowPolicy.branches.staging}`,
        conflictedFiles: [],
        headSha: 'b2c3d4e5f6a1',
        log: ['Merged origin/staging cleanly'],
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/pre-undraft-audit') {
      const body = (req.body ?? {}) as { branchName?: string }
      const activeBranch = (body.branchName ?? 'feature/ACME-1042-inventory-receipt').trim()
      res.json({
        repoId: 'be',
        activeBranch,
        isUsingStagingConflictBranch: activeBranch.endsWith('-staging'),
        stagingRef: `origin/${demoWorkflowPolicy.branches.staging}`,
        developRef: `origin/${demoWorkflowPolicy.branches.develop}`,
        developCommits: [{ sha: 'a1b2c3d', subject: '[ACME-1042] - enforce X-Idempotency-Key' }],
        stagingPendingCommits: [{ sha: 'a1b2c3d', subject: '[ACME-1042] - enforce X-Idempotency-Key' }],
        missingOnStagingFromDevelop: [],
        touchedFiles: ['src/Controllers/ReceiptController.cs'],
        mergeTreeSupported: true,
        mergeTreeConflict: false,
        stagingVsDevelopDiffs: [],
        stackReminders: ['BE (.NET): Chạy `dotnet ef migrations has-pending-model-changes` nếu có sửa Entity/Migration.'],
        readyToUndraft: true,
        blockingReasons: [],
        warnings: [],
      })
      return
    }
    const rollbackCardMatch = p.match(/^\/hotfix\/rollback-card\/([^/]+)$/)
    if (method === 'GET' && rollbackCardMatch) {
      const key = (safeDecode(rollbackCardMatch[1]!) ?? '').trim().toUpperCase()
      const manifest = demoManifests.get(key)
      if (!manifest) {
        res.status(404).json({ error: `Không tìm thấy Manifest cho ${key}`, detail: null, status: 404 })
        return
      }
      const reason = typeof req.query.reason === 'string' ? req.query.reason : undefined
      res.json(buildRollbackRunbookMarkdown({ issueKey: key, manifest, reason, runtimeSecrets: [] }))
      return
    }
    if (method === 'POST' && p === '/hotfix/followup-ticket') {
      const body = (req.body ?? {}) as { hotfixIssueKey?: string; summary?: string; description?: string }
      const hotfixIssueKey = (body.hotfixIssueKey || '').trim().toUpperCase()
      if (!hotfixIssueKey || !body.summary?.trim()) {
        res.status(400).json({ error: 'Thiếu hotfixIssueKey hoặc summary', detail: null, status: 400 })
        return
      }
      const createdKey = `ACME-${demoNextFollowupNum++}`
      const existing = demoManifests.get(hotfixIssueKey)
      if (existing) {
        demoManifests.set(hotfixIssueKey, {
          ...existing,
          hotfixMeta: {
            reason: existing.hotfixMeta?.reason ?? '',
            impact: existing.hotfixMeta?.impact ?? '',
            linkedBug: existing.hotfixMeta?.linkedBug ?? '',
            expeditedReason: existing.hotfixMeta?.expeditedReason ?? '',
            followupIssueKey: createdKey,
          },
          updatedAt: new Date().toISOString(),
        })
      }
      res.json({
        ok: true,
        partialSuccess: false,
        hotfixIssueKey,
        createdKey,
        createdUrl: `https://jira.example.com/browse/${createdKey}`,
        linked: true,
        linkWarning: null,
        redactedCount: 0,
      })
      return
    }
    if (method === 'POST' && p === '/pipeline/visibility') {
      const body = (req.body ?? {}) as { visible?: boolean }
      res.json({ visible: body.visible !== false })
      return
    }
    if (method === 'GET' && (p === '/pipeline/radar' || p === '/pipeline/summary')) {
      const stgFreeze = demoWorkflowPolicy.enabled
        ? resolveEffectiveStgFreeze(demoWorkflowPolicy, demoLiveHotfixes)
        : { active: false, source: null, reason: null, activeHotfixes: [] }
      const nowIso = new Date().toISOString()
      const demoRows = [
        {
          issueKey: 'ACME-2041',
          parentKey: 'ACME-2040',
          folderKey: 'ACME-2040',
          summary: 'Sync invoice webhook retry queue',
          jiraStatus: 'Re-Open',
          jiraStatusCategory: 'indeterminate',
          bucket: 'active' as const,
          dependsOnIssueKey: null,
          repos: [
            {
              repoId: 'be',
              repoName: 'orders-api',
              role: 'backend',
              rootBranch: 'feature/ACME-2041-webhook',
              devBranch: 'feature/ACME-2041-webhook-dev',
              inProgressGitOp: null,
              hasConflict: false,
              unappliedDevCommits: 2,
              missingOnStagingCount: 0,
              stagingVsDevelopDiffCount: 0,
              mergeTreeConflict: false,
              preUndraftReady: true,
              blockingReasons: [],
            },
          ],
          aiArtifacts: {
            hasVerificationReport: true,
            hasHandover: true,
            verdict: 'PASS' as const,
            checks: { build: true, test: true, runtime: true, edgeCases: true },
            uiNotTested: false,
            visualProofCount: 2,
            locked: false,
          },
          mrs: {
            devMr: { iid: 401, webUrl: 'https://gitlab.example.com/acme/orders-api/-/merge_requests/401', sourceBranch: 'feature/ACME-2041-webhook-dev', targetBranch: 'develop', repoId: 'be' },
            stagingMr: { iid: 402, webUrl: 'https://gitlab.example.com/acme/orders-api/-/merge_requests/402', sourceBranch: 'feature/ACME-2041-webhook', targetBranch: 'staging', isDraft: true, repoId: 'be' },
            draftAgeDays: 2,
          },
          flags: ['dev_drift', 'reopen_pending'],
          needsAction: true,
          nextAction: { kind: 'sync_dev_branch', label: 'Sync -dev (Cherry-pick)', tone: 'warning', focusAction: 'sync_dev_branch' },
          updatedAt: nowIso,
        },
        {
          issueKey: 'ACME-2042',
          parentKey: 'ACME-2040',
          folderKey: 'ACME-2040',
          summary: 'Guard batch discount calculation',
          jiraStatus: 'Ready for Staging',
          jiraStatusCategory: 'indeterminate',
          bucket: 'active' as const,
          dependsOnIssueKey: 'ACME-2039',
          repos: [
            {
              repoId: 'be',
              repoName: 'orders-api',
              role: 'backend',
              rootBranch: 'feature/ACME-2042-discount',
              devBranch: 'feature/ACME-2042-discount-dev',
              inProgressGitOp: null,
              hasConflict: false,
              unappliedDevCommits: 0,
              missingOnStagingCount: 1,
              stagingVsDevelopDiffCount: 2,
              mergeTreeConflict: false,
              preUndraftReady: false,
              blockingReasons: ['Mục 4c phát hiện 2 file khác biệt với develop'],
            },
          ],
          aiArtifacts: {
            hasVerificationReport: true,
            hasHandover: true,
            verdict: 'PASS' as const,
            checks: { build: true, test: true, runtime: true, edgeCases: true },
            uiNotTested: false,
            visualProofCount: 1,
            locked: false,
          },
          mrs: {
            devMr: { iid: 403, webUrl: 'https://gitlab.example.com/acme/orders-api/-/merge_requests/403', sourceBranch: 'feature/ACME-2042-discount-dev', targetBranch: 'develop', repoId: 'be' },
            stagingMr: { iid: 404, webUrl: 'https://gitlab.example.com/acme/orders-api/-/merge_requests/404', sourceBranch: 'feature/ACME-2042-discount', targetBranch: 'staging', isDraft: true, repoId: 'be' },
            draftAgeDays: 1,
          },
          flags: ['missing_code_risk', 'dependency_blocked'],
          needsAction: true,
          nextAction: { kind: 'audit_staging', label: 'Kiểm Mục 4', tone: 'danger', focusAction: 'audit_staging' },
          updatedAt: nowIso,
        },
        {
          issueKey: 'ACME-2043',
          parentKey: null,
          folderKey: 'ACME-2043',
          summary: 'Mobile receipt preview layout',
          jiraStatus: 'In Progress',
          jiraStatusCategory: 'indeterminate',
          bucket: 'active' as const,
          dependsOnIssueKey: null,
          repos: [
            {
              repoId: 'fe',
              repoName: 'billing-web',
              role: 'frontend',
              rootBranch: 'feature/ACME-2043-receipt-ui',
              devBranch: 'feature/ACME-2043-receipt-ui-dev',
              inProgressGitOp: null,
              hasConflict: false,
              unappliedDevCommits: 0,
              missingOnStagingCount: 0,
              stagingVsDevelopDiffCount: 0,
              mergeTreeConflict: false,
              preUndraftReady: true,
              blockingReasons: [],
            },
          ],
          aiArtifacts: {
            hasVerificationReport: true,
            hasHandover: false,
            verdict: 'PARTIAL' as const,
            checks: { build: true, test: true, runtime: false, edgeCases: false },
            uiNotTested: true,
            visualProofCount: 0,
            summaryExcerpt: 'Chưa thử giao diện trên máy ảo.',
            locked: false,
          },
          mrs: { devMr: null, stagingMr: null, draftAgeDays: null },
          flags: ['ai_proof_missing'],
          needsAction: true,
          nextAction: { kind: 'open_workspace', label: 'Bổ sung bằng chứng AI', tone: 'warning' },
          updatedAt: nowIso,
        },
        {
          issueKey: 'ACME-2044',
          parentKey: null,
          folderKey: 'ACME-2044',
          summary: 'Export ledger CSV streaming',
          jiraStatus: 'In Review',
          jiraStatusCategory: 'indeterminate',
          bucket: 'active' as const,
          dependsOnIssueKey: null,
          repos: [
            {
              repoId: 'be',
              repoName: 'orders-api',
              role: 'backend',
              rootBranch: 'feature/ACME-2044-csv',
              devBranch: 'feature/ACME-2044-csv-dev',
              inProgressGitOp: null,
              hasConflict: false,
              unappliedDevCommits: 0,
              missingOnStagingCount: 0,
              stagingVsDevelopDiffCount: 0,
              mergeTreeConflict: false,
              preUndraftReady: true,
              blockingReasons: [],
            },
          ],
          aiArtifacts: {
            hasVerificationReport: true,
            hasHandover: true,
            verdict: 'PASS' as const,
            checks: { build: true, test: true, runtime: true, edgeCases: true },
            uiNotTested: false,
            visualProofCount: 1,
            locked: false,
          },
          mrs: {
            devMr: { iid: 405, webUrl: 'https://gitlab.example.com/acme/orders-api/-/merge_requests/405', sourceBranch: 'feature/ACME-2044-csv-dev', targetBranch: 'develop', repoId: 'be' },
            stagingMr: { iid: 406, webUrl: 'https://gitlab.example.com/acme/orders-api/-/merge_requests/406', sourceBranch: 'feature/ACME-2044-csv', targetBranch: 'staging', isDraft: true, repoId: 'be' },
            draftAgeDays: 7,
          },
          flags: ['draft_stale'],
          needsAction: true,
          nextAction: { kind: 'open_workspace', label: 'Mở Workspace', tone: 'neutral' },
          updatedAt: nowIso,
        },
        {
          issueKey: 'ACME-2045',
          parentKey: 'ACME-2040',
          folderKey: 'ACME-2040',
          summary: 'Multi-repo tax profile migration',
          jiraStatus: 'In Review',
          jiraStatusCategory: 'indeterminate',
          bucket: 'active' as const,
          dependsOnIssueKey: null,
          repos: [
            {
              repoId: 'be',
              repoName: 'orders-api',
              role: 'backend',
              rootBranch: 'feature/ACME-2045-tax',
              devBranch: 'feature/ACME-2045-tax-dev',
              inProgressGitOp: null,
              hasConflict: false,
              unappliedDevCommits: 0,
              missingOnStagingCount: 0,
              stagingVsDevelopDiffCount: 0,
              mergeTreeConflict: false,
              preUndraftReady: true,
              blockingReasons: [],
            },
            {
              repoId: 'fe',
              repoName: 'billing-web',
              role: 'frontend',
              rootBranch: 'feature/ACME-2045-tax-ui',
              devBranch: 'feature/ACME-2045-tax-ui-dev',
              inProgressGitOp: 'merge',
              hasConflict: true,
              unappliedDevCommits: 0,
              missingOnStagingCount: 0,
              stagingVsDevelopDiffCount: 0,
              mergeTreeConflict: true,
              preUndraftReady: false,
              blockingReasons: ['Conflict với origin/staging — tạo nhánh -staging để gỡ'],
            },
          ],
          aiArtifacts: {
            hasVerificationReport: true,
            hasHandover: true,
            verdict: 'PASS' as const,
            checks: { build: true, test: true, runtime: true, edgeCases: true },
            uiNotTested: false,
            visualProofCount: 3,
            locked: false,
          },
          mrs: {
            devMr: { iid: 407, webUrl: 'https://gitlab.example.com/acme/billing-web/-/merge_requests/407', sourceBranch: 'feature/ACME-2045-tax-ui-dev', targetBranch: 'develop', repoId: 'fe' },
            stagingMr: { iid: 408, webUrl: 'https://gitlab.example.com/acme/billing-web/-/merge_requests/408', sourceBranch: 'feature/ACME-2045-tax-ui', targetBranch: 'staging', isDraft: true, repoId: 'fe' },
            draftAgeDays: 2,
          },
          flags: ['staging_conflict'],
          needsAction: true,
          nextAction: { kind: 'create_staging_conflict_branch', label: 'Gỡ conflict (-staging)', tone: 'danger', focusAction: 'create_staging_conflict_branch' },
          updatedAt: nowIso,
        },
        {
          issueKey: 'ACME-2046',
          parentKey: null,
          folderKey: 'ACME-2046',
          summary: 'Archive completed sprint settings',
          jiraStatus: 'Done',
          jiraStatusCategory: 'done',
          bucket: 'done_cleanup' as const,
          dependsOnIssueKey: null,
          repos: [
            {
              repoId: 'be',
              repoName: 'orders-api',
              role: 'backend',
              rootBranch: 'feature/ACME-2046-archive',
              devBranch: 'feature/ACME-2046-archive-dev',
              inProgressGitOp: null,
              hasConflict: false,
              unappliedDevCommits: 0,
              missingOnStagingCount: 0,
              stagingVsDevelopDiffCount: 0,
              mergeTreeConflict: false,
              preUndraftReady: true,
              blockingReasons: [],
            },
          ],
          aiArtifacts: {
            hasVerificationReport: true,
            hasHandover: true,
            verdict: 'PASS' as const,
            checks: { build: true, test: true, runtime: true, edgeCases: true },
            uiNotTested: false,
            visualProofCount: 1,
            locked: false,
          },
          mrs: { devMr: null, stagingMr: null, draftAgeDays: null },
          flags: [],
          needsAction: false,
          nextAction: { kind: 'open_workspace', label: 'Xem lại / Dọn nhánh', tone: 'neutral' },
          updatedAt: nowIso,
        },
      ]
      const summary = {
        enabled: true,
        automationLevel: demoWorkflowPolicy.automationLevel ?? 'copilot',
        stgFreeze,
        activeCount: 5,
        doneCleanupCount: 1,
        needsActionCount: 5,
        flagCounts: {
          dev_drift: 1,
          missing_code_risk: 1,
          ai_proof_missing: 1,
          draft_stale: 1,
          reopen_pending: 1,
          dependency_blocked: 1,
          staging_conflict: 1,
        },
        lastScannedAt: nowIso,
      }
      if (p === '/pipeline/summary') {
        res.json(summary)
        return
      }
      res.json({ ...summary, rows: demoRows, visible: true })
      return
    }
    if (method === 'POST' && /^\/pipeline\/tasks\/[^/]+\/refresh$/.test(p)) {
      const issueKey = decodeURIComponent(p.split('/')[3] || 'ACME-2041').toUpperCase()
      res.json({
        ok: true,
        row: {
          issueKey,
          parentKey: null,
          folderKey: issueKey,
          summary: `Refreshed demo task ${issueKey}`,
          jiraStatus: 'In Progress',
          jiraStatusCategory: 'indeterminate',
          bucket: 'active',
          dependsOnIssueKey: null,
          repos: [],
          aiArtifacts: {
            hasVerificationReport: true,
            hasHandover: true,
            verdict: 'PASS',
            checks: { build: true, test: true, runtime: true, edgeCases: true },
            uiNotTested: false,
            visualProofCount: 1,
            locked: false,
          },
          mrs: { devMr: null, stagingMr: null, draftAgeDays: null },
          flags: [],
          needsAction: false,
          nextAction: { kind: 'open_workspace', label: 'Mở Workspace', tone: 'neutral' },
          updatedAt: new Date().toISOString(),
        },
      })
      return
    }

    if (method === 'POST' && p === '/hotfix/post-mortem') {
      const body = (req.body ?? {}) as {
        hotfixIssueKey?: string
        summary?: string
        hotfixMeta?: Partial<HotfixMandatoryMeta>
        followupIssueKey?: string
      }
      const hotfixIssueKey = (body.hotfixIssueKey || '').trim().toUpperCase()
      if (!hotfixIssueKey) {
        res.status(400).json({ error: 'Thiếu hotfixIssueKey', detail: null, status: 400 })
        return
      }
      const manifest = demoManifests.get(hotfixIssueKey) ?? demoManifests.get('ACME-1042') ?? null
      const rollbackServices = manifest
        ? buildRollbackRunbookMarkdown({ issueKey: hotfixIssueKey, manifest, runtimeSecrets: [] }).servicesOrderedForRollback
        : []
      const built = buildPostMortemMarkdown({
        hotfixIssueKey,
        summary: body.summary || hotfixIssueKey,
        hotfixMeta: body.hotfixMeta ?? manifest?.hotfixMeta ?? null,
        rollbackServices,
        followupIssueKey: body.followupIssueKey ?? manifest?.hotfixMeta?.followupIssueKey ?? null,
        runtimeSecrets: [],
      })
      const noteId = `note-pm-${Date.now().toString(36)}`
      const nowIso = new Date().toISOString()
      demoNotes.unshift({
        id: noteId,
        title: built.title,
        body: built.markdown,
        category: 'todo',
        status: 'todo',
        scope: 'playbook',
        kind: 'debug_recipe',
        pinned: false,
        linkedIssueKey: hotfixIssueKey,
        targetMemberUsername: null,
        tags: ['post-mortem', 'hotfix'],
        checklist: [],
        trackedSeconds: 0,
        runningSince: null,
        remindAt: null,
        reminderFired: false,
        targetDate: fx.today,
        createdAt: nowIso,
        updatedAt: nowIso,
        completedAt: null,
        loggedToWorklog: false,
        queuedForWorklog: false,
        sortOrder: -10,
        archived: false,
        gitContext: null,
        debugRecipe: null,
        secretWarnings: [],
        sensitiveRedacted: built.redactedCount > 0,
        mdRelativePath: `playbook/${hotfixIssueKey.toLowerCase()}-post-mortem.md`,
        overdueDays: 0,
        displaySeconds: 0,
        running: false,
      })
      res.json({
        ok: true,
        noteId,
        title: built.title,
        mdRelativePath: `playbook/${hotfixIssueKey.toLowerCase()}-post-mortem.md`,
        markdown: built.markdown,
        redactedCount: built.redactedCount,
      })
      return
    }

    if (method === 'GET' && p === '/gitlab/status') {
      res.json({
        configured: demoGitlabConfig.configured,
        connected: demoGitlabConfig.configured,
        baseUrl: demoGitlabConfig.baseUrl || null,
        user: demoGitlabConfig.configured
          ? { id: 42, username: demoGitlabConfig.username, name: demoGitlabConfig.name, host: 'gitlab.example.com' }
          : null,
        error: null,
      })
      return
    }
    if (method === 'POST' && p === '/gitlab/resolve-project') {
      const body = (req.body ?? {}) as { repoId?: string; repoPath?: string }
      const matched = fx.health.repos.find((r) => r.id === body.repoId || r.path === body.repoPath) ?? fx.health.repos[0]
      res.json({
        projectId: matched.id === 'be' ? '101' : '102',
        pathWithNamespace: `acme/${matched.name}`,
        webUrl: `${demoGitlabConfig.baseUrl}/acme/${matched.name}`,
        defaultBranch: demoWorkflowPolicy.branches.staging,
        host: 'gitlab.example.com',
      })
      return
    }
    if (method === 'POST' && p === '/gitlab/mr/preview') {
      const body = (req.body ?? {}) as Record<string, unknown>
      const issueKey = typeof body.issueKey === 'string' ? body.issueKey.trim() : ''
      if (!issueKey) {
        res.status(400).json({ error: 'Thiếu issueKey', detail: null, status: 400 })
        return
      }
      const targetKind = body.targetKind === 'staging' ? 'staging' : 'develop'
      void buildActionDryRunPreview(
        {
          issueKey,
          actionKind: targetKind === 'staging' ? 'create_stg_mr' : 'create_dev_mr',
          repoId: typeof body.repoId === 'string' ? body.repoId : undefined,
          sourceBranch: typeof body.sourceBranch === 'string' ? body.sourceBranch : undefined,
          targetBranch: typeof body.targetBranch === 'string' ? body.targetBranch : undefined,
          folderKey: typeof body.folderKey === 'string' ? body.folderKey : undefined,
          impactedModulesNote: typeof body.impactNote === 'string' ? body.impactNote : undefined,
        },
        createDemoActionsDeps(fx),
      )
        .then((preview) => res.json(preview))
        .catch((err) => {
          const status = err instanceof ApiError ? err.status : 400
          res.status(status).json({ error: err instanceof Error ? err.message : 'MR preview lỗi', detail: null, status })
        })
      return
    }
    if (method === 'POST' && p === '/gitlab/mr') {
      const body = (req.body ?? {}) as Record<string, unknown>
      const issueKey = typeof body.issueKey === 'string' ? body.issueKey.trim() : ''
      const repoId = typeof body.repoId === 'string' ? body.repoId.trim() : ''
      if (!issueKey || !repoId) {
        res.status(400).json({ error: 'Thiếu issueKey hoặc repoId', detail: null, status: 400 })
        return
      }
      const targetKind = body.targetKind === 'staging' ? 'staging' : 'develop'
      void createGitLabMrAction(
        {
          issueKey,
          repoId,
          targetKind,
          sourceBranch: typeof body.sourceBranch === 'string' ? body.sourceBranch : undefined,
          targetBranch: typeof body.targetBranch === 'string' ? body.targetBranch : undefined,
          titleOverride: typeof body.titleOverride === 'string' ? body.titleOverride : undefined,
          descriptionOverride: typeof body.descriptionOverride === 'string' ? body.descriptionOverride : undefined,
          pushBranch: body.pushBranch !== false,
          folderKey: typeof body.folderKey === 'string' ? body.folderKey : undefined,
          impactNote: typeof body.impactNote === 'string' ? body.impactNote : undefined,
        },
        createDemoActionsDeps(fx),
      )
        .then((result) => res.json(result))
        .catch((err) => {
          const status = err instanceof ApiError ? err.status : 400
          res.status(status).json({ error: err instanceof Error ? err.message : 'Tạo MR lỗi', detail: null, status })
        })
      return
    }
    if (method === 'GET' && p === '/gitlab/mr-status') {
      const repoId = typeof req.query.repoId === 'string' ? req.query.repoId.trim() : 'be'
      const sourceBranch = typeof req.query.sourceBranch === 'string' ? req.query.sourceBranch.trim() : ''
      const targetBranch = typeof req.query.targetBranch === 'string' ? req.query.targetBranch.trim() : ''
      const found = demoMergeRequests.get(mrStoreKey(repoId, sourceBranch, targetBranch)) ?? null
      res.json({
        found: Boolean(found),
        projectId: repoId === 'admin' ? '102' : '101',
        mr: found,
      })
      return
    }
    if (method === 'POST' && p === '/gitlab/mr/dual') {
      const body = (req.body ?? {}) as Record<string, unknown>
      const issueKey = (typeof body.issueKey === 'string' ? body.issueKey.trim() : 'ACME-1042').toUpperCase()
      const repoId = (typeof body.repoId === 'string' ? body.repoId.trim() : 'be') || 'be'
      const sourceBranch =
        (typeof body.sourceBranch === 'string' ? body.sourceBranch.trim() : '') ||
        `feature/${issueKey}-inventory-receipt`
      const devBranch = `${sourceBranch}${demoWorkflowPolicy.branches.devBranchSuffix || '-dev'}`
      const devMr: GitLabMergeRequestInspection = {
        iid: 201,
        id: 2001,
        title: `[${issueKey}] - Demo task ${issueKey}`,
        description: `MR develop cho ${issueKey}`,
        state: 'opened',
        sourceBranch: devBranch,
        targetBranch: demoWorkflowPolicy.branches.develop,
        webUrl: `https://gitlab.example.com/acme/${repoId}/-/merge_requests/201`,
        hasConflicts: false,
        draft: false,
        mergeCommitSha: null,
        approvalsCount: 1,
        approvalsRequired: 1,
        approved: true,
        unresolvedDiscussionsCount: 0,
        pipeline: { id: 9201, status: 'success', webUrl: `https://gitlab.example.com/acme/${repoId}/-/pipelines/9201` },
      }
      const stagingMr: GitLabMergeRequestInspection = {
        iid: 202,
        id: 2002,
        title: `Draft: [${issueKey}] - Demo task ${issueKey}`,
        description: body.dependsOnIssueKey ? `Phụ thuộc: ${String(body.dependsOnIssueKey).toUpperCase()}\n\nDraft MR` : 'Draft MR',
        state: 'opened',
        sourceBranch,
        targetBranch: demoWorkflowPolicy.branches.staging,
        webUrl: `https://gitlab.example.com/acme/${repoId}/-/merge_requests/202`,
        hasConflicts: false,
        draft: true,
        mergeCommitSha: null,
        approvalsCount: 0,
        approvalsRequired: 1,
        approved: false,
        unresolvedDiscussionsCount: 0,
        pipeline: { id: 9202, status: 'success', webUrl: `https://gitlab.example.com/acme/${repoId}/-/pipelines/9202` },
      }
      demoMergeRequests.set(mrStoreKey(repoId, devBranch, demoWorkflowPolicy.branches.develop), devMr)
      demoMergeRequests.set(mrStoreKey(repoId, sourceBranch, demoWorkflowPolicy.branches.staging), stagingMr)
      res.json({
        ok: true,
        issueKey,
        repoId,
        projectId: repoId === 'admin' ? '102' : '101',
        devBranch,
        sourceBranch,
        devMr,
        stagingMr,
        jiraCommented: true,
        redactedCount: 0,
        warnings: [],
      })
      return
    }
    if (method === 'POST' && p === '/gitlab/mr/undraft') {
      const body = (req.body ?? {}) as Record<string, unknown>
      const issueKey = (typeof body.issueKey === 'string' ? body.issueKey.trim() : 'ACME-1042').toUpperCase()
      const repoId = (typeof body.repoId === 'string' ? body.repoId.trim() : 'be') || 'be'
      const mrIid = Number(body.mrIid || 202)
      let matched: GitLabMergeRequestInspection | null = null
      for (const mr of demoMergeRequests.values()) {
        if (mr.iid === mrIid) {
          matched = {
            ...mr,
            draft: false,
            title: mr.title.replace(/^(?:Draft|WIP)\s*:\s*/i, '').trim(),
          }
          demoMergeRequests.set(mrStoreKey(repoId, mr.sourceBranch, mr.targetBranch), matched)
          break
        }
      }
      res.json({
        ok: true,
        issueKey,
        repoId,
        mr: matched ?? {
          iid: mrIid,
          id: 2002,
          title: `[${issueKey}] - Demo task ${issueKey}`,
          description: '',
          state: 'opened',
          sourceBranch: `feature/${issueKey}-inventory-receipt`,
          targetBranch: demoWorkflowPolicy.branches.staging,
          webUrl: `https://gitlab.example.com/acme/${repoId}/-/merge_requests/${mrIid}`,
          hasConflicts: false,
          draft: false,
          mergeCommitSha: null,
        },
        audit: {
          activeBranch: matched?.sourceBranch ?? `feature/${issueKey}-inventory-receipt`,
          isUsingStagingConflictBranch: false,
          stagingRef: `origin/${demoWorkflowPolicy.branches.staging}`,
          developRef: `origin/${demoWorkflowPolicy.branches.develop}`,
          developCommits: [{ sha: 'a1b2c3d', subject: `[${issueKey}] - Demo commit` }],
          stagingPendingCommits: [{ sha: 'a1b2c3d', subject: `[${issueKey}] - Demo commit` }],
          missingOnStagingFromDevelop: [],
          touchedFiles: ['src/Controllers/ReceiptController.cs'],
          mergeTreeSupported: true,
          mergeTreeConflict: false,
          stagingVsDevelopDiffs: [],
          stackReminders: ['BE (.NET): Chạy `dotnet ef migrations has-pending-model-changes` nếu có sửa Entity/Migration.'],
          readyToUndraft: true,
          blockingReasons: [],
          warnings: [],
        },
      })
      return
    }
    if (method === 'POST' && p === '/gitlab/mr/replace-staging') {
      const body = (req.body ?? {}) as Record<string, unknown>
      const issueKey = (typeof body.issueKey === 'string' ? body.issueKey.trim() : 'ACME-1042').toUpperCase()
      const repoId = (typeof body.repoId === 'string' ? body.repoId.trim() : 'be') || 'be'
      const stagingConflictBranch =
        (typeof body.stagingConflictBranch === 'string' ? body.stagingConflictBranch.trim() : '') ||
        `feature/${issueKey}-inventory-receipt-staging`
      const oldMrIid = typeof body.oldMrIid === 'number' ? body.oldMrIid : 202
      const newMr: GitLabMergeRequestInspection = {
        iid: 203,
        id: 2003,
        title: `Draft: [${issueKey}] - Demo task ${issueKey}`,
        description: 'Draft MR từ nhánh -staging',
        state: 'opened',
        sourceBranch: stagingConflictBranch,
        targetBranch: demoWorkflowPolicy.branches.staging,
        webUrl: `https://gitlab.example.com/acme/${repoId}/-/merge_requests/203`,
        hasConflicts: false,
        draft: true,
        mergeCommitSha: null,
        approvalsCount: 0,
        approvalsRequired: 1,
        approved: false,
        unresolvedDiscussionsCount: 0,
        pipeline: { id: 9203, status: 'success', webUrl: `https://gitlab.example.com/acme/${repoId}/-/pipelines/9203` },
      }
      demoMergeRequests.set(mrStoreKey(repoId, stagingConflictBranch, demoWorkflowPolicy.branches.staging), newMr)
      res.json({
        ok: true,
        issueKey,
        repoId,
        newMr,
        closedOldMr: {
          iid: oldMrIid,
          id: 2002,
          title: `Draft: [${issueKey}] - Demo task ${issueKey}`,
          description: '',
          state: 'closed',
          sourceBranch: `feature/${issueKey}-inventory-receipt`,
          targetBranch: demoWorkflowPolicy.branches.staging,
          webUrl: `https://gitlab.example.com/acme/${repoId}/-/merge_requests/${oldMrIid}`,
          hasConflicts: false,
          draft: true,
          mergeCommitSha: null,
        },
        jiraCommented: true,
        warnings: [],
      })
      return
    }
    if (method === 'POST' && p === '/gitlab/mr/revert') {
      const body = (req.body ?? {}) as { repoId?: string; mrIid?: number; targetBranch?: string }
      const repoId = (body.repoId ?? '').trim()
      const mrIid = Number(body.mrIid)
      if (!repoId || !Number.isInteger(mrIid) || mrIid <= 0) {
        res.status(400).json({ error: 'repoId hoặc mrIid không hợp lệ', detail: null, status: 400 })
        return
      }
      void revertGitLabMrAction(
        { repoId, mrIid, targetBranch: body.targetBranch },
        createDemoActionsDeps(fx),
      )
        .then((reverted) => res.json({ ok: true, ...reverted }))
        .catch((err) => {
          const status = err instanceof ApiError ? err.status : 400
          res.status(status).json({ error: err instanceof Error ? err.message : 'Revert MR lỗi', detail: null, status })
        })
      return
    }
    if (method === 'POST' && p === '/gitlab/tag') {
      const body = (req.body ?? {}) as { repoId?: string; tagName?: string; ref?: string; message?: string }
      const repoId = (body.repoId ?? 'be').trim()
      const tagName = (body.tagName ?? '').trim()
      if (!tagName) {
        res.status(400).json({ error: 'Thiếu tagName', detail: null, status: 400 })
        return
      }
      res.json({
        ok: true,
        repoId,
        projectId: repoId === 'admin' ? '102' : '101',
        tag: {
          name: tagName,
          targetCommitSha: 'a1b2c3d4e5f6',
          message: body.message || `Release tag ${tagName}`,
          alreadyExisted: false,
        },
      })
      return
    }
    if (method === 'POST' && p === '/gitlab/pre-staging-gate') {
      const body = (req.body ?? {}) as { repoId?: string; branchName?: string; expectedIssueKey?: string }
      const repoId = (body.repoId ?? 'be').trim()
      const matched = fx.health.repos.find((r) => r.id === repoId) ?? fx.health.repos[0]
      const gate = buildDemoPreStagingGate(
        matched.id,
        matched.path,
        matched.name,
        body.branchName?.trim() || `feat/${body.expectedIssueKey || 'ACME-1042'}`,
        body.expectedIssueKey,
      )
      res.json({ repoId: matched.id, ...gate })
      return
    }
    if (method === 'GET' && p === '/git-guard/tags') {
      const repoId = typeof req.query.repoId === 'string' ? req.query.repoId.trim() : ''
      if (repoId) {
        res.json({
          repoId,
          latestQcTag: 'qc-v1.4.2',
          previousStableProdTag: 'v2026.12.10',
          qcTags: ['qc-v1.4.2', 'qc-v1.4.1'],
          prodTags: ['v2026.12.10', 'v2026.12.03'],
          fetched: false,
          warnings: [],
        })
        return
      }
      res.json({
        repos: fx.health.repos.map((r) => ({
          repoId: r.id,
          repoName: r.name,
          latestQcTag: 'qc-v1.4.2',
          previousStableProdTag: 'v2026.12.10',
          qcTags: ['qc-v1.4.2'],
          prodTags: ['v2026.12.10'],
          fetched: false,
          warnings: [],
        })),
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/create-branch') {
      const body = (req.body ?? {}) as { repoId?: string; branchName?: string; isHotfix?: boolean; baseBranch?: string }
      const repoId = (body.repoId ?? '').trim()
      const branchName = (body.branchName ?? '').trim()
      if (!repoId || !branchName || !isBranchAllowedByPolicy(branchName, demoWorkflowPolicy)) {
        res.status(400).json({ error: 'repoId hoặc branchName không hợp lệ theo Policy', detail: null, status: 400 })
        return
      }
      const keyMatch = branchName.toUpperCase().match(/[A-Z][A-Z0-9]+-\d+/)
      const issueKey = keyMatch?.[0] ?? 'ACME-1042'
      demoBranchStates.set(getDemoBranchKey(repoId, issueKey), {
        currentBranch: branchName,
        branchExistsForIssue: true,
        contaminated: false,
        inProgress: null,
        conflictedFiles: [],
      })
      const baseRef = body.baseBranch?.trim() || (body.isHotfix ? 'v2026.12.10' : `origin/${demoWorkflowPolicy.branches.staging}`)
      res.json({
        repoId,
        status: 'created',
        branchName,
        baseRef,
        headSha: 'abc1234',
        dirtyFiles: [],
        contamination: {
          branchName,
          branchExists: true,
          stagingRef: `origin/${demoWorkflowPolicy.branches.staging}`,
          developRef: `origin/${demoWorkflowPolicy.branches.develop}`,
          clean: true,
          reason: 'clean',
          suspiciousCommits: [],
          aheadOfStagingCount: 0,
          ownCommitCount: 0,
          recommendedAction: 'none',
          warnings: [],
        },
        tagScan: {
          latestQcTag: 'qc-v1.4.2',
          previousStableProdTag: 'v2026.12.10',
          qcTags: ['qc-v1.4.2'],
          prodTags: ['v2026.12.10'],
          fetched: false,
          warnings: [],
        },
        log: [`git checkout -b ${branchName} ${baseRef} (demo)`],
        message: `Đã tạo nhánh "${branchName}" sạch từ "${baseRef}" (Demo).`,
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/conflict-branch') {
      const body = (req.body ?? {}) as { repoId?: string; sourceBranch?: string; targetBranch?: string }
      const repoId = (body.repoId ?? '').trim() || 'be'
      const sourceBranch = (body.sourceBranch ?? 'feat/ACME-1042-inventory-receipt').trim()
      const suffix = demoWorkflowPolicy.branches.conflictSuffix
      const conflictBranch = sourceBranch.endsWith(suffix) ? sourceBranch : `${sourceBranch}${suffix}`
      res.json({
        repoId,
        status: 'merged_clean',
        sourceBranch,
        conflictBranch,
        targetRef: `origin/${body.targetBranch?.trim() || demoWorkflowPolicy.branches.develop}`,
        headSha: 'c0f11c7',
        conflictedFiles: [],
        instructions: [
          `Nhánh "${conflictBranch}" đã merge ${demoWorkflowPolicy.branches.develop} (Demo).`,
          `Push "${conflictBranch}" để tạo MR vào ${demoWorkflowPolicy.branches.develop}.`,
        ],
        log: [`git checkout -b ${conflictBranch} ${sourceBranch} (demo)`],
        message: `Đã tách "${conflictBranch}" xử lý conflict an toàn (Demo).`,
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/rebuild-v2') {
      const body = (req.body ?? {}) as { repoId?: string; sourceBranch?: string }
      const repoId = (body.repoId ?? '').trim() || 'be'
      const sourceBranch = (body.sourceBranch ?? 'fix/ACME-1048-decimal-rounding').trim()
      const suffix = demoWorkflowPolicy.branches.cleanRebuildSuffix
      const v2Branch = sourceBranch.endsWith(suffix) ? sourceBranch : `${sourceBranch}${suffix}`
      const keyMatch = v2Branch.toUpperCase().match(/[A-Z][A-Z0-9]+-\d+/)
      const issueKey = keyMatch?.[0] ?? 'ACME-1048'
      demoBranchStates.set(getDemoBranchKey(repoId, issueKey), {
        currentBranch: v2Branch,
        branchExistsForIssue: true,
        contaminated: false,
        inProgress: null,
        conflictedFiles: [],
      })
      res.json({
        repoId,
        status: 'rebuilt_clean',
        sourceBranch,
        v2Branch,
        baseRef: `origin/${demoWorkflowPolicy.branches.staging}`,
        headSha: 'c1ea0v2',
        appliedCommits: ['a11b22c', 'd33e44f'],
        pendingCommits: [],
        conflictingCommit: null,
        conflictedFiles: [],
        instructions: [`Đã dựng lại nhánh sạch "${v2Branch}" từ staging (Demo).`],
        log: [`git checkout -b ${v2Branch} origin/${demoWorkflowPolicy.branches.staging} (demo)`],
        message: `Đã cherry-pick 2 commit lên nhánh sạch "${v2Branch}" (Demo).`,
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/abort') {
      const body = (req.body ?? {}) as { repoId?: string }
      const repoId = (body.repoId ?? '').trim() || 'be'
      for (const [k, st] of demoBranchStates.entries()) {
        if (k.startsWith(`${repoId}:`)) {
          st.inProgress = null
          st.conflictedFiles = []
        }
      }
      res.json({
        repoId,
        status: 'nothing_to_abort',
        abortedType: null,
        currentBranch: 'feat/ACME-1042-inventory-receipt',
        cleanAfterAbort: true,
        message: 'Repo sạch, không có merge/cherry-pick dở dang (Demo).',
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/audit-staging') {
      const body = (req.body ?? {}) as { repoId?: string; branchName?: string; expectedIssueKey?: string }
      const repoId = (body.repoId ?? '').trim() || 'be'
      const branchName = (body.branchName ?? 'feat/ACME-1042-inventory-receipt').trim()
      res.json({
        repoId,
        branchName,
        stagingRef: `origin/${demoWorkflowPolicy.branches.staging}`,
        clean: true,
        commits: [
          {
            sha: 'a1b2c3d4e5f6',
            shortSha: 'a1b2c3d',
            subject: `feat(${body.expectedIssueKey || 'ACME-1042'}): enforce X-Idempotency-Key on receipts`,
            authorDate: new Date().toISOString(),
            ageDays: 0,
            isMerge: false,
            matchesPrefix: true,
            mentionsIssueKey: true,
            warnings: [],
          },
        ],
        warnings: [],
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/check-dependency') {
      res.json({
        repoId: 'be',
        hasDivergence: false,
        stagingRef: `origin/${demoWorkflowPolicy.branches.staging}`,
        developRef: `origin/${demoWorkflowPolicy.branches.develop}`,
        changedFiles: [],
        developOnlyCommits: [],
        fileOwners: [],
        warnings: [],
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/sync-dev') {
      const body = (req.body ?? {}) as { sourceBranch?: string }
      const sourceBranch = (body.sourceBranch ?? 'feature/ACME-1042-inventory-receipt').trim()
      res.json({
        repoId: 'be',
        status: 'synced',
        sourceBranch,
        devBranch: `${sourceBranch}${demoWorkflowPolicy.branches.devBranchSuffix || '-dev'}`,
        developRef: `origin/${demoWorkflowPolicy.branches.develop}`,
        baseRef: `origin/${demoWorkflowPolicy.branches.staging}`,
        appliedCommits: ['a1b2c3d'],
        skippedCommits: [],
        conflictedFiles: [],
        headSha: 'a1b2c3d4e5f6',
        log: ['Cherry-picked a1b2c3d'],
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/staging-conflict-branch') {
      const body = (req.body ?? {}) as { sourceBranch?: string }
      const sourceBranch = (body.sourceBranch ?? 'feature/ACME-1042-inventory-receipt').trim()
      res.json({
        repoId: 'be',
        status: 'created',
        sourceBranch,
        stagingConflictBranch: `${sourceBranch}${demoWorkflowPolicy.branches.stagingConflictSuffix || '-staging'}`,
        stagingRef: `origin/${demoWorkflowPolicy.branches.staging}`,
        conflictedFiles: [],
        headSha: 'b2c3d4e5f6a1',
        log: ['Merged origin/staging cleanly'],
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/pre-undraft-audit') {
      const body = (req.body ?? {}) as { branchName?: string }
      const activeBranch = (body.branchName ?? 'feature/ACME-1042-inventory-receipt').trim()
      res.json({
        repoId: 'be',
        activeBranch,
        isUsingStagingConflictBranch: activeBranch.endsWith('-staging'),
        stagingRef: `origin/${demoWorkflowPolicy.branches.staging}`,
        developRef: `origin/${demoWorkflowPolicy.branches.develop}`,
        developCommits: [{ sha: 'a1b2c3d', subject: '[ACME-1042] - enforce X-Idempotency-Key' }],
        stagingPendingCommits: [{ sha: 'a1b2c3d', subject: '[ACME-1042] - enforce X-Idempotency-Key' }],
        missingOnStagingFromDevelop: [],
        touchedFiles: ['src/Controllers/ReceiptController.cs'],
        mergeTreeSupported: true,
        mergeTreeConflict: false,
        stagingVsDevelopDiffs: [],
        stackReminders: ['BE (.NET): Chạy `dotnet ef migrations has-pending-model-changes` nếu có sửa Entity/Migration.'],
        readyToUndraft: true,
        blockingReasons: [],
        warnings: [],
      })
      return
    }

    if (method === 'GET' && p === '/leader/priorities') {
      res.json({ priorities: fx.leader.priorities })
      return
    }
    if (method === 'GET' && p === '/leader/users/search') {
      const q = (typeof req.query.q === 'string' ? req.query.q : '').trim().toLowerCase()
      const users = q
        ? fx.leader.directoryUsers.filter((u) => `${u.username} ${u.displayName} ${u.emailAddress || ''}`.toLowerCase().includes(q))
        : fx.leader.directoryUsers
      res.json({ users })
      return
    }
    const leaderTransitionsMatch = p.match(/^\/leader\/tasks\/([^/]+)\/transitions$/)
    if (method === 'GET' && leaderTransitionsMatch) {
      res.json({ transitions: fx.leader.transitions })
      return
    }
    const leaderDispatchMatch = p.match(/^\/leader\/triage\/([^/]+)\/dispatch$/)
    if (method === 'POST' && leaderDispatchMatch) {
      const key = (safeDecode(leaderDispatchMatch[1]!) ?? '').toUpperCase()
      const body = (req.body ?? {}) as { assigneeUsername?: string }
      res.json({
        ok: true,
        partial: false,
        issueKey: key,
        steps: {
          assign: { ok: true, detail: body.assigneeUsername || 'minh.nguyen' },
        },
        warnings: [],
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/check-dependency') {
      res.json({
        repoId: 'be',
        hasDivergence: false,
        stagingRef: `origin/${demoWorkflowPolicy.branches.staging}`,
        developRef: `origin/${demoWorkflowPolicy.branches.develop}`,
        changedFiles: [],
        developOnlyCommits: [],
        fileOwners: [],
        warnings: [],
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/sync-dev') {
      const body = (req.body ?? {}) as { sourceBranch?: string }
      const sourceBranch = (body.sourceBranch ?? 'feature/ACME-1042-inventory-receipt').trim()
      res.json({
        repoId: 'be',
        status: 'synced',
        sourceBranch,
        devBranch: `${sourceBranch}${demoWorkflowPolicy.branches.devBranchSuffix || '-dev'}`,
        developRef: `origin/${demoWorkflowPolicy.branches.develop}`,
        baseRef: `origin/${demoWorkflowPolicy.branches.staging}`,
        appliedCommits: ['a1b2c3d'],
        skippedCommits: [],
        conflictedFiles: [],
        headSha: 'a1b2c3d4e5f6',
        log: ['Cherry-picked a1b2c3d'],
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/staging-conflict-branch') {
      const body = (req.body ?? {}) as { sourceBranch?: string }
      const sourceBranch = (body.sourceBranch ?? 'feature/ACME-1042-inventory-receipt').trim()
      res.json({
        repoId: 'be',
        status: 'created',
        sourceBranch,
        stagingConflictBranch: `${sourceBranch}${demoWorkflowPolicy.branches.stagingConflictSuffix || '-staging'}`,
        stagingRef: `origin/${demoWorkflowPolicy.branches.staging}`,
        conflictedFiles: [],
        headSha: 'b2c3d4e5f6a1',
        log: ['Merged origin/staging cleanly'],
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/pre-undraft-audit') {
      const body = (req.body ?? {}) as { branchName?: string }
      const activeBranch = (body.branchName ?? 'feature/ACME-1042-inventory-receipt').trim()
      res.json({
        repoId: 'be',
        activeBranch,
        isUsingStagingConflictBranch: activeBranch.endsWith('-staging'),
        stagingRef: `origin/${demoWorkflowPolicy.branches.staging}`,
        developRef: `origin/${demoWorkflowPolicy.branches.develop}`,
        developCommits: [{ sha: 'a1b2c3d', subject: '[ACME-1042] - enforce X-Idempotency-Key' }],
        stagingPendingCommits: [{ sha: 'a1b2c3d', subject: '[ACME-1042] - enforce X-Idempotency-Key' }],
        missingOnStagingFromDevelop: [],
        touchedFiles: ['src/Controllers/ReceiptController.cs'],
        mergeTreeSupported: true,
        mergeTreeConflict: false,
        stagingVsDevelopDiffs: [],
        stackReminders: ['BE (.NET): Chạy `dotnet ef migrations has-pending-model-changes` nếu có sửa Entity/Migration.'],
        readyToUndraft: true,
        blockingReasons: [],
        warnings: [],
      })
      return
    }
    const leaderQuickMatch = p.match(/^\/leader\/tasks\/([^/]+)\/quick-action$/)
    if (method === 'POST' && leaderQuickMatch) {
      const key = (safeDecode(leaderQuickMatch[1]!) ?? '').toUpperCase()
      const body = (req.body ?? {}) as { action?: string; assigneeUsername?: string }
      res.json({
        ok: true,
        partial: false,
        issueKey: key,
        steps:
          body.action === 'transition'
            ? { transition: { ok: true } }
            : { assign: { ok: true, detail: body.assigneeUsername || 'minh.nguyen' } },
        warnings: [],
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/check-dependency') {
      res.json({
        repoId: 'be',
        hasDivergence: false,
        stagingRef: `origin/${demoWorkflowPolicy.branches.staging}`,
        developRef: `origin/${demoWorkflowPolicy.branches.develop}`,
        changedFiles: [],
        developOnlyCommits: [],
        fileOwners: [],
        warnings: [],
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/sync-dev') {
      const body = (req.body ?? {}) as { sourceBranch?: string }
      const sourceBranch = (body.sourceBranch ?? 'feature/ACME-1042-inventory-receipt').trim()
      res.json({
        repoId: 'be',
        status: 'synced',
        sourceBranch,
        devBranch: `${sourceBranch}${demoWorkflowPolicy.branches.devBranchSuffix || '-dev'}`,
        developRef: `origin/${demoWorkflowPolicy.branches.develop}`,
        baseRef: `origin/${demoWorkflowPolicy.branches.staging}`,
        appliedCommits: ['a1b2c3d'],
        skippedCommits: [],
        conflictedFiles: [],
        headSha: 'a1b2c3d4e5f6',
        log: ['Cherry-picked a1b2c3d'],
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/staging-conflict-branch') {
      const body = (req.body ?? {}) as { sourceBranch?: string }
      const sourceBranch = (body.sourceBranch ?? 'feature/ACME-1042-inventory-receipt').trim()
      res.json({
        repoId: 'be',
        status: 'created',
        sourceBranch,
        stagingConflictBranch: `${sourceBranch}${demoWorkflowPolicy.branches.stagingConflictSuffix || '-staging'}`,
        stagingRef: `origin/${demoWorkflowPolicy.branches.staging}`,
        conflictedFiles: [],
        headSha: 'b2c3d4e5f6a1',
        log: ['Merged origin/staging cleanly'],
      })
      return
    }
    if (method === 'POST' && p === '/git-guard/pre-undraft-audit') {
      const body = (req.body ?? {}) as { branchName?: string }
      const activeBranch = (body.branchName ?? 'feature/ACME-1042-inventory-receipt').trim()
      res.json({
        repoId: 'be',
        activeBranch,
        isUsingStagingConflictBranch: activeBranch.endsWith('-staging'),
        stagingRef: `origin/${demoWorkflowPolicy.branches.staging}`,
        developRef: `origin/${demoWorkflowPolicy.branches.develop}`,
        developCommits: [{ sha: 'a1b2c3d', subject: '[ACME-1042] - enforce X-Idempotency-Key' }],
        stagingPendingCommits: [{ sha: 'a1b2c3d', subject: '[ACME-1042] - enforce X-Idempotency-Key' }],
        missingOnStagingFromDevelop: [],
        touchedFiles: ['src/Controllers/ReceiptController.cs'],
        mergeTreeSupported: true,
        mergeTreeConflict: false,
        stagingVsDevelopDiffs: [],
        stackReminders: ['BE (.NET): Chạy `dotnet ef migrations has-pending-model-changes` nếu có sửa Entity/Migration.'],
        readyToUndraft: true,
        blockingReasons: [],
        warnings: [],
      })
      return
    }

    // ========================================================================
    // Google Ecosystem Bridge (Wave 4A: DO-019, DO-027, DO-028) — Demo Mode
    // ========================================================================
    if (method === 'GET' && p === '/workspace-providers/current') {
      res.json(demoProviderBinding)
      return
    }
    if (method === 'PUT' && p === '/workspace-providers/current') {
      const body = (req.body ?? {}) as { provider?: 'atlassian' | 'google_workspace' }
      if (body.provider !== 'atlassian' && body.provider !== 'google_workspace') {
        res.status(400).json({ error: 'Provider không hợp lệ', detail: null, status: 400 })
        return
      }
      demoProviderBinding = {
        ...demoProviderBinding,
        provider: body.provider,
        updatedAt: new Date().toISOString(),
      }
      res.json(demoProviderBinding)
      return
    }
    if (method === 'GET' && p === '/google-bridge/config') {
      res.json({
        config: {
          ...demoGoogleBridgeConfig,
          effectiveClientIdConfigured: Boolean(demoGoogleBridgeConfig.oauthClientId),
          maskedClientId: demoGoogleBridgeConfig.oauthClientId ? '••••.com' : null,
          hasClientSecret: false,
          maskedClientSecret: null,
        },
        providerBinding: demoProviderBinding,
      })
      return
    }
    if (method === 'PUT' && p === '/google-bridge/config') {
      const patch = (req.body ?? {}) as GoogleBridgeConfigPatch
      demoGoogleBridgeConfig = mergeGoogleBridgeConfig(demoGoogleBridgeConfig, patch)
      res.json({
        config: {
          ...demoGoogleBridgeConfig,
          effectiveClientIdConfigured: Boolean(demoGoogleBridgeConfig.oauthClientId),
          maskedClientId: demoGoogleBridgeConfig.oauthClientId ? '••••.com' : null,
          hasClientSecret: false,
          maskedClientSecret: null,
        },
        providerBinding: demoProviderBinding,
      })
      return
    }
    if (method === 'GET' && p === '/google-bridge/auth/status') {
      res.json({
        connected: demoGoogleConnected,
        email: demoGoogleConnected ? 'user@example.com' : null,
        scopes: demoGoogleConnected ? demoGoogleBridgeConfig.authMeta.scopes : [],
        connectedAt: demoGoogleConnected ? demoGoogleBridgeConfig.authMeta.connectedAt : null,
        expiresAt: demoGoogleConnected ? demoGoogleBridgeConfig.authMeta.expiresAt : null,
        needsReconnect: false,
        appModeHint: demoGoogleBridgeConfig.appModeHint,
        vaultMode: 'dpapi',
        testingTokenCheck: {
          expired: false,
          warningSoon: demoGoogleBridgeConfig.appModeHint === 'testing',
          daysElapsed: 5,
          remainingHours: 48,
        },
        clientIdConfigured: Boolean(demoGoogleBridgeConfig.oauthClientId),
        pendingAuthInProgress: false,
      })
      return
    }
    if (method === 'POST' && p === '/google-bridge/auth/start') {
      demoGoogleConnected = true
      res.json({
        authUrl:
          'https://accounts.google.com/o/oauth2/v2/auth?client_id=demo-desktop-client-id&redirect_uri=http%3A%2F%2F127.0.0.1%3A54321%2Foauth2%2Fcallback',
        redirectUri: 'http://127.0.0.1:54321/oauth2/callback',
        expiresInSec: 120,
        vaultMode: 'dpapi',
      })
      return
    }
    if (method === 'POST' && p === '/google-bridge/auth/disconnect') {
      demoGoogleConnected = false
      res.json({
        connected: false,
        email: null,
        scopes: [],
        connectedAt: null,
        expiresAt: null,
        needsReconnect: false,
        appModeHint: demoGoogleBridgeConfig.appModeHint,
        vaultMode: 'dpapi',
        testingTokenCheck: { expired: false, warningSoon: false, daysElapsed: null, remainingHours: null },
        clientIdConfigured: Boolean(demoGoogleBridgeConfig.oauthClientId),
        pendingAuthInProgress: false,
      })
      return
    }
    if (method === 'GET' && p === '/google-bridge/backlog') {
      try {
        assertCloudSyncAllowed(demoProviderBinding, 'google_workspace')
      } catch (err) {
        if (err instanceof CrossProviderSyncBlockedError) {
          res.status(403).json({ error: err.message, code: err.code, detail: err.detail, status: 403 })
          return
        }
        throw err
      }
      if (!demoGoogleBridgeConfig.enabled) {
        res.status(400).json({ error: 'Google Ecosystem Bridge đang tắt.', detail: null, status: 400 })
        return
      }
      const tasks = demoGoogleBacklogRows
        .map((row) => ({
          rowNumber: row.rowNumber,
          taskId: row.taskId,
          title: row.title,
          status: row.status,
          priorityScore: row.priorityScore,
          branchPrTag: row.branchPrTag,
          acNotes: row.acNotes,
          docSectionRef: row.docSectionRef,
          originKind: 'google_workspace' as const,
          dor: evaluateGoogleTaskDoR({
            taskId: row.taskId,
            title: row.title,
            status: row.status,
            acNotes: row.acNotes,
            dorFields: { agentMode: row.agentMode },
          }),
        }))
        .sort((a, b) => (b.priorityScore ?? 0) - (a.priorityScore ?? 0))

      res.json({
        spreadsheetId: demoGoogleBridgeConfig.sheets.spreadsheetId,
        sheetTabName: demoGoogleBridgeConfig.sheets.sheetTabName,
        cached: false,
        fetchedAt: new Date().toISOString(),
        totalCount: tasks.length,
        readyCount: tasks.filter((t) => t.status.toLowerCase() === 'ready').length,
        testingCount: tasks.filter((t) => t.status.toLowerCase() === 'testing').length,
        dorFailedCount: tasks.filter((t) => !t.dor.dorPassed && !t.dor.isNonGoal).length,
        tasks,
      })
      return
    }
    const demoPullSpecMatch = p.match(/^\/google-bridge\/tasks\/([^/]+)\/pull-spec$/)
    if (method === 'POST' && demoPullSpecMatch) {
      const taskId = decodeURIComponent(demoPullSpecMatch[1]!).trim().toUpperCase()
      const body = (req.body ?? {}) as { originKind?: OriginKind }
      try {
        assertCloudSyncAllowed(demoProviderBinding, body.originKind ?? 'google_workspace')
      } catch (err) {
        if (err instanceof CrossProviderSyncBlockedError) {
          res.status(403).json({ error: err.message, code: err.code, detail: err.detail, status: 403 })
          return
        }
        throw err
      }
      const row = demoGoogleBacklogRows.find((item) => item.taskId === taskId)
      if (!row) {
        res.status(404).json({ error: `Không tìm thấy task ${taskId}`, detail: null, status: 404 })
        return
      }
      const dor = evaluateGoogleTaskDoR({
        taskId: row.taskId,
        title: row.title,
        status: row.status,
        acNotes: row.acNotes,
        dorFields: { agentMode: row.agentMode },
      })
      const preserved = demoPulledSpecs.has(taskId)
      demoPulledSpecs.add(taskId)
      const sanitizedNotes = sanitizeCloudPayload(row.acNotes, { runtimeSecrets: [] }).sanitized
      const specMarkdown = `# [${taskId}] ${row.title}\n\n## Đặc tả chi tiết (Google Docs: demo-spec-doc-id)\n\n${sanitizedNotes}\n\n## Execution Notes\n\n- Ghi chú thực thi cục bộ cho ${taskId} được bảo toàn khi kéo mới Spec.\n`
      res.json({
        taskId,
        specPath: `${fx.setupStatus.aiTasksRoot}/${taskId}/spec.md`,
        dorStatusPath: `${fx.setupStatus.aiTasksRoot}/${taskId}/dor-status.json`,
        preservedExecutionNotes: preserved,
        dor,
        specMarkdown,
      })
      return
    }
    const demoSyncResultMatch = p.match(/^\/google-bridge\/tasks\/([^/]+)\/sync-result$/)
    if (method === 'POST' && demoSyncResultMatch) {
      const taskId = decodeURIComponent(demoSyncResultMatch[1]!).trim().toUpperCase()
      const body = (req.body ?? {}) as {
        dryRun?: boolean
        status?: string
        branchPrTag?: string
        acNotes?: string
        progressSummary?: string
        appendDocLog?: boolean
        originKind?: OriginKind
        skipStepIds?: Array<'sheets_update' | 'docs_append'>
      }
      try {
        assertCloudSyncAllowed(demoProviderBinding, body.originKind ?? 'google_workspace')
      } catch (err) {
        if (err instanceof CrossProviderSyncBlockedError) {
          res.status(403).json({ error: err.message, code: err.code, detail: err.detail, status: 403 })
          return
        }
        throw err
      }
      const row = demoGoogleBacklogRows.find((item) => item.taskId === taskId)
      if (!row) {
        res.status(404).json({ error: `Không tìm thấy task ${taskId}`, detail: null, status: 404 })
        return
      }
      const dryRun = body.dryRun !== false
      const cols = demoGoogleBridgeConfig.sheets.columns
      const targets: Array<{ field: 'status' | 'branchPrTag' | 'acNotes'; col: string; prev: string; raw: string }> = []
      if (body.status?.trim()) targets.push({ field: 'status', col: cols.status, prev: row.status, raw: body.status.trim() })
      if (body.branchPrTag !== undefined) targets.push({ field: 'branchPrTag', col: cols.branchPrTag, prev: row.branchPrTag, raw: body.branchPrTag.trim() })
      if (body.acNotes !== undefined) targets.push({ field: 'acNotes', col: cols.acNotes, prev: row.acNotes, raw: body.acNotes.trim() })

      const sanitizedCells = sanitizeCloudPayload(
        targets.map((t) => t.raw),
        {
          runtimeSecrets: [],
          blockedPatterns: demoGoogleBridgeConfig.sanitizer.blockedPatterns,
          strictBlockOnResidualSecret: demoGoogleBridgeConfig.sanitizer.strictBlockOnResidualSecret,
          sheetCells: true,
        },
      )
      const cellDiffs = targets.map((t, i) => ({
        field: t.field,
        column: t.col,
        cellRef: formatSheetA1Cell(demoGoogleBridgeConfig.sheets.sheetTabName, t.col, row.rowNumber),
        previousValue: t.prev,
        nextValue: sanitizedCells.sanitized[i] ?? '',
      }))
      const wantsDoc =
        body.appendDocLog !== false &&
        demoGoogleBridgeConfig.docs.appendProgressLog &&
        Boolean(body.progressSummary?.trim() || body.status?.trim() || body.branchPrTag?.trim())
      const docSan = wantsDoc
        ? sanitizeCloudPayload(
            `[2026-12-29] ${taskId} -> Status: ${body.status?.trim() || row.status}${body.branchPrTag?.trim() ? ` | Ref: ${body.branchPrTag.trim()}` : ''}${body.progressSummary?.trim() ? ` | ${body.progressSummary.trim()}` : ''}\n`,
            {
              runtimeSecrets: [],
              blockedPatterns: demoGoogleBridgeConfig.sanitizer.blockedPatterns,
              strictBlockOnResidualSecret: demoGoogleBridgeConfig.sanitizer.strictBlockOnResidualSecret,
              sheetCells: false,
            },
          )
        : null

      const redactedCount = sanitizedCells.redactedCount + (docSan?.redactedCount ?? 0)
      const residualSecrets = [...sanitizedCells.residualSecrets, ...(docSan?.residualSecrets ?? [])]
      const blocked = sanitizedCells.blocked || Boolean(docSan?.blocked)

      if (dryRun) {
        res.json({
          dryRun: true,
          taskId,
          rowNumber: row.rowNumber,
          sheetTabName: demoGoogleBridgeConfig.sheets.sheetTabName,
          cellDiffs,
          docAppendPreview: docSan?.sanitized ?? null,
          redactedCount,
          residualSecrets,
          blocked,
        })
        return
      }
      if (blocked) {
        res.status(422).json({
          error: 'CLOUD_SANITIZER_BLOCKED: Phát hiện secret còn sót lại.',
          code: 'CLOUD_SANITIZER_BLOCKED',
          detail: { residualSecrets },
          status: 422,
        })
        return
      }
      for (const diff of cellDiffs) {
        if (diff.field === 'status') row.status = diff.nextValue
        if (diff.field === 'branchPrTag') row.branchPrTag = diff.nextValue
        if (diff.field === 'acNotes') row.acNotes = diff.nextValue
      }
      res.json({
        dryRun: false,
        ok: true,
        partialSuccess: false,
        taskId,
        rowNumber: row.rowNumber,
        steps: [
          {
            id: 'sheets_update',
            label: 'Cập nhật ô Google Sheets (RAW)',
            status: cellDiffs.length > 0 ? 'succeeded' : 'skipped',
            detail: cellDiffs.length > 0 ? `Đã cập nhật ${cellDiffs.map((d) => d.cellRef).join(', ')}` : 'Không có ô đổi',
            retryable: false,
          },
          ...(docSan
            ? [
                {
                  id: 'docs_append' as const,
                  label: 'Ghi nhật ký tiến độ Google Docs',
                  status: 'succeeded' as const,
                  detail: `Đã nối nhật ký vào Doc ${demoGoogleBridgeConfig.docs.specDocId}`,
                  retryable: false,
                },
              ]
            : []),
        ],
        warnings: [],
        redactedCount,
      })
      return
    }

    // ========================================================================
    // v1.5.0 Antigravity MCP Bridge, Worktree Scheduler & Self-Evolving Loop
    // ========================================================================
    if (method === 'GET' && p === '/mcp/config') {
      res.json(demoMcpState)
      return
    }
    if (method === 'PUT' && p === '/mcp/config') {
      const patch = (req.body ?? {}) as McpOrchestratorConfigPatch
      demoMcpState = mergeMcpOrchestratorConfig(demoMcpState, patch)
      res.json(demoMcpState)
      return
    }
    if (method === 'GET' && p === '/mcp/tasks/ready') {
      if (demoProviderBinding.provider !== 'google_workspace') {
        res.json({
          enabled: demoMcpState.enabled,
          provider: demoProviderBinding.provider,
          totalCount: 0,
          readyCount: 0,
          autoSafeReadyCount: 0,
          tasks: [],
          note: 'Workspace hiện tại đang gắn Atlassian Provider — chuyển sang Google Workspace Bridge hoặc bật Demo Google Backlog để xem task Ready.',
        })
        return
      }
      const mapped = demoGoogleBacklogRows.map((row) => {
        const dor = evaluateGoogleTaskDoR({
          taskId: row.taskId,
          title: row.title,
          status: row.status,
          acNotes: row.acNotes,
          dorFields: { agentMode: row.agentMode },
        })
        const dispatchEligibility = !dor.dorPassed
          ? 'dor_blocked'
          : dor.extracted.agentMode === 'auto-safe' && demoMcpState.allowedAutoSafe
            ? 'auto_safe_ready'
            : 'manual_1click_only'
        return {
          taskId: row.taskId,
          title: row.title,
          status: row.status,
          priorityScore: row.priorityScore,
          branchPrTag: row.branchPrTag,
          originKind: 'google_workspace' as const,
          agentMode: dor.extracted.agentMode,
          dor,
          dispatchEligibility,
        }
      })
      const ready = mapped.filter((t) => t.status.toLowerCase() === 'ready')
      res.json({
        enabled: demoMcpState.enabled,
        provider: demoProviderBinding.provider,
        totalCount: mapped.length,
        readyCount: ready.length,
        autoSafeReadyCount: ready.filter((t) => t.dispatchEligibility === 'auto_safe_ready').length,
        tasks: mapped,
      })
      return
    }
    const demoMcpCtxMatch = p.match(/^\/mcp\/tasks\/([^/]+)\/context$/)
    if (method === 'GET' && demoMcpCtxMatch) {
      const taskId = decodeURIComponent(demoMcpCtxMatch[1]!).trim().toUpperCase()
      const row = demoGoogleBacklogRows.find((r) => r.taskId === taskId)
      const dor = row
        ? evaluateGoogleTaskDoR({
            taskId: row.taskId,
            title: row.title,
            status: row.status,
            acNotes: row.acNotes,
            dorFields: { agentMode: row.agentMode },
          })
        : null
      const dispatchEligibility = !dor?.dorPassed
        ? 'dor_blocked'
        : dor.extracted.agentMode === 'auto-safe' && demoMcpState.allowedAutoSafe
          ? 'auto_safe_ready'
          : 'manual_1click_only'
      res.json({
        taskId,
        folderKey: taskId,
        provider: demoProviderBinding.provider,
        dor,
        agentMode: dor?.extracted.agentMode ?? null,
        dispatchEligibility,
        autoDispatchEligible: dispatchEligibility === 'auto_safe_ready',
        specMarkdown: row ? `# [${taskId}] ${row.title}\n\n${redactText(row.acNotes)}` : null,
        handoverMarkdown: null,
        relatedContextMarkdown: null,
        repos: fx.setupStatus.repos,
        existingWorktrees: demoMcpState.worktrees.filter((w) => w.taskId === taskId),
      })
      return
    }
    if (method === 'GET' && p === '/mcp/worktrees') {
      res.json({
        managed: demoMcpState.worktrees.map((w) => ({
          path: w.worktreePath,
          branch: w.branchName,
          headSha: 'a1b2c3d4e5f6',
          repoId: w.repoId,
          repoName: w.repoName,
          repoPath: w.repoPath,
          isMainWorktree: false,
          isManaged: true,
          taskId: w.taskId,
          dirty: false,
          dirtyFiles: [],
        })),
        records: demoMcpState.worktrees,
      })
      return
    }
    if (method === 'POST' && p === '/mcp/worktrees/prepare') {
      const body = (req.body ?? {}) as { taskId?: string; title?: string; baseRef?: string }
      const taskId = String(body.taskId ?? '').trim().toUpperCase()
      if (!taskId || /\.\.|\/|\\|\s/.test(taskId)) {
        res.status(400).json({ error: 'taskId không hợp lệ', code: 'INVALID_TASK_ID', status: 400 })
        return
      }
      const row = demoGoogleBacklogRows.find((r) => r.taskId === taskId)
      const dor = row
        ? evaluateGoogleTaskDoR({
            taskId: row.taskId,
            title: row.title,
            status: row.status,
            acNotes: row.acNotes,
            dorFields: { agentMode: row.agentMode },
          })
        : null
      if (!dor?.dorPassed) {
        res.status(400).json({
          error: `DOR_GATE_FAILED: Task ${taskId} chưa đạt đủ 4/4 trường DoR.`,
          code: 'DOR_GATE_FAILED',
          detail: { missingFields: dor?.missingFields ?? ['objectiveAndNonScope'] },
          status: 400,
        })
        return
      }
      const branchName = buildWorktreeBranchName(taskId, body.title || row?.title || taskId)
      const worktreePath = `<USER_HOME>/.dev-orchestrator/worktrees/demo-repo/${taskId}`
      const dispatchMode =
        dor.extracted.agentMode === 'auto-safe' && demoMcpState.allowedAutoSafe
          ? ('auto_safe_ready' as const)
          : ('supervised_1click_only' as const)
      const rec = {
        taskId,
        repoId: 'be',
        repoName: 'demo-repo',
        repoPath: '<USER_HOME>/projects/demo-repo',
        worktreePath,
        branchName,
        baseRef: body.baseRef?.trim() || 'origin/staging',
        agentMode: dor.extracted.agentMode,
        dispatchMode,
        createdAt: new Date().toISOString(),
        lastReportedAt: null,
      }
      demoMcpState = {
        ...demoMcpState,
        worktrees: [rec, ...demoMcpState.worktrees.filter((w) => w.taskId !== taskId)],
      }
      const runtimeHints = {
        recommendedPort: 0 as const,
        demoMode: true as const,
        isolatedHomeDir: `${worktreePath}/.tmp-demo-home`,
        envCommandHint: `PORT=0 DEV_ORCHESTRATOR_DEMO_MODE=true DEV_ORCHESTRATOR_HOME="${worktreePath}/.tmp-demo-home"`,
      }
      res.json({
        ...rec,
        reused: false,
        runtimeHints,
        autoDispatchAllowed: dispatchMode === 'auto_safe_ready',
        dor,
        dispatchPrompt: `Thực thi ${taskId} trong worktree cô lập ${worktreePath} (${branchName}) với ${runtimeHints.envCommandHint}`,
      })
      return
    }
    const demoMcpDeleteWtMatch = p.match(/^\/mcp\/worktrees\/([^/]+)$/)
    if (method === 'DELETE' && demoMcpDeleteWtMatch) {
      const taskId = decodeURIComponent(demoMcpDeleteWtMatch[1]!).trim().toUpperCase()
      demoMcpState = {
        ...demoMcpState,
        worktrees: demoMcpState.worktrees.filter((w) => w.taskId !== taskId),
      }
      res.json({
        ok: true,
        taskId,
        repoId: 'be',
        worktreePath: `<USER_HOME>/.dev-orchestrator/worktrees/demo-repo/${taskId}`,
        removed: true,
      })
      return
    }
    const demoMcpReportMatch = p.match(/^\/mcp\/tasks\/([^/]+)\/report$/)
    if (method === 'POST' && demoMcpReportMatch) {
      const taskId = decodeURIComponent(demoMcpReportMatch[1]!).trim().toUpperCase()
      const body = (req.body ?? {}) as {
        commitSha?: string
        prUrl?: string | null
        testsPassed?: number
        testsTotal?: number
        zeroLeakPassed?: boolean
        verificationStatus?: 'PASS' | 'PARTIAL' | 'BLOCKED'
        summary?: string
      }
      assertNoForbiddenAutonomousAction(body.summary ?? '')
      const san = sanitizeCloudPayload(body.summary ?? '', {
        runtimeSecrets: [],
        strictBlockOnResidualSecret: true,
        sheetCells: true,
      })
      const report = {
        id: `rpt-demo-${Date.now().toString(36)}`,
        taskId,
        commitSha: (body.commitSha || 'abc1234').trim(),
        prUrl: body.prUrl ?? null,
        testsPassed: body.testsPassed ?? 0,
        testsTotal: body.testsTotal ?? 0,
        zeroLeakPassed: Boolean(body.zeroLeakPassed),
        verificationStatus: body.verificationStatus ?? 'PASS',
        summary: san.sanitized,
        sheetSyncStatus:
          demoProviderBinding.provider === 'google_workspace' && demoMcpState.autoSyncReportToSheets
            ? ('synced' as const)
            : ('preview_only' as const),
        sheetSyncDetail: 'Demo Mode sanitized report',
        redactedCount: san.redactedCount,
        reportedAt: new Date().toISOString(),
      }
      demoMcpState = {
        ...demoMcpState,
        lastReports: [report, ...demoMcpState.lastReports],
      }
      res.json({ report, syncResponse: null })
      return
    }
    if (method === 'GET' && p === '/mcp/notes/search') {
      const q = (typeof req.query.q === 'string' ? req.query.q : '').trim()
      const safeNotes = demoNotes.filter((n) => {
        if ((n.secretWarnings?.length ?? 0) > 0) return false
        if (n.sensitiveRedacted || (n as { sensitive?: boolean }).sensitive === true) return false
        if (n.kind === 'leader_private') return false
        return true
      })
      const matched = q ? safeNotes.filter((n) => matchSearchDocument(buildNoteSearchDocument(n), q)) : safeNotes
      res.json({
        notes: matched.map((n) => ({
          id: n.id,
          title: n.title,
          body: n.body,
          scope: n.scope,
          kind: n.kind,
          tags: n.tags,
          linkedIssueKey: n.linkedIssueKey,
          updatedAt: n.updatedAt,
        })),
      })
      return
    }
    if (method === 'GET' && p === '/mcp/lessons/pending') {
      res.json({ lessons: demoMcpState.pendingLessons })
      return
    }
    if (method === 'POST' && p === '/mcp/lessons/propose') {
      const body = (req.body ?? {}) as {
        taskId?: string
        title?: string
        body?: string
        tags?: string[]
        verificationStatus?: 'PASS' | 'PARTIAL' | 'BLOCKED'
        testsPassed?: number
        testsTotal?: number
        zeroLeakPassed?: boolean
        commitSha?: string
      }
      if (
        body.verificationStatus !== 'PASS' ||
        !body.zeroLeakPassed ||
        !body.testsTotal ||
        (body.testsPassed ?? 0) < body.testsTotal
      ) {
        res.status(400).json({
          error: 'LESSON_GATE_REJECTED: Chỉ nhận đề xuất khi PASS 100% test & verify:zero-leak.',
          code: 'LESSON_GATE_REJECTED',
          status: 400,
        })
        return
      }
      const lesson = {
        id: `lesson-demo-${Date.now().toString(36)}`,
        taskId: String(body.taskId ?? '').trim().toUpperCase(),
        title: String(body.title ?? '').trim(),
        body: String(body.body ?? '').trim(),
        tags: body.tags ?? ['lesson-learned'],
        verificationStatus: 'PASS' as const,
        testsPassed: body.testsPassed ?? 1,
        testsTotal: body.testsTotal,
        zeroLeakPassed: true as const,
        commitSha: (body.commitSha ?? 'abc1234').trim(),
        proposedAt: new Date().toISOString(),
        status: 'pending' as const,
        approvedNoteId: null,
      }
      demoMcpState = {
        ...demoMcpState,
        pendingLessons: [lesson, ...demoMcpState.pendingLessons],
      }
      res.json(lesson)
      return
    }
    const demoLessonApproveMatch = p.match(/^\/mcp\/lessons\/([^/]+)\/approve$/)
    if (method === 'POST' && demoLessonApproveMatch) {
      const id = decodeURIComponent(demoLessonApproveMatch[1]!)
      const target = demoMcpState.pendingLessons.find((l) => l.id === id)
      if (!target) {
        res.status(404).json({ error: 'Không thấy bài học', status: 404 })
        return
      }
      const nowIso = new Date().toISOString()
      const createdNote: NoteView = {
        id: `note-playbook-${Date.now().toString(36)}`,
        title: target.title,
        body: target.body,
        category: 'tech',
        status: 'todo',
        scope: 'playbook',
        kind: 'note',
        pinned: false,
        linkedIssueKey: target.taskId,
        targetMemberUsername: null,
        tags: target.tags,
        checklist: [],
        trackedSeconds: 0,
        runningSince: null,
        remindAt: null,
        reminderFired: false,
        targetDate: fx.today,
        createdAt: nowIso,
        updatedAt: nowIso,
        completedAt: null,
        loggedToWorklog: false,
        queuedForWorklog: false,
        sortOrder: -demoNotes.length,
        archived: false,
        gitContext: null,
        debugRecipe: null,
        secretWarnings: [],
        sensitiveRedacted: false,
        mdRelativePath: null,
        overdueDays: 0,
        displaySeconds: 0,
        running: false,
      }
      demoNotes = [createdNote, ...demoNotes]
      const updated = { ...target, status: 'approved' as const, approvedNoteId: createdNote.id }
      demoMcpState = {
        ...demoMcpState,
        pendingLessons: demoMcpState.pendingLessons.map((l) => (l.id === id ? updated : l)),
      }
      res.json({ lesson: updated, note: createdNote })
      return
    }
    const demoLessonDismissMatch = p.match(/^\/mcp\/lessons\/([^/]+)\/dismiss$/)
    if (method === 'POST' && demoLessonDismissMatch) {
      const id = decodeURIComponent(demoLessonDismissMatch[1]!)
      const target = demoMcpState.pendingLessons.find((l) => l.id === id)
      if (!target) {
        res.status(404).json({ error: 'Không thấy bài học', status: 404 })
        return
      }
      const updated = { ...target, status: 'dismissed' as const }
      demoMcpState = {
        ...demoMcpState,
        pendingLessons: demoMcpState.pendingLessons.map((l) => (l.id === id ? updated : l)),
      }
      res.json(updated)
      return
    }
    if (method === 'POST' && p === '/mcp/schedules') {
      const body = (req.body ?? {}) as { taskId?: string; scheduledAt?: string }
      const entry = {
        id: `sched-demo-${Date.now().toString(36)}`,
        taskId: String(body.taskId ?? 'ACME-001').trim().toUpperCase(),
        scheduledAt: body.scheduledAt || new Date().toISOString(),
        enabled: true,
        status: 'scheduled' as const,
        missingFields: [],
        lastRunAt: null,
        worktreePath: null,
        branchName: null,
        message: 'Đã lên lịch chuẩn bị.',
        createdAt: new Date().toISOString(),
      }
      demoMcpState = {
        ...demoMcpState,
        schedules: [entry, ...demoMcpState.schedules],
      }
      res.json(entry)
      return
    }
    const demoSchedDeleteMatch = p.match(/^\/mcp\/schedules\/([^/]+)$/)
    if (method === 'DELETE' && demoSchedDeleteMatch) {
      const id = decodeURIComponent(demoSchedDeleteMatch[1]!)
      demoMcpState = {
        ...demoMcpState,
        schedules: demoMcpState.schedules.filter((s) => s.id !== id),
      }
      res.json({ ok: true })
      return
    }
    const demoSchedRunMatch = p.match(/^\/mcp\/schedules\/([^/]+)\/run-now$/)
    if (method === 'POST' && demoSchedRunMatch) {
      const id = decodeURIComponent(demoSchedRunMatch[1]!)
      const target = demoMcpState.schedules.find((s) => s.id === id)
      if (!target) {
        res.status(404).json({ error: 'Không thấy lịch hẹn', status: 404 })
        return
      }
      const row = demoGoogleBacklogRows.find((r) => r.taskId === target.taskId)
      const dor = row
        ? evaluateGoogleTaskDoR({
            taskId: row.taskId,
            title: row.title,
            status: row.status,
            acNotes: row.acNotes,
            dorFields: { agentMode: row.agentMode },
          })
        : null
      const nowIso = new Date().toISOString()
      const updated = dor?.dorPassed
        ? {
            ...target,
            status: 'ready_for_dispatch' as const,
            missingFields: [],
            lastRunAt: nowIso,
            worktreePath: `<USER_HOME>/.dev-orchestrator/worktrees/demo-repo/${target.taskId}`,
            branchName: buildWorktreeBranchName(target.taskId, row?.title || target.taskId),
            message: `Ready for Dispatch (${dor.extracted.agentMode === 'auto-safe' ? 'auto-safe' : 'supervised'})`,
          }
        : {
            ...target,
            status: 'dor_blocked' as const,
            missingFields: dor?.missingFields ?? ['targetFilesOrModules', 'acceptanceCriteriaAndEdgeCases'],
            lastRunAt: nowIso,
            worktreePath: null,
            branchName: null,
            message: `DOR_GATE_FAILED: Thiếu ${(dor?.missingFields ?? []).join(', ')}`,
          }
      demoMcpState = {
        ...demoMcpState,
        schedules: demoMcpState.schedules.map((s) => (s.id === id ? updated : s)),
      }
      res.json(updated)
      return
    }
    if (method === 'GET' && p === '/mcp/client-config-snippet') {
      const entryPath = '<APP_INSTALL_DIR>/resources/mcp/mcp-server.cjs'
      const mcpServersJson = `${JSON.stringify(
        {
          mcpServers: {
            'dev-orchestrator': {
              command: 'node',
              args: [entryPath],
              env: {
                DEV_ORCHESTRATOR_URL: 'http://127.0.0.1:3456',
              },
            },
          },
        },
        null,
        2,
      )}\n`
      res.json({
        entryPath,
        command: 'node',
        args: [entryPath],
        env: { DEV_ORCHESTRATOR_URL: 'http://127.0.0.1:3456' },
        mcpServersJson,
      })
      return
    }

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      res.status(403).json({
        error: 'Chế độ Demo chỉ đọc — không thực hiện ghi dữ liệu thật.',
        code: 'DEMO_MODE_READ_ONLY',
        detail: null,
        status: 403,
      })
      return
    }

    res.status(404).json({
      error: 'API route không có dữ liệu Demo',
      detail: null,
      status: 404,
    })
  }
}
