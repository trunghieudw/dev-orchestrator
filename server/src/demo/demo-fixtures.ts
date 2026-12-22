import { getBuildInfo } from '../utils/build-info'
import {
  buildBottleneckSummary,
  buildMemberCapacities,
  buildRhythmHighlights,
  buildSprintHealth,
  countNeedsLeaderAction,
  evaluateLeaderTaskActionReasons,
} from '../utils/leader-board'
import {
  buildLogworkComplianceMatrix,
  resolveComplianceDateRange,
  type RawComplianceIssue,
  type RawJiraWorklogEntry,
} from '../utils/leader-logwork-compliance'
import { evaluateLeaderCapabilities } from '../utils/leader-permissions'
import { buildLeaderStandupDigest, type LeaderStandupDigestMode } from '../utils/leader-standup-digest'
import type { NoteView } from '../services/notes.service'

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

function toIsoDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function addDays(base: Date, days: number): Date {
  const next = new Date(base)
  next.setDate(next.getDate() + days)
  return next
}

function previousWorkDay(base: Date): string {
  let cursor = addDays(base, -1)
  while (cursor.getDay() === 0 || cursor.getDay() === 6) {
    cursor = addDays(cursor, -1)
  }
  return toIsoDate(cursor)
}

function mondayWeeksAgo(today: Date, weeks: number): Date {
  const day = today.getDay()
  const diffToMonday = day === 0 ? 6 : day - 1
  const thisMonday = addDays(today, -diffToMonday)
  return addDays(thisMonday, -(weeks - 1) * 7)
}

export function buildDemoFixtures(now = new Date(), options?: { runtimeMode?: 'single-server' | 'dev'; appHomeDir?: string }) {
  const today = toIsoDate(now)
  const yesterday = previousWorkDay(now)
  const buildInfo = getBuildInfo()

  const repos = [
    {
      id: 'be',
      name: 'acme-core-api',
      path: 'C:/Workspace/acme-core-api',
      exists: true,
      branch: 'feat/ACME-1042-inventory-receipt',
      dirty: false,
      dirtyFiles: [],
      baseBranch: 'origin/develop',
      behindBaseCount: 0,
      aheadCount: 2,
      hasUpstream: true,
      message: null,
    },
    {
      id: 'admin',
      name: 'acme-admin-web',
      path: 'C:/Workspace/acme-admin-web',
      exists: true,
      branch: 'feat/ACME-1042-receipt-modal',
      dirty: false,
      dirtyFiles: [],
      baseBranch: 'origin/staging',
      behindBaseCount: 0,
      aheadCount: 1,
      hasUpstream: true,
      message: null,
    },
  ]

  const setupStatus = {
    needsOnboarding: false,
    onboardingCompleted: true,
    hasJiraPat: true,
    maskedJiraPat: '••••8842',
    hasConfluencePat: true,
    maskedConfluencePat: '••••3910',
    allowSelfSignedSsl: true,
    jiraBaseUrl: 'https://jira.acme.local',
    confluenceBaseUrl: 'https://confluence.acme.local',
    aiTasksRoot: 'C:/Workspace/.ai/tasks',
    defaultBaseBranch: 'origin/staging',
    repos: [
      {
        id: 'be',
        name: 'acme-core-api',
        path: 'C:/Workspace/acme-core-api',
        matchKeywords: ['[BE]', '[DEV][BE]', '[FS]'],
        baseBranch: 'origin/develop',
        runtime: {
          role: 'backend' as const,
          buildCmd: 'npm run build',
          testCmd: 'npm test',
          startCmd: 'npm run dev',
          healthUrl: 'http://127.0.0.1:3456/api/health',
          readyTimeoutSec: 30,
        },
      },
      {
        id: 'admin',
        name: 'acme-admin-web',
        path: 'C:/Workspace/acme-admin-web',
        matchKeywords: ['[FE]', '[DEV][FE]', '[FS]'],
        runtime: {
          role: 'frontend' as const,
          buildCmd: 'npm run build',
          testCmd: 'npm test',
          startCmd: 'npm run dev',
          healthUrl: 'http://127.0.0.1:5173',
          readyTimeoutSec: 30,
        },
      },
    ],
  }

  const storageGuard = {
    ok: true,
    supportedVersion: 1,
    conflicts: [],
  }

  const versionFloor = {
    status: 'ok' as const,
    currentVersion: buildInfo.version,
    minSupportedVersion: '1.0.0',
    minAutoUpdateVersion: '1.0.0',
    enforcedAt: '2026-12-03',
    reason: 'Chuẩn dữ liệu v1.0.0.',
    downloadUrl: 'https://github.com/trunghieudw/dev-orchestrator/releases/latest',
  }

  const health = {
    jira: {
      ok: true,
      displayName: 'Alexandre Le',
      name: 'alexandre.le',
      emailAddress: 'alexandre.le@acme.local',
      message: null,
    },
    confluence: {
      ok: true,
      displayName: 'Alexandre Le',
      username: 'alexandre.le',
      message: null,
    },
    aiTasksRoot: { ok: true, path: 'C:/Workspace/.ai/tasks', message: null },
    repos,
    storageGuard,
    versionFloor,
    activeSubmissions: 0,
  }

  const about = {
    app: buildInfo.app,
    version: buildInfo.version,
    author: buildInfo.author,
    handle: buildInfo.handle,
    repositoryUrl: buildInfo.repositoryUrl,
    commitSha: buildInfo.commitSha,
    builtAt: buildInfo.builtAt,
    channel: buildInfo.channel,
    runtimeMode: options?.runtimeMode ?? 'single-server',
    nodeVersion: process.version,
    appHomeDir: options?.appHomeDir ?? 'C:/Workspace/.dev-orchestrator-demo',
    storageGuard,
    versionFloor,
  }

  // Build 52-week realistic Activity Heatmap
  const startDate = mondayWeeksAgo(now, 52)
  const days: Array<{
    date: string
    worklogSeconds: number
    commitCount: number
    commitByRepo: Record<string, number>
    noteCount: number
    isWorkDay: boolean
    isSkipDate: boolean
  }> = []

  let cursor = new Date(startDate)
  let index = 0
  let totalWorklogSeconds = 0
  let totalCommits = 0
  let totalNotes = 0
  const recentStreakDates = new Set<string>()
  for (let s = 1; s <= 16; s += 1) {
    const d = addDays(now, -s)
    if (d.getDay() !== 0 && d.getDay() !== 6 && recentStreakDates.size < 12) {
      recentStreakDates.add(toIsoDate(d))
    }
  }

  while (cursor <= now) {
    const iso = toIsoDate(cursor)
    const dow = cursor.getDay()
    const isWorkDay = dow !== 0 && dow !== 6
    let worklogSeconds = 0
    let beCommits = 0
    let adminCommits = 0
    let noteCount = 0

    if (iso === today) {
      worklogSeconds = 27000 // 7.5h
      beCommits = 3
      adminCommits = 2
      noteCount = 3
    } else if (recentStreakDates.has(iso)) {
      worklogSeconds = 32400 // 9h streak
      beCommits = 2 + (index % 4)
      adminCommits = 1 + ((index + 1) % 3)
      noteCount = 1 + (index % 3)
    } else if (isWorkDay) {
      const seed = (index * 17 + cursor.getDate() * 7 + cursor.getMonth() * 13) % 10
      if (seed >= 2) {
        worklogSeconds = seed >= 6 ? 32400 : seed >= 4 ? 25200 : 14400
        beCommits = (seed % 5) + 1
        adminCommits = seed % 3
        noteCount = seed % 4
      }
    } else if (index % 19 === 0) {
      // Occasional weekend commit
      beCommits = 1
      noteCount = 1
    }

    const commitCount = beCommits + adminCommits
    totalWorklogSeconds += worklogSeconds
    totalCommits += commitCount
    totalNotes += noteCount

    days.push({
      date: iso,
      worklogSeconds,
      commitCount,
      commitByRepo: { be: beCommits, admin: adminCommits },
      noteCount,
      isWorkDay,
      isSkipDate: false,
    })

    cursor = addDays(cursor, 1)
    index += 1
  }

  const activityReport = {
    from: toIsoDate(startDate),
    to: today,
    today,
    dailyTargetHours: 9,
    targetSeconds: 32400,
    jiraOk: true,
    jiraError: null,
    days,
    summary: {
      totalWorklogSeconds,
      totalCommits,
      totalNotes,
      mostActiveMonth: {
        month: today.slice(0, 7),
        worklogSeconds: 18 * 32400,
        workDaysMet: 18,
        commits: 74,
      },
      mostActiveCommitDay: {
        date: yesterday,
        commitCount: 11,
      },
      longestStreakDays: 18,
      currentStreakDays: 12,
    },
    todayBreakdown: {
      totalLoggedSeconds: 27000,
      unloggedNoteSeconds: 1840,
      segments: [
        { id: 'be', label: 'acme-core-api', seconds: 14400, percent: 53, color: '#18181B' },
        { id: 'admin', label: 'acme-admin-web', seconds: 9000, percent: 33, color: '#1D8BF1' },
        { id: 'notes', label: 'Dev Notes', seconds: 3600, percent: 14, color: '#A1A1AA' },
      ],
    },
    todayCommits: {
      total: 5,
      byRepo: { be: 3, admin: 2 },
    },
    repos,
  }

  const activeIssues = [
    {
      key: 'ACME-1042',
      summary: '[DEV][BE] Implement Inventory Receipt Batch API & Idempotency',
      status: 'In Progress',
      statusCategory: 'indeterminate',
      issueType: 'Story',
      subtask: false,
      priority: 'High',
      parentKey: 'ACME-1040',
      parentSummary: '[EPIC] Warehouse Inventory Inbound v2',
      estimate: '8h',
      updated: `${today}T09:40:00.000+0700`,
      components: ['Inventory', 'API'],
      url: 'https://jira.acme.local/browse/ACME-1042',
    },
    {
      key: 'ACME-1048',
      summary: '[BUG][FE] Fix warehouse stock rounding on export modal',
      status: 'Open',
      statusCategory: 'new',
      issueType: 'Bug',
      subtask: false,
      priority: 'Highest',
      parentKey: 'ACME-1040',
      parentSummary: '[EPIC] Warehouse Inventory Inbound v2',
      estimate: '4h',
      updated: `${today}T08:15:00.000+0700`,
      components: ['Admin Web'],
      url: 'https://jira.acme.local/browse/ACME-1048',
    },
    {
      key: 'ACME-1051',
      summary: '[DEV][FE] Add receipt approval drawer & batch filters',
      status: 'In Progress',
      statusCategory: 'indeterminate',
      issueType: 'Sub-task',
      subtask: true,
      priority: 'Medium',
      parentKey: 'ACME-1042',
      parentSummary: '[DEV][BE] Implement Inventory Receipt Batch API & Idempotency',
      estimate: '6h',
      updated: `${yesterday}T17:10:00.000+0700`,
      components: ['Admin Web'],
      url: 'https://jira.acme.local/browse/ACME-1051',
    },
    {
      key: 'ACME-1054',
      summary: '[DEV][BE] Add optimistic concurrency check on stock adjustment',
      status: 'To Do',
      statusCategory: 'new',
      issueType: 'Story',
      subtask: false,
      priority: 'Medium',
      parentKey: 'ACME-1040',
      parentSummary: '[EPIC] Warehouse Inventory Inbound v2',
      estimate: '4h',
      updated: `${yesterday}T14:20:00.000+0700`,
      components: ['Inventory'],
      url: 'https://jira.acme.local/browse/ACME-1054',
    },
    {
      key: 'ACME-1057',
      summary: '[DEV][BE] Export inventory audit CSV endpoint',
      status: 'In Review',
      statusCategory: 'indeterminate',
      issueType: 'Task',
      subtask: false,
      priority: 'Low',
      parentKey: 'ACME-1040',
      parentSummary: '[EPIC] Warehouse Inventory Inbound v2',
      estimate: '3h',
      updated: `${yesterday}T11:05:00.000+0700`,
      components: ['Reporting'],
      url: 'https://jira.acme.local/browse/ACME-1057',
    },
  ]

  const doneAuditItems = [
    {
      key: 'ACME-1039',
      summary: '[DEV][BE] Warehouse zone capacity validation endpoint',
      statusName: 'Done',
      statusCategory: 'done' as const,
      issueType: 'Story',
      updated: `${yesterday}T17:35:00.000+0700`,
      url: 'https://jira.acme.local/browse/ACME-1039',
      parentKey: 'ACME-1040',
      parentSummary: '[EPIC] Warehouse Inventory Inbound v2',
      assigneeDisplayName: 'Alexandre Le',
      timeSpentSeconds: 6 * 3600,
      originalEstimateSeconds: 6 * 3600,
      estimateLabel: '6h',
      checks: {
        staging: { state: 'pass' as const, label: 'Staging', detail: 'Merged into origin/staging (2 commits)' },
        logwork: { state: 'pass' as const, label: 'Logwork', detail: '6h / 6h logged' },
        qa: { state: 'pass' as const, label: 'QA', detail: 'Handoff comment posted' },
        apiTest: { state: 'pass' as const, label: 'API Test', detail: '3/3 endpoints 200 OK' },
      },
    },
    {
      key: 'ACME-1035',
      summary: '[DEV][FE] Supplier lot selector autocomplete',
      statusName: 'Done',
      statusCategory: 'done' as const,
      issueType: 'Sub-task',
      updated: `${yesterday}T15:10:00.000+0700`,
      url: 'https://jira.acme.local/browse/ACME-1035',
      parentKey: 'ACME-1034',
      parentSummary: '[EPIC] Supplier Lot Traceability',
      assigneeDisplayName: 'Alexandre Le',
      timeSpentSeconds: 4 * 3600,
      originalEstimateSeconds: 4 * 3600,
      estimateLabel: '4h',
      checks: {
        staging: { state: 'pass' as const, label: 'Staging', detail: 'Merged into origin/staging' },
        logwork: { state: 'pass' as const, label: 'Logwork', detail: '4h / 4h logged' },
        qa: { state: 'pass' as const, label: 'QA', detail: 'Handoff comment posted' },
        apiTest: { state: 'na' as const, label: 'API Test', detail: 'Frontend-only task' },
      },
    },
    {
      key: 'ACME-1031',
      summary: '[DEV][BE] Stock transfer rollback transactional guard',
      statusName: 'Done',
      statusCategory: 'done' as const,
      issueType: 'Story',
      updated: `${toIsoDate(addDays(now, -2))}T16:40:00.000+0700`,
      url: 'https://jira.acme.local/browse/ACME-1031',
      parentKey: 'ACME-1030',
      parentSummary: '[EPIC] Stock Transfer Reliability',
      assigneeDisplayName: 'Alexandre Le',
      timeSpentSeconds: 5 * 3600,
      originalEstimateSeconds: 5 * 3600,
      estimateLabel: '5h',
      checks: {
        staging: { state: 'pass' as const, label: 'Staging', detail: 'Merged into origin/staging' },
        logwork: { state: 'pass' as const, label: 'Logwork', detail: '5h logged' },
        qa: { state: 'pass' as const, label: 'QA', detail: 'Handoff comment posted' },
        apiTest: { state: 'pass' as const, label: 'API Test', detail: '2/2 endpoints 200 OK' },
      },
    },
    {
      key: 'ACME-1028',
      summary: '[BUG][BE] Fix duplicate barcode scan on rapid receipt submit',
      statusName: 'Done',
      statusCategory: 'done' as const,
      issueType: 'Bug',
      updated: `${toIsoDate(addDays(now, -3))}T17:00:00.000+0700`,
      url: 'https://jira.acme.local/browse/ACME-1028',
      parentKey: 'ACME-1030',
      parentSummary: '[EPIC] Stock Transfer Reliability',
      assigneeDisplayName: 'Alexandre Le',
      timeSpentSeconds: 3 * 3600,
      originalEstimateSeconds: 3 * 3600,
      estimateLabel: '3h',
      checks: {
        staging: { state: 'pass' as const, label: 'Staging', detail: 'Merged into origin/staging' },
        logwork: { state: 'pass' as const, label: 'Logwork', detail: '3h logged' },
        qa: { state: 'pass' as const, label: 'QA', detail: 'Handoff comment posted' },
        apiTest: { state: 'pass' as const, label: 'API Test', detail: '1/1 endpoint 200 OK' },
      },
    },
    {
      key: 'ACME-1024',
      summary: '[DEV][BE] Inventory snapshot archival job optimization',
      statusName: 'Done',
      statusCategory: 'done' as const,
      issueType: 'Task',
      updated: `${toIsoDate(addDays(now, -4))}T14:50:00.000+0700`,
      url: 'https://jira.acme.local/browse/ACME-1024',
      parentKey: null,
      parentSummary: null,
      assigneeDisplayName: 'Alexandre Le',
      timeSpentSeconds: 4 * 3600,
      originalEstimateSeconds: 4 * 3600,
      estimateLabel: '4h',
      checks: {
        staging: { state: 'pass' as const, label: 'Staging', detail: 'Merged into origin/staging' },
        logwork: { state: 'pass' as const, label: 'Logwork', detail: '4h logged' },
        qa: { state: 'warn' as const, label: 'QA', detail: 'No handoff comment yet' },
        apiTest: { state: 'na' as const, label: 'API Test', detail: 'Background job' },
      },
    },
  ]

  const apiEnvironments = [
    {
      id: 'local',
      name: 'Local BE',
      kind: 'local',
      baseUrl: 'https://localhost:44300',
      swaggerUrl: 'https://localhost:44300/swagger/v1/swagger.json',
      loginUrl: 'https://localhost:44300/connect/token',
      loginMethod: 'POST',
      loginContentType: 'application/x-www-form-urlencoded',
      loginBodyTemplate: 'grant_type=password&client_id=Acme_App&username=alexandre.le&password=demo',
      tokenPath: 'access_token, accessToken, data.accessToken',
      accessToken: 'demo_jwt_token_acme_1042',
      variables: { receiptId: 'rcp-1042-001' },
      authMode: 'credentials',
      refreshToken: '',
      refreshBodyTemplate: '{"refreshToken":"{{refreshToken}}"}',
      refreshTokenPath: 'refreshToken, data.refreshToken, refresh_token',
      autoRefresh: false,
      consoleCopySnippet: '',
    },
    {
      id: 'staging',
      name: 'Staging',
      kind: 'staging',
      baseUrl: 'https://staging-api.acme.local',
      swaggerUrl: 'https://staging-api.acme.local/swagger/v1/swagger.json',
      loginUrl: 'https://staging-api.acme.local/api/auth/refresh',
      loginMethod: 'POST',
      loginContentType: 'application/json',
      loginBodyTemplate: '',
      tokenPath: 'accessToken, data.accessToken, access_token',
      accessToken: '',
      variables: { receiptId: 'rcp-1042-001' },
      authMode: 'refresh_token',
      refreshToken: '',
      refreshBodyTemplate: '{"refreshToken":"{{refreshToken}}"}',
      refreshTokenPath: 'refreshToken, data.refreshToken, refresh_token',
      autoRefresh: true,
      consoleCopySnippet: '',
    },
  ]

  const acme1042Suite = {
    taskKey: 'ACME-1042',
    updatedAt: `${today}T10:12:00.000Z`,
    postmanUrl: '',
    exportedCollectionPath: 'C:/Workspace/.ai/tasks/ACME-1040/api-tests/ACME-1042.postman_collection.json',
    cases: [
      {
        id: 'acme-1042-post-receipt',
        name: 'Create Inventory Receipt Batch',
        method: 'POST',
        url: '{{baseUrl}}/api/v1/inventory/receipts',
        headers: [
          { key: 'Authorization', value: 'Bearer {{accessToken}}', enabled: true },
          { key: 'Content-Type', value: 'application/json', enabled: true },
          { key: 'X-Idempotency-Key', value: 'rcp-batch-20261203-01', enabled: true },
        ],
        queryParams: [],
        body: JSON.stringify(
          {
            warehouseCode: 'WH-MAIN',
            referenceCode: 'PO-2026-884',
            items: [
              { sku: 'ALU-4020', quantity: 120, unit: 'pcs', lotNo: 'LOT-A12' },
              { sku: 'STL-1080', quantity: 45, unit: 'kg', lotNo: 'LOT-B09' },
            ],
          },
          null,
          2,
        ),
        source: 'swagger',
        matchedFromFile: 'src/Acme.Inventory.HttpApi/Controllers/InventoryReceiptController.cs',
        lastRun: {
          executedAt: `${today}T10:11:45.000Z`,
          environmentId: 'local',
          environmentName: 'Local BE',
          method: 'POST',
          resolvedUrl: 'https://localhost:44300/api/v1/inventory/receipts',
          status: 200,
          statusText: 'OK',
          ok: true,
          durationMs: 84,
          responseHeaders: {
            'content-type': 'application/json; charset=utf-8',
            'x-request-id': 'req_9f4a21c8e3',
            'cache-control': 'no-store',
          },
          responseBody: JSON.stringify(
            {
              id: 'rcp-1042-001',
              receiptNo: 'RCP-2026-1042',
              warehouseCode: 'WH-MAIN',
              status: 'PendingApproval',
              itemCount: 2,
              totalUnits: 165,
              idempotentReplay: false,
              createdBy: 'alexandre.le',
            },
            null,
            2,
          ),
        },
      },
      {
        id: 'acme-1042-get-receipt',
        name: 'Get Receipt Detail by ID',
        method: 'GET',
        url: '{{baseUrl}}/api/v1/inventory/receipts/{{receiptId}}',
        headers: [
          { key: 'Authorization', value: 'Bearer {{accessToken}}', enabled: true },
          { key: 'Accept', value: 'application/json', enabled: true },
        ],
        queryParams: [{ key: 'includeLines', value: 'true', enabled: true }],
        body: '',
        source: 'swagger',
        matchedFromFile: 'src/Acme.Inventory.HttpApi/Controllers/InventoryReceiptController.cs',
        lastRun: {
          executedAt: `${today}T10:11:52.000Z`,
          environmentId: 'local',
          environmentName: 'Local BE',
          method: 'GET',
          resolvedUrl: 'https://localhost:44300/api/v1/inventory/receipts/rcp-1042-001?includeLines=true',
          status: 200,
          statusText: 'OK',
          ok: true,
          durationMs: 41,
          responseHeaders: { 'content-type': 'application/json; charset=utf-8' },
          responseBody: JSON.stringify({ id: 'rcp-1042-001', receiptNo: 'RCP-2026-1042', status: 'PendingApproval' }, null, 2),
        },
      },
      {
        id: 'acme-1042-approve-receipt',
        name: 'Approve Inventory Receipt',
        method: 'PUT',
        url: '{{baseUrl}}/api/v1/inventory/receipts/{{receiptId}}/approve',
        headers: [
          { key: 'Authorization', value: 'Bearer {{accessToken}}', enabled: true },
          { key: 'Content-Type', value: 'application/json', enabled: true },
        ],
        queryParams: [],
        body: JSON.stringify({ comment: 'Verified batch lot weights' }, null, 2),
        source: 'swagger',
        matchedFromFile: 'src/Acme.Inventory.HttpApi/Controllers/InventoryReceiptController.cs',
        lastRun: {
          executedAt: `${today}T10:12:00.000Z`,
          environmentId: 'local',
          environmentName: 'Local BE',
          method: 'PUT',
          resolvedUrl: 'https://localhost:44300/api/v1/inventory/receipts/rcp-1042-001/approve',
          status: 200,
          statusText: 'OK',
          ok: true,
          durationMs: 63,
          responseHeaders: { 'content-type': 'application/json; charset=utf-8' },
          responseBody: JSON.stringify({ id: 'rcp-1042-001', status: 'Approved', approvedAt: `${today}T10:12:00Z` }, null, 2),
        },
      },
    ],
  }

  const runningSinceMs = now.getTime() - (14 * 60 + 28) * 1000
  const notes: NoteView[] = [
    {
      id: 'note-demo-1',
      title: 'Kiểm tra công thức làm tròn tồn kho khi tách lô #ACME-1048',
      body: 'Đối chiếu 3 số lẻ thập phân giữa BE decimal(18,4) và input FE.',
      category: 'urgent',
      status: 'in_progress',
      scope: 'task',
      kind: 'note',
      pinned: true,
      linkedIssueKey: 'ACME-1048',
      targetMemberUsername: null,
      tags: ['rounding', 'inventory'],
      checklist: [
        { id: 'chk-1', text: 'Reproduce trên đơn tách lô 1.333 kg', done: true },
        { id: 'chk-2', text: 'Thêm unit test rounding edge case', done: false },
      ],
      trackedSeconds: 1840,
      runningSince: runningSinceMs,
      remindAt: null,
      reminderFired: false,
      targetDate: today,
      createdAt: `${today}T08:30:00.000Z`,
      updatedAt: `${today}T08:45:00.000Z`,
      completedAt: null,
      loggedToWorklog: false,
      queuedForWorklog: false,
      sortOrder: 0,
      archived: false,
      gitContext: {
        branch: 'fix/ACME-1048-decimal-precision',
        repoName: 'acme-backend-api',
        dirtyFiles: ['src/Inventory/BatchSplitService.cs'],
      },
      debugRecipe: null,
      secretWarnings: [],
      sensitiveRedacted: false,
      mdRelativePath: 'tasks/ACME-1048/kiem-tra-cong-thuc-lam-tron--e-demo-1.md',
      overdueDays: 0,
      displaySeconds: 1840 + 14 * 60 + 28,
      running: true,
    },
    {
      id: 'note-demo-2',
      title: 'Chốt idempotency key header cho batch receipt API #ACME-1042',
      body: 'Đã test replay 2 lần không tạo trùng phiếu inventory receipt.',
      category: 'todo',
      status: 'todo',
      scope: 'task',
      kind: 'note',
      pinned: true,
      linkedIssueKey: 'ACME-1042',
      targetMemberUsername: null,
      tags: ['idempotency', 'api'],
      checklist: [
        { id: 'chk-3', text: 'Thêm X-Idempotency-Key vào Swagger doc', done: true },
        { id: 'chk-4', text: 'Export Postman v2.1 cho QA', done: true },
      ],
      trackedSeconds: 900,
      runningSince: null,
      remindAt: null,
      reminderFired: false,
      targetDate: today,
      createdAt: `${today}T09:05:00.000Z`,
      updatedAt: `${today}T09:15:00.000Z`,
      completedAt: null,
      loggedToWorklog: false,
      queuedForWorklog: true,
      sortOrder: 1,
      archived: false,
      gitContext: null,
      debugRecipe: null,
      secretWarnings: [],
      sensitiveRedacted: false,
      mdRelativePath: 'tasks/ACME-1042/chot-idempotency-key-header--e-demo-2.md',
      overdueDays: 0,
      displaySeconds: 900,
      running: false,
    },
    {
      id: 'note-demo-3',
      title: 'Chờ QA confirm mẫu biên bản xuất kho nhiều đơn vị tính',
      body: 'Đã gửi 2 mẫu PDF đối chiếu cho QA Team kiểm tra layout.',
      category: 'waiting',
      status: 'todo',
      scope: 'daybook',
      kind: 'note',
      pinned: false,
      linkedIssueKey: 'ACME-1048',
      targetMemberUsername: null,
      tags: ['qa', 'report'],
      checklist: [],
      trackedSeconds: 0,
      runningSince: null,
      remindAt: null,
      reminderFired: false,
      targetDate: today,
      createdAt: `${yesterday}T16:10:00.000Z`,
      updatedAt: `${yesterday}T16:10:00.000Z`,
      completedAt: null,
      loggedToWorklog: false,
      queuedForWorklog: false,
      sortOrder: 2,
      archived: false,
      gitContext: null,
      debugRecipe: null,
      secretWarnings: [],
      sensitiveRedacted: false,
      mdRelativePath: 'daybook/cho-qa-confirm-mau-bien-ban--e-demo-3.md',
      overdueDays: 1,
      displaySeconds: 0,
      running: false,
    },
    {
      id: 'note-demo-4',
      title: 'Tối ưu index idx_receipt_warehouse_date trên staging',
      body: 'EXPLAIN ANALYZE giảm chi phí scan từ 420ms xuống 18ms sau khi thêm composite index `(warehouse_id, receipt_date)`.',
      category: 'tech',
      status: 'done',
      scope: 'playbook',
      kind: 'note',
      pinned: false,
      linkedIssueKey: 'ACME-1039',
      targetMemberUsername: null,
      tags: ['sql', 'postgres', 'tuning'],
      checklist: [],
      trackedSeconds: 1800,
      runningSince: null,
      remindAt: null,
      reminderFired: false,
      targetDate: yesterday,
      createdAt: `${yesterday}T10:00:00.000Z`,
      updatedAt: `${yesterday}T15:30:00.000Z`,
      completedAt: `${yesterday}T15:30:00.000Z`,
      loggedToWorklog: true,
      queuedForWorklog: false,
      sortOrder: 3,
      archived: false,
      gitContext: null,
      debugRecipe: null,
      secretWarnings: [],
      sensitiveRedacted: false,
      mdRelativePath: 'playbook/toi-uu-index-staging--e-demo-4.md',
      overdueDays: 0,
      displaySeconds: 1800,
      running: false,
    },
    {
      id: 'note-demo-5',
      title: 'Breadcrumb: Đang xong filter kho, còn validate khoảng ngày',
      body: '**Tạm cất WIP lúc 17:20**\n- **acme-admin-web**: `feat/ACME-1051-approval-drawer` (3 file stash)\n  - `src/screens/InventoryFilterBar.tsx`\n  - `src/utils/dateRange.ts`',
      category: 'todo',
      status: 'in_progress',
      scope: 'task',
      kind: 'breadcrumb',
      pinned: true,
      linkedIssueKey: 'ACME-1051',
      targetMemberUsername: null,
      tags: ['wip', 'breadcrumb'],
      checklist: [{ id: 'chk-5', text: 'Kiểm tra edge-case endDate < startDate', done: false }],
      trackedSeconds: 600,
      runningSince: null,
      remindAt: null,
      reminderFired: false,
      targetDate: today,
      createdAt: `${yesterday}T17:20:00.000Z`,
      updatedAt: `${yesterday}T17:20:00.000Z`,
      completedAt: null,
      loggedToWorklog: false,
      queuedForWorklog: false,
      sortOrder: 4,
      archived: false,
      gitContext: {
        branch: 'feat/ACME-1051-approval-drawer',
        repoName: 'acme-admin-web',
        dirtyFiles: ['src/screens/InventoryFilterBar.tsx', 'src/utils/dateRange.ts'],
      },
      debugRecipe: null,
      secretWarnings: [],
      sensitiveRedacted: false,
      mdRelativePath: 'tasks/ACME-1051/breadcrumb-filter-kho--e-demo-5.md',
      overdueDays: 0,
      displaySeconds: 600,
      running: false,
    },
    {
      id: 'note-demo-6',
      title: 'POST /api/v1/inventory/batch-receipt — Idempotency 200 OK',
      body: '**Endpoint:** `POST https://localhost:44300/api/v1/inventory/batch-receipt` · HTTP 200 (84ms)\n### Headers\n- `Authorization: Bearer {{accessToken}}`\n- `X-Idempotency-Key: demo-key-1042`',
      category: 'tech',
      status: 'todo',
      scope: 'playbook',
      kind: 'debug_recipe',
      pinned: false,
      linkedIssueKey: 'ACME-1042',
      targetMemberUsername: null,
      tags: ['api', 'recipe'],
      checklist: [],
      trackedSeconds: 0,
      runningSince: null,
      remindAt: null,
      reminderFired: false,
      targetDate: today,
      createdAt: `${today}T09:20:00.000Z`,
      updatedAt: `${today}T09:20:00.000Z`,
      completedAt: null,
      loggedToWorklog: false,
      queuedForWorklog: false,
      sortOrder: 5,
      archived: false,
      gitContext: null,
      debugRecipe: {
        method: 'POST',
        url: 'https://localhost:44300/api/v1/inventory/batch-receipt',
        environmentName: 'Local BE',
        status: 200,
        durationMs: 84,
        requestSummary: '{\n  "warehouseCode": "WH-01",\n  "items": [{ "sku": "SKU-901", "qty": 12 }]\n}',
        responseSnippet: '{\n  "receiptNo": "RC-2026-0091",\n  "itemCount": 1\n}',
      },
      secretWarnings: [],
      sensitiveRedacted: true,
      mdRelativePath: 'playbook/post-batch-receipt-recipe--e-demo-6.md',
      overdueDays: 0,
      displaySeconds: 0,
      running: false,
    },
    {
      id: 'note-demo-7',
      title: 'Lưu ý điều phối: Minh đang xử lý hotfix tồn kho trước khi nhận task mới',
      body: 'Ưu tiên giải phóng PR ACME-1048 xong trước 16h rồi mới giao thêm task UI.',
      category: 'todo',
      status: 'todo',
      scope: 'daybook',
      kind: 'leader_private',
      pinned: false,
      linkedIssueKey: 'ACME-1048',
      targetMemberUsername: 'minh.nguyen',
      tags: ['leader', 'dispatch'],
      checklist: [],
      trackedSeconds: 0,
      runningSince: null,
      remindAt: null,
      reminderFired: false,
      targetDate: today,
      createdAt: `${today}T09:30:00.000Z`,
      updatedAt: `${today}T09:30:00.000Z`,
      completedAt: null,
      loggedToWorklog: false,
      queuedForWorklog: false,
      sortOrder: 6,
      archived: false,
      gitContext: null,
      debugRecipe: null,
      secretWarnings: [],
      sensitiveRedacted: false,
      mdRelativePath: 'daybook/luu-y-dieu-phoi-minh--e-demo-7.md',
      overdueDays: 0,
      displaySeconds: 0,
      running: false,
    },
  ]

  const dailyReport = {
    reportDate: today,
    previousDate: yesterday,
    config: {
      reporterPrefix: 'Alexandre',
      teamName: 'DEV',
      moduleName: 'Warehouse Inventory',
      confluenceReportUrl: 'https://confluence.acme.local/spaces/ENG/pages/104200/Daily-Standup',
      includeCommitBullets: true,
    },
    yesterdayItems: [
      {
        issueKey: 'ACME-1042',
        summary: '[DEV][BE] Implement Inventory Receipt Batch API & Idempotency',
        statusName: 'In Progress',
        statusCategory: 'indeterminate',
        issueType: 'Story',
        priority: 'High',
        jiraUrl: 'https://jira.acme.local/browse/ACME-1042',
        sources: ['git_commit', 'worklog'],
        commitCount: 3,
        commits: [
          { repo: 'acme-core-api', hash: 'a19f4c2', subject: '[ACME-1042] - Add batch receipt endpoint & DTO validation' },
          { repo: 'acme-core-api', hash: 'c72b810', subject: '[ACME-1042] - Enforce X-Idempotency-Key uniqueness' },
          { repo: 'acme-admin-web', hash: 'e41d905', subject: '[ACME-1042] - Wire batch receipt API client' },
        ],
        worklogSeconds: 5 * 3600,
        defaultIncluded: true,
      },
      {
        issueKey: 'ACME-1039',
        summary: '[DEV][BE] Warehouse zone capacity validation endpoint',
        statusName: 'Done',
        statusCategory: 'done',
        issueType: 'Story',
        priority: 'Medium',
        jiraUrl: 'https://jira.acme.local/browse/ACME-1039',
        sources: ['jira_done', 'git_commit'],
        commitCount: 2,
        commits: [
          { repo: 'acme-core-api', hash: 'f30e112', subject: '[ACME-1039] - Validate zone max pallet capacity' },
          { repo: 'acme-core-api', hash: '991ab04', subject: '[ACME-1039] - Add integration tests for zone check' },
        ],
        worklogSeconds: 3 * 3600,
        defaultIncluded: true,
      },
      {
        issueKey: 'ACME-1035',
        summary: '[DEV][FE] Supplier lot selector autocomplete',
        statusName: 'Done',
        statusCategory: 'done',
        issueType: 'Sub-task',
        priority: 'Medium',
        jiraUrl: 'https://jira.acme.local/browse/ACME-1035',
        sources: ['jira_done'],
        commitCount: 1,
        commits: [{ repo: 'acme-admin-web', hash: '71bc320', subject: '[ACME-1035] - Add debounced supplier lot picker' }],
        worklogSeconds: 3600,
        defaultIncluded: true,
      },
    ],
    yesterdayNotes: [notes[3]],
    triage: {
      inProgress: [
        {
          issueKey: 'ACME-1042',
          summary: '[DEV][BE] Implement Inventory Receipt Batch API & Idempotency',
          statusName: 'In Progress',
          statusCategory: 'indeterminate',
          issueType: 'Story',
          priority: 'High',
          parentKey: 'ACME-1040',
          parentSummary: '[EPIC] Warehouse Inventory Inbound v2',
          originalEstimateSeconds: 8 * 3600,
          remainingEstimateSeconds: 3 * 3600,
          inActiveSprint: true,
          jiraUrl: 'https://jira.acme.local/browse/ACME-1042',
          defaultSelectedForToday: true,
        },
        {
          issueKey: 'ACME-1051',
          summary: '[DEV][FE] Add receipt approval drawer & batch filters',
          statusName: 'In Progress',
          statusCategory: 'indeterminate',
          issueType: 'Sub-task',
          priority: 'Medium',
          parentKey: 'ACME-1042',
          parentSummary: '[DEV][BE] Implement Inventory Receipt Batch API & Idempotency',
          originalEstimateSeconds: 6 * 3600,
          remainingEstimateSeconds: 4 * 3600,
          inActiveSprint: true,
          jiraUrl: 'https://jira.acme.local/browse/ACME-1051',
          defaultSelectedForToday: true,
        },
      ],
      bugsAndReopen: [
        {
          issueKey: 'ACME-1048',
          summary: '[BUG][FE] Fix warehouse stock rounding on export modal',
          statusName: 'Open',
          statusCategory: 'new',
          issueType: 'Bug',
          priority: 'Highest',
          parentKey: 'ACME-1040',
          parentSummary: '[EPIC] Warehouse Inventory Inbound v2',
          originalEstimateSeconds: 4 * 3600,
          remainingEstimateSeconds: 4 * 3600,
          inActiveSprint: true,
          jiraUrl: 'https://jira.acme.local/browse/ACME-1048',
          defaultSelectedForToday: false,
        },
      ],
      todoSprint: [
        {
          issueKey: 'ACME-1054',
          summary: '[DEV][BE] Add optimistic concurrency check on stock adjustment',
          statusName: 'To Do',
          statusCategory: 'new',
          issueType: 'Story',
          priority: 'Medium',
          parentKey: 'ACME-1040',
          parentSummary: '[EPIC] Warehouse Inventory Inbound v2',
          originalEstimateSeconds: 4 * 3600,
          remainingEstimateSeconds: 4 * 3600,
          inActiveSprint: true,
          jiraUrl: 'https://jira.acme.local/browse/ACME-1054',
          defaultSelectedForToday: false,
        },
        {
          issueKey: 'ACME-1057',
          summary: '[DEV][BE] Export inventory audit CSV endpoint',
          statusName: 'Code Review',
          statusCategory: 'indeterminate',
          issueType: 'Task',
          priority: 'Low',
          parentKey: 'ACME-1040',
          parentSummary: '[EPIC] Warehouse Inventory Inbound v2',
          originalEstimateSeconds: 3 * 3600,
          remainingEstimateSeconds: 1800,
          inActiveSprint: true,
          jiraUrl: 'https://jira.acme.local/browse/ACME-1057',
          defaultSelectedForToday: false,
        },
      ],
    },
    waitingNotes: [notes[2]],
    savedDraft: null,
    warnings: [],
  }

  const dailyPlan = {
    date: today,
    targetSeconds: 32400, // 9h
    alreadyLoggedSeconds: 27000, // 7.5h
    missingSeconds: 5400, // 1.5h
    existingWorklogs: [
      {
        issueKey: 'ACME-1042',
        id: 'wl-demo-1',
        summary: '[DEV][BE] Implement Inventory Receipt Batch API & Idempotency',
        started: `${today}T08:00:00.000+0700`,
        timeSpentSeconds: 14400, // 4h
        timeSpent: '4h',
        comment: 'Implement batch receipt endpoint & idempotency guard',
        authorDisplayName: 'Alexandre Le',
        remainingEstimateSeconds: 10800,
        url: 'https://jira.acme.local/browse/ACME-1042',
        author: { name: 'alexandre.le', key: 'alexandre.le', displayName: 'Alexandre Le', emailAddress: 'alexandre.le@acme.local', accountId: null },
      },
      {
        issueKey: 'ACME-1051',
        id: 'wl-demo-2',
        summary: '[DEV][FE] Add receipt approval drawer & batch filters',
        started: `${today}T13:00:00.000+0700`,
        timeSpentSeconds: 12600, // 3.5h
        timeSpent: '3h 30m',
        comment: 'Build approval drawer UI & wire receipt query filters',
        authorDisplayName: 'Alexandre Le',
        remainingEstimateSeconds: 5400,
        url: 'https://jira.acme.local/browse/ACME-1051',
        author: { name: 'alexandre.le', key: 'alexandre.le', displayName: 'Alexandre Le', emailAddress: 'alexandre.le@acme.local', accountId: null },
      },
    ],
    draftEntries: [
      {
        issueKey: 'ACME-1042',
        summary: '[DEV][BE] Implement Inventory Receipt Batch API & Idempotency',
        source: 'git' as const,
        remainingEstimateSeconds: 10800,
        timeSpentSeconds: 5400, // 1.5h
        started: `${today}T16:30:00.000+0700`,
        comment: 'Add X-Idempotency-Key Swagger docs & Postman v2.1 test cases',
        adjustEstimate: 'auto' as const,
        warnings: [],
        url: 'https://jira.acme.local/browse/ACME-1042',
        issueType: 'Story',
        subtask: false,
        originalEstimateSeconds: 28800,
        reporterName: 'Sarah Chen',
        recommendedHandoff: { kind: 'review' as const, targetLabel: 'Chờ kiểm', assignToReporter: true },
      },
    ],
    adhocNotes: [
      {
        id: 'note-demo-1',
        title: 'Kiểm tra công thức làm tròn tồn kho khi tách lô',
        suggestedIssueKey: 'ACME-1048',
        suggestedSeconds: 2700,
        suggestedComment: 'Debug làm tròn tồn kho tách lô #ACME-1048',
        queuedForWorklog: false,
      },
    ],
    hasActivityToday: true,
    warnings: [],
    config: {
      dailyTargetHours: 9,
      respectRemainingEstimate: true,
      defaultAdjustEstimate: 'auto' as const,
      autoEnabled: true,
      autoMode: 'remind_only' as const,
      fallbackTaskKey: 'ACME-1040',
    },
  }

  const dailyConfig = {
    dailyTargetHours: 9,
    workBlocks: [
      { start: '08:00', end: '12:00' },
      { start: '13:00', end: '18:00' },
    ],
    autoEnabled: true,
    autoMode: 'remind_only',
    triggerTime: '17:45',
    workDays: [1, 2, 3, 4, 5],
    requireActivityForAutoSubmit: true,
    respectRemainingEstimate: true,
    defaultAdjustEstimate: 'auto',
    fixedTasks: [],
    fallbackTaskKey: 'ACME-1040',
    skipDates: [],
    gitAuthor: 'alexandre.le@acme.local',
  }

  const sprintReport = {
    sprint: {
      id: 42,
      name: 'Sprint 24 · Inbound v2',
      state: 'active',
      startDate: toIsoDate(addDays(now, -8)),
      endDate: toIsoDate(addDays(now, 4)),
      goal: 'Ship batch inventory receipt API, approval drawer, and rounding fixes',
    },
    totalTasks: 8,
    doneTasks: 3,
    remainingTasks: 5,
    totalOriginalSeconds: 38 * 3600,
    totalLoggedSeconds: 27 * 3600,
    totalRemainingSeconds: 16 * 3600,
    remainingWorkDays: 3,
    dailyTargetHours: 9,
    availableCapacitySeconds: 27 * 3600,
    isOverloaded: false,
    tasks: activeIssues.map((item) => ({
      key: item.key,
      summary: item.summary,
      statusName: item.status,
      statusCategory: item.statusCategory ?? 'indeterminate',
      issueType: item.issueType,
      priority: item.priority,
      parentKey: item.parentKey,
      parentSummary: item.parentSummary,
      parentType: 'Epic',
      originalEstimateSeconds: 6 * 3600,
      timeSpentSeconds: 3 * 3600,
      remainingEstimateSeconds: 3 * 3600,
      dueDate: toIsoDate(addDays(now, 3)),
      isOverEstimate: false,
      jiraUrl: item.url,
    })),
  }

  const taskContextByKey = (key: string) => {
    const found = activeIssues.find((item) => item.key === key) ?? activeIssues[0]!
    const subtasks = activeIssues
      .filter((item) => item.subtask && item.parentKey === found.key)
      .map((item) => ({
        key: item.key,
        summary: item.summary,
        status: item.status,
        statusCategory: item.statusCategory,
        issueType: item.issueType,
        url: item.url,
      }))
    return {
      issue: {
        ...found,
        descriptionMarkdown: [
          '### Overview',
          'Implement idempotent batch inventory receipt creation endpoint (`POST /api/v1/inventory/receipts`) with `X-Idempotency-Key` support and line-level lot validation.',
          '',
          '### Acceptance Criteria',
          '- Reject duplicate lot numbers within the same receipt batch.',
          '- Return `200 OK` with idempotent replay metadata on retry.',
        ].join('\n'),
        attachments: [],
      },
      parent: {
        key: 'ACME-1040',
        summary: '[EPIC] Warehouse Inventory Inbound v2',
        status: 'In Progress',
        statusCategory: 'indeterminate',
        issueType: 'Epic',
        subtask: false,
        priority: 'High',
        parentKey: null,
        parentSummary: null,
        estimate: null,
        updated: `${yesterday}T10:00:00.000+0700`,
        components: ['Inventory'],
        url: 'https://jira.acme.local/browse/ACME-1040',
        descriptionMarkdown: 'Core warehouse inbound receipt overhaul for Q4.',
        attachments: [],
      },
      subtasks,
      folderKey: found.parentKey || found.key,
      branchType: found.issueType === 'Bug' ? 'bugfix' : 'feature',
      suggestedBranch: `${found.issueType === 'Bug' ? 'bugfix' : 'feature'}/${found.key.toLowerCase()}-inventory-receipt`,
      suggestedRepos: [
        {
          id: 'be',
          name: 'acme-core-api',
          path: 'C:/Workspace/acme-core-api',
          selected: true,
          branchName: `feature/${found.key}-inventory-receipt`,
          commitPrefix: `[${found.key}]`,
          dirty: false,
          dirtyFiles: [],
          currentBranch: 'feat/ACME-1042-inventory-receipt',
          exists: true,
          baseBranch: 'origin/develop',
          remoteBranches: ['origin/develop', 'origin/staging', 'origin/main', 'origin/release/2026.12'],
          runtime: {
            role: 'backend' as const,
            buildCmd: 'npm run build',
            testCmd: 'npm test',
            startCmd: 'npm run dev',
            healthUrl: 'http://127.0.0.1:3456/api/health',
            readyTimeoutSec: 30,
          },
        },
        {
          id: 'admin',
          name: 'acme-admin-web',
          path: 'C:/Workspace/acme-admin-web',
          selected: true,
          branchName: `feature/${found.key}-receipt-modal`,
          commitPrefix: `[${found.key}]`,
          dirty: false,
          dirtyFiles: [],
          currentBranch: 'feat/ACME-1042-receipt-modal',
          exists: true,
          baseBranch: 'origin/staging',
          remoteBranches: ['origin/develop', 'origin/staging', 'origin/main'],
          runtime: {
            role: 'frontend' as const,
            buildCmd: 'npm run build',
            testCmd: 'npm test',
            startCmd: 'npm run dev',
            healthUrl: 'http://127.0.0.1:5173',
            readyTimeoutSec: 30,
          },
        },
      ],
      confluencePages: [
        {
          url: 'https://confluence.acme.local/spaces/ENG/pages/104210/Batch-Receipt-Spec',
          pageId: '104210',
          title: 'Batch Inventory Receipt Spec v2',
          markdown: '## API Contract\n- Header: `X-Idempotency-Key` (UUID / string <= 64 chars)\n- Response: `200 OK` with `receiptNo` and `itemCount`.',
          spaceKey: 'ENG',
          error: null,
        },
      ],
      figmaUrls: ['https://www.figma.com/design/demo123/ACME-Warehouse-Inbound'],
      warnings: [],
    }
  }

  return {
    today,
    yesterday,
    about,
    setupStatus,
    health,
    activityReport,
    activeIssues,
    doneAuditItems,
    apiEnvironments,
    acme1042Suite,
    notes,
    dailyReport,
    dailyPlan,
    dailyConfig,
    sprintReport,
    taskContextByKey,
    schedulerStatus: {
      lastRunDate: null,
      status: 'idle',
      message: null,
      alreadyLoggedSeconds: 27000,
      targetSeconds: 32400,
      missingSeconds: 5400,
      updatedAt: now.toISOString(),
      runId: null,
      autoEnabled: true,
      autoMode: 'remind_only',
      triggerTime: '17:45',
      reminder: false,
      today,
      dueNotes: [],
    },
    timers: [
      {
        key: 'ACME-1042',
        elapsedSeconds: 4200,
        runningSince: now.getTime() - 125_000,
        updatedAt: now.toISOString(),
        running: true,
        displaySeconds: 4325,
      },
    ],
    wipSnapshots: [
      {
        id: 'wip-demo-1',
        taskKey: 'ACME-1051',
        label: 'ACME-1051 · Approval drawer filters',
        checkpoint: 'Đã xong filter theo kho, còn validate date range',
        createdAt: `${yesterday}T17:20:00.000Z`,
        status: 'saved',
        restoredAt: null,
        pausedTaskTimerKey: null,
        pausedNoteTimerId: null,
        breadcrumbNoteId: 'note-demo-5',
        repos: [
          {
            repoId: 'admin',
            repoName: 'acme-admin-web',
            path: 'C:/Workspace/acme-admin-web',
            branch: 'feat/ACME-1051-approval-drawer',
            hadDirtyChanges: true,
            stashRef: 'demo-stash-hash',
            stashMessage: 'dev-orchestrator-wip:ACME-1051',
            dirtyFilesCount: 3,
            dirtyFiles: ['src/screens/InventoryFilterBar.tsx', 'src/utils/dateRange.ts', 'src/types/filter.ts'],
            includedUntracked: true,
          },
        ],
      },
    ],
    dailyHistory: {
      runs: [
        {
          runId: 'run-demo-yesterday',
          date: yesterday,
          mode: 'manual',
          executedAt: `${yesterday}T17:46:00.000Z`,
          status: 'submitted',
          warning: null,
          entries: [
            {
              issueKey: 'ACME-1042',
              worklogId: 'wl-y-1',
              timeSpentSeconds: 18000,
              started: `${yesterday}T08:00:00.000+0700`,
              comment: 'Implement batch receipt endpoint & DTO validation',
              ok: true,
              error: null,
            },
            {
              issueKey: 'ACME-1039',
              worklogId: 'wl-y-2',
              timeSpentSeconds: 14400,
              started: `${yesterday}T13:30:00.000+0700`,
              comment: 'Validate zone max pallet capacity + integration tests',
              ok: true,
              error: null,
            },
          ],
        },
      ],
    },
    conflicts: {
      checkedAt: now.toISOString(),
      targetBranch: 'origin/staging',
      summary: { clean: 2, autoMergeable: 0, dirtyRisk: 0, pushDiverged: 0, conflict: 0 },
      repos: repos.map((repo) => ({
        repoId: repo.id,
        repoName: repo.name,
        exists: true,
        currentBranch: repo.branch,
        targetBranch: 'origin/staging',
        upstreamBranch: `origin/${repo.branch}`,
        hasUpstream: true,
        isDirty: false,
        dirtyFileCount: 0,
        behindTarget: 0,
        aheadTarget: repo.aheadCount,
        behindUpstream: 0,
        aheadUpstream: repo.aheadCount,
        status: 'clean',
        conflictFiles: [],
        upstreamConflictFiles: [],
        dirtyOverlapFiles: [],
        branchScope: null,
        suggestedCommands: [],
        fetchWarning: null,
        error: null,
        checkedAt: now.toISOString(),
      })),
    },
    leader: (() => {
      const thresholds = {
        staleInProgressDays: 3,
        staleReviewDays: 2,
        overloadTaskCount: 4,
        overloadRemainingHours: 24,
        dailyLogworkTargetHours: 9,
      }
      const membersConfig = [
        { username: 'alexandre.le', displayName: 'Alexandre Le', role: 'Tech Lead / BE', dailyTargetHours: 9 },
        { username: 'minh.nguyen', displayName: 'Minh Nguyen', role: 'Senior BE', dailyTargetHours: 9 },
        { username: 'thao.tran', displayName: 'Thao Tran', role: 'Fullstack Dev', dailyTargetHours: 9 },
        { username: 'hung.pham', displayName: 'Hung Pham', role: 'Frontend Dev', dailyTargetHours: 9 },
        { username: 'linh.vo', displayName: 'Linh Vo', role: 'Backend Dev', dailyTargetHours: 9 },
        { username: 'nam.hoang', displayName: 'Nam Hoang', role: 'Frontend Dev', dailyTargetHours: 9 },
      ]
      const baUsers = [
        { username: 'vy.ba', displayName: 'Vy Pham (BA)' },
        { username: 'tuan.ba', displayName: 'Tuan Le (BA)' },
      ]
      const leaderConfig = {
        mode: 'auto' as const,
        projectKey: 'ACME',
        members: membersConfig,
        baUsers,
        triageJqlOverride: '',
        thresholds,
      }
      const capabilities = evaluateLeaderCapabilities({
        mode: 'auto',
        projectKey: 'ACME',
        rawPermissions: {
          MANAGE_SPRINTS_PERMISSION: { havePermission: true },
          START_STOP_SPRINTS_PERMISSION: { havePermission: true },
          ADMINISTER_PROJECTS: { havePermission: false },
          ASSIGN_ISSUES: { havePermission: true },
          EDIT_ALL_WORKLOGS: { havePermission: false },
        },
        source: 'jira',
        checkedAt: now.toISOString(),
      })

      const isoOffset = (daysOffset: number) => toIsoDate(addDays(now, daysOffset))
      const tomorrowIso = isoOffset(1)
      const tsOffset = (daysOffset: number, hours = 9) => {
        const d = addDays(now, daysOffset)
        d.setHours(hours, 0, 0, 0)
        return d.toISOString()
      }

      const enrichDemoTask = <
        T extends {
          statusBucket: 'todo' | 'in_progress' | 'waiting_qa' | 'done'
          inActiveSprint: boolean
          isStale: boolean
          staleDays: number
          isOverdue: boolean
          overdueDays: number
          dueDate: string | null
          missingEstimate: boolean
          missingDueDate: boolean
        },
      >(
        card: T,
        isTriage = false,
      ) => {
        const isStaleInProgress = card.isStale && card.statusBucket === 'in_progress'
        const isStaleReview = card.isStale && card.statusBucket === 'waiting_qa'
        const isDueSoon = Boolean(
          !card.isOverdue &&
            card.statusBucket !== 'done' &&
            card.dueDate != null &&
            (card.dueDate === today || card.dueDate === tomorrowIso),
        )
        const isMissingInput = card.statusBucket !== 'done' && (card.missingEstimate || card.missingDueDate)
        const leaderActionReasons = evaluateLeaderTaskActionReasons({
          statusBucket: card.statusBucket,
          inActiveSprint: card.inActiveSprint,
          isStaleReview,
          staleDays: card.staleDays,
          isOverdue: card.isOverdue,
          overdueDays: card.overdueDays,
          missingEstimate: card.missingEstimate,
          missingDueDate: card.missingDueDate,
          isTriage,
        })
        return {
          ...card,
          inOpenSprint: card.inActiveSprint,
          ...(card.inActiveSprint ? { sprintName: 'ACME Sprint 24' } : {}),
          isStaleInProgress,
          isStaleReview,
          isDueSoon,
          isMissingInput,
          needsLeaderAction: isTriage || leaderActionReasons.length > 0,
          leaderActionReasons,
        }
      }

      const demoTasks = [
        {
          key: 'ACME-1042',
          summary: 'Implement Batch Receipt API & Idempotency Guard',
          issueType: 'Story',
          statusName: 'In Progress',
          statusCategory: 'indeterminate',
          statusBucket: 'in_progress' as const,
          priority: 'High',
          assigneeUsername: 'alexandre.le',
          assigneeDisplayName: 'Alexandre Le',
          reporterUsername: 'vy.ba',
          reporterDisplayName: 'Vy Pham (BA)',
          dueDate: isoOffset(2),
          originalEstimateSeconds: 8 * 3600,
          remainingEstimateSeconds: 3 * 3600,
          timeSpentSeconds: 5 * 3600,
          created: tsOffset(-5),
          updated: tsOffset(0),
          inActiveSprint: true,
          isScopeCreep: false,
          isStale: false,
          staleDays: 0,
          staleReason: null,
          isOverdue: false,
          overdueDays: 0,
          missingEstimate: false,
          missingDueDate: false,
          jiraUrl: 'https://jira.acme.local/browse/ACME-1042',
        },
        {
          key: 'ACME-1043',
          summary: '[BE] Tối ưu lock tồn kho khi xuất bán đồng thời',
          issueType: 'Task',
          statusName: 'In Progress',
          statusCategory: 'indeterminate',
          statusBucket: 'in_progress' as const,
          priority: 'Highest',
          assigneeUsername: 'minh.nguyen',
          assigneeDisplayName: 'Minh Nguyen',
          reporterUsername: 'vy.ba',
          reporterDisplayName: 'Vy Pham (BA)',
          dueDate: isoOffset(-2),
          originalEstimateSeconds: 12 * 3600,
          remainingEstimateSeconds: 9 * 3600,
          timeSpentSeconds: 4 * 3600,
          created: tsOffset(-7),
          updated: tsOffset(-4),
          inActiveSprint: true,
          isScopeCreep: false,
          isStale: true,
          staleDays: 4,
          staleReason: 'In Progress quá 4 ngày',
          isOverdue: true,
          overdueDays: 2,
          missingEstimate: false,
          missingDueDate: false,
          jiraUrl: 'https://jira.acme.local/browse/ACME-1043',
        },
        {
          key: 'ACME-1044',
          summary: '[BE] Đồng bộ phiếu kiểm kê với ERP kế toán',
          issueType: 'Story',
          statusName: 'In Progress',
          statusCategory: 'indeterminate',
          statusBucket: 'in_progress' as const,
          priority: 'High',
          assigneeUsername: 'minh.nguyen',
          assigneeDisplayName: 'Minh Nguyen',
          reporterUsername: 'tuan.ba',
          reporterDisplayName: 'Tuan Le (BA)',
          dueDate: isoOffset(-1),
          originalEstimateSeconds: 10 * 3600,
          remainingEstimateSeconds: 8 * 3600,
          timeSpentSeconds: 2 * 3600,
          created: tsOffset(-6),
          updated: tsOffset(-1),
          inActiveSprint: true,
          isScopeCreep: false,
          isStale: false,
          staleDays: 0,
          staleReason: null,
          isOverdue: true,
          overdueDays: 1,
          missingEstimate: false,
          missingDueDate: false,
          jiraUrl: 'https://jira.acme.local/browse/ACME-1044',
        },
        {
          key: 'ACME-1045',
          summary: '[BE] Webhook retry & dead-letter queue cho đơn vận chuyển',
          issueType: 'Task',
          statusName: 'In Progress',
          statusCategory: 'indeterminate',
          statusBucket: 'in_progress' as const,
          priority: 'Medium',
          assigneeUsername: 'minh.nguyen',
          assigneeDisplayName: 'Minh Nguyen',
          reporterUsername: 'vy.ba',
          reporterDisplayName: 'Vy Pham (BA)',
          dueDate: isoOffset(3),
          originalEstimateSeconds: 8 * 3600,
          remainingEstimateSeconds: 7 * 3600,
          timeSpentSeconds: 1 * 3600,
          created: tsOffset(-2),
          updated: tsOffset(0),
          inActiveSprint: true,
          isScopeCreep: true,
          isStale: false,
          staleDays: 0,
          staleReason: null,
          isOverdue: false,
          overdueDays: 0,
          missingEstimate: false,
          missingDueDate: false,
          jiraUrl: 'https://jira.acme.local/browse/ACME-1045',
        },
        {
          key: 'ACME-1046',
          summary: '[BE] API xuất Excel danh sách lô phụ liệu tồn kho',
          issueType: 'Task',
          statusName: 'In Progress',
          statusCategory: 'indeterminate',
          statusBucket: 'in_progress' as const,
          priority: 'Low',
          assigneeUsername: 'minh.nguyen',
          assigneeDisplayName: 'Minh Nguyen',
          reporterUsername: 'tuan.ba',
          reporterDisplayName: 'Tuan Le (BA)',
          dueDate: isoOffset(4),
          originalEstimateSeconds: 6 * 3600,
          remainingEstimateSeconds: 5 * 3600,
          timeSpentSeconds: 1 * 3600,
          created: tsOffset(-4),
          updated: tsOffset(0),
          inActiveSprint: true,
          isScopeCreep: false,
          isStale: false,
          staleDays: 0,
          staleReason: null,
          isOverdue: false,
          overdueDays: 0,
          missingEstimate: false,
          missingDueDate: false,
          jiraUrl: 'https://jira.acme.local/browse/ACME-1046',
        },
        {
          key: 'ACME-1047',
          summary: '[FS] Lưu bộ lọc bảng đối soát theo kho & kỳ kế toán',
          issueType: 'Story',
          statusName: 'Chờ kiểm',
          statusCategory: 'indeterminate',
          statusBucket: 'waiting_qa' as const,
          priority: 'Medium',
          assigneeUsername: 'thao.tran',
          assigneeDisplayName: 'Thao Tran',
          reporterUsername: 'vy.ba',
          reporterDisplayName: 'Vy Pham (BA)',
          dueDate: isoOffset(1),
          originalEstimateSeconds: 8 * 3600,
          remainingEstimateSeconds: 1 * 3600,
          timeSpentSeconds: 7 * 3600,
          created: tsOffset(-8),
          updated: tsOffset(-3),
          inActiveSprint: true,
          isScopeCreep: false,
          isStale: true,
          staleDays: 3,
          staleReason: 'Chờ kiểm quá 3 ngày',
          isOverdue: false,
          overdueDays: 0,
          missingEstimate: false,
          missingDueDate: false,
          jiraUrl: 'https://jira.acme.local/browse/ACME-1047',
        },
        {
          key: 'ACME-1048',
          summary: 'Fix warehouse stock decimal rounding on goods receipt',
          issueType: 'Bug',
          statusName: 'In Progress',
          statusCategory: 'indeterminate',
          statusBucket: 'in_progress' as const,
          priority: 'High',
          assigneeUsername: 'hung.pham',
          assigneeDisplayName: 'Hung Pham',
          reporterUsername: 'vy.ba',
          reporterDisplayName: 'Vy Pham (BA)',
          dueDate: isoOffset(1),
          originalEstimateSeconds: 4 * 3600,
          remainingEstimateSeconds: 2 * 3600,
          timeSpentSeconds: 2 * 3600,
          created: tsOffset(-3),
          updated: tsOffset(0),
          inActiveSprint: true,
          isScopeCreep: true,
          isStale: false,
          staleDays: 0,
          staleReason: null,
          isOverdue: false,
          overdueDays: 0,
          missingEstimate: false,
          missingDueDate: false,
          jiraUrl: 'https://jira.acme.local/browse/ACME-1048',
        },
        {
          key: 'ACME-1049',
          summary: '[BE] Phân quyền duyệt phiếu hủy nguyên phụ liệu',
          issueType: 'Task',
          statusName: 'To Do',
          statusCategory: 'new',
          statusBucket: 'todo' as const,
          priority: 'Medium',
          assigneeUsername: 'linh.vo',
          assigneeDisplayName: 'Linh Vo',
          reporterUsername: 'tuan.ba',
          reporterDisplayName: 'Tuan Le (BA)',
          dueDate: isoOffset(4),
          originalEstimateSeconds: 0,
          remainingEstimateSeconds: 0,
          timeSpentSeconds: 0,
          created: tsOffset(-5),
          updated: tsOffset(-1),
          inActiveSprint: true,
          isScopeCreep: false,
          isStale: false,
          staleDays: 0,
          staleReason: null,
          isOverdue: false,
          overdueDays: 0,
          missingEstimate: true,
          missingDueDate: false,
          jiraUrl: 'https://jira.acme.local/browse/ACME-1049',
        },
        {
          key: 'ACME-1050',
          summary: '[FE] Tối ưu render bảng SKU lớn với virtual scroll',
          issueType: 'Task',
          statusName: 'Done',
          statusCategory: 'done',
          statusBucket: 'done' as const,
          priority: 'Medium',
          assigneeUsername: 'nam.hoang',
          assigneeDisplayName: 'Nam Hoang',
          reporterUsername: 'vy.ba',
          reporterDisplayName: 'Vy Pham (BA)',
          dueDate: isoOffset(-1),
          originalEstimateSeconds: 8 * 3600,
          remainingEstimateSeconds: 0,
          timeSpentSeconds: 8 * 3600,
          created: tsOffset(-9),
          updated: tsOffset(-1),
          inActiveSprint: true,
          isScopeCreep: false,
          isStale: false,
          staleDays: 0,
          staleReason: null,
          isOverdue: false,
          overdueDays: 0,
          missingEstimate: false,
          missingDueDate: false,
          jiraUrl: 'https://jira.acme.local/browse/ACME-1050',
        },
        // 2 backlog inventory tasks outside active Sprint (inOpenSprint = false)
        {
          key: 'ACME-1052',
          summary: '[FE] Bộ lọc nâng cao lịch sử điều chuyển liên kho (Backlog)',
          issueType: 'Task',
          statusName: 'To Do',
          statusCategory: 'new',
          statusBucket: 'todo' as const,
          priority: 'Low',
          assigneeUsername: 'hung.pham',
          assigneeDisplayName: 'Hung Pham',
          reporterUsername: 'vy.ba',
          reporterDisplayName: 'Vy Pham (BA)',
          dueDate: isoOffset(12),
          originalEstimateSeconds: 6 * 3600,
          remainingEstimateSeconds: 6 * 3600,
          timeSpentSeconds: 0,
          created: tsOffset(-14),
          updated: tsOffset(-4),
          inActiveSprint: false,
          isScopeCreep: false,
          isStale: false,
          staleDays: 0,
          staleReason: null,
          isOverdue: false,
          overdueDays: 0,
          missingEstimate: false,
          missingDueDate: false,
          jiraUrl: 'https://jira.acme.local/browse/ACME-1052',
        },
        {
          key: 'ACME-1053',
          summary: '[BE] Chuẩn hóa audit log xóa phiếu kiểm kê cũ (Backlog)',
          issueType: 'Task',
          statusName: 'To Do',
          statusCategory: 'new',
          statusBucket: 'todo' as const,
          priority: 'Low',
          assigneeUsername: 'linh.vo',
          assigneeDisplayName: 'Linh Vo',
          reporterUsername: 'tuan.ba',
          reporterDisplayName: 'Tuan Le (BA)',
          dueDate: isoOffset(14),
          originalEstimateSeconds: 4 * 3600,
          remainingEstimateSeconds: 4 * 3600,
          timeSpentSeconds: 0,
          created: tsOffset(-12),
          updated: tsOffset(-3),
          inActiveSprint: false,
          isScopeCreep: false,
          isStale: false,
          staleDays: 0,
          staleReason: null,
          isOverdue: false,
          overdueDays: 0,
          missingEstimate: false,
          missingDueDate: false,
          jiraUrl: 'https://jira.acme.local/browse/ACME-1053',
        },
      ].map((task) => enrichDemoTask(task, false))

      const handedOffToQaIssues = [
        {
          key: 'ACME-1054',
          summary: '[BE] Export báo cáo tồn kho theo kỳ kế toán — chờ QA nghiệm thu',
          issueType: 'Story',
          statusName: 'Chờ kiểm',
          statusCategory: 'indeterminate',
          statusBucket: 'waiting_qa' as const,
          priority: 'High',
          assigneeUsername: 'hoa.qa',
          assigneeDisplayName: 'Hoa Nguyen (QA)',
          reporterUsername: 'vy.ba',
          reporterDisplayName: 'Vy Pham (BA)',
          dueDate: isoOffset(1),
          originalEstimateSeconds: 8 * 3600,
          remainingEstimateSeconds: 0,
          timeSpentSeconds: 8 * 3600,
          created: tsOffset(-7),
          updated: tsOffset(-3),
          inActiveSprint: true,
          isScopeCreep: false,
          isStale: true,
          staleDays: 3,
          staleReason: 'Chờ kiểm quá 3 ngày',
          isOverdue: false,
          overdueDays: 0,
          missingEstimate: false,
          missingDueDate: false,
          jiraUrl: 'https://jira.acme.local/browse/ACME-1054',
          currentHolderUsername: 'hoa.qa',
          currentHolderDisplayName: 'Hoa Nguyen (QA)',
          waitingDays: 3,
        },
        {
          key: 'ACME-1055',
          summary: '[FE] Modal in tem mã vạch cuộn phụ liệu theo lô',
          issueType: 'Task',
          statusName: 'Đang kiểm thử',
          statusCategory: 'indeterminate',
          statusBucket: 'waiting_qa' as const,
          priority: 'Medium',
          assigneeUsername: 'nam.qa',
          assigneeDisplayName: 'Nam Tran (QA)',
          reporterUsername: 'tuan.ba',
          reporterDisplayName: 'Tuan Le (BA)',
          dueDate: isoOffset(2),
          originalEstimateSeconds: 6 * 3600,
          remainingEstimateSeconds: 0,
          timeSpentSeconds: 6 * 3600,
          created: tsOffset(-5),
          updated: tsOffset(-1),
          inActiveSprint: true,
          isScopeCreep: false,
          isStale: false,
          staleDays: 0,
          staleReason: null,
          isOverdue: false,
          overdueDays: 0,
          missingEstimate: false,
          missingDueDate: false,
          jiraUrl: 'https://jira.acme.local/browse/ACME-1055',
          currentHolderUsername: 'nam.qa',
          currentHolderDisplayName: 'Nam Tran (QA)',
          waitingDays: 1,
        },
      ].map((item) => ({
        ...enrichDemoTask(item, false),
        currentHolderUsername: item.currentHolderUsername,
        currentHolderDisplayName: item.currentHolderDisplayName,
        waitingDays: item.waitingDays,
      }))

      const triageQueue = [
        {
          key: 'ACME-1061',
          summary: '[BE][FE] Bổ sung cảnh báo chênh lệch trọng lượng chuẩn theo lô nhập',
          issueType: 'Story',
          statusName: 'To Do',
          statusCategory: 'new',
          statusBucket: 'todo' as const,
          priority: 'High',
          assigneeUsername: null,
          assigneeDisplayName: null,
          reporterUsername: 'vy.ba',
          reporterDisplayName: 'Vy Pham (BA)',
          dueDate: null,
          originalEstimateSeconds: 0,
          remainingEstimateSeconds: 0,
          timeSpentSeconds: 0,
          created: tsOffset(0, 5),
          updated: tsOffset(0, 5),
          inActiveSprint: false,
          isScopeCreep: false,
          isStale: false,
          staleDays: 0,
          staleReason: null,
          isOverdue: false,
          overdueDays: 0,
          missingEstimate: true,
          missingDueDate: true,
          jiraUrl: 'https://jira.acme.local/browse/ACME-1061',
          waitingHours: 3,
          dedupeKey: `leader:triage:ACME-1061:${tsOffset(0, 5)}`,
        },
        {
          key: 'ACME-1062',
          summary: '[Bug][Prod] Lỗi không hiển thị đơn vị tính phụ khi in phiếu xuất kho',
          issueType: 'Bug',
          statusName: 'Open',
          statusCategory: 'new',
          statusBucket: 'todo' as const,
          priority: 'Highest',
          assigneeUsername: 'alexandre.le',
          assigneeDisplayName: 'Alexandre Le',
          reporterUsername: 'tuan.ba',
          reporterDisplayName: 'Tuan Le (BA)',
          dueDate: isoOffset(1),
          originalEstimateSeconds: 0,
          remainingEstimateSeconds: 0,
          timeSpentSeconds: 0,
          created: tsOffset(-1, 14),
          updated: tsOffset(-1, 14),
          inActiveSprint: false,
          isScopeCreep: false,
          isStale: false,
          staleDays: 0,
          staleReason: null,
          isOverdue: false,
          overdueDays: 0,
          missingEstimate: true,
          missingDueDate: false,
          jiraUrl: 'https://jira.acme.local/browse/ACME-1062',
          waitingHours: 18,
          dedupeKey: `leader:triage:ACME-1062:${tsOffset(-1, 14)}`,
        },
        {
          key: 'ACME-1063',
          summary: '[FE] Cho phép import Excel danh sách nhà cung cấp nội địa',
          issueType: 'Task',
          statusName: 'To Do',
          statusCategory: 'new',
          statusBucket: 'todo' as const,
          priority: 'Medium',
          assigneeUsername: null,
          assigneeDisplayName: null,
          reporterUsername: 'vy.ba',
          reporterDisplayName: 'Vy Pham (BA)',
          dueDate: isoOffset(5),
          originalEstimateSeconds: 6 * 3600,
          remainingEstimateSeconds: 6 * 3600,
          timeSpentSeconds: 0,
          created: tsOffset(-2, 10),
          updated: tsOffset(-2, 10),
          inActiveSprint: false,
          isScopeCreep: false,
          isStale: false,
          staleDays: 0,
          staleReason: null,
          isOverdue: false,
          overdueDays: 0,
          missingEstimate: false,
          missingDueDate: false,
          jiraUrl: 'https://jira.acme.local/browse/ACME-1063',
          waitingHours: 45,
          dedupeKey: `leader:triage:ACME-1063:${tsOffset(-2, 10)}`,
        },
      ].map((item) => enrichDemoTask(item, true))

      const members = buildMemberCapacities({
        configuredMembers: membersConfig,
        tasks: demoTasks,
        thresholds,
      })

      const sprint = {
        id: 42,
        name: 'ACME Sprint 24',
        state: 'ACTIVE',
        startDate: isoOffset(-6),
        endDate: isoOffset(5),
        goal: 'Hoàn thiện batch receipt, ổn định lock tồn kho & giảm tồn chờ QA.',
      }

      const allTrackedDemoTasks = [...demoTasks, ...handedOffToQaIssues]
      const outsideSprintCount = demoTasks.filter((t) => !t.inOpenSprint && t.statusBucket !== 'done').length
      const sprintHealth = buildSprintHealth(sprint, demoTasks, handedOffToQaIssues)
      const bottlenecks = buildBottleneckSummary(allTrackedDemoTasks)
      const needsLeaderActionCount = countNeedsLeaderAction(triageQueue, allTrackedDemoTasks)

      const buildDemoLogworkCompliance = (rawFrom?: string, rawTo?: string) => {
        const range = resolveComplianceDateRange({ from: rawFrom, to: rawTo, nowMs: now.getTime() })
        const previewDays = buildLogworkComplianceMatrix({
          configuredMembers: membersConfig,
          thresholds,
          issues: [],
          worklogsByIssue: new Map(),
          from: range.from,
          to: range.to,
          today: range.today,
          jiraBaseUrl: 'https://jira.acme.local',
        }).days

        // Demo pattern per member across workdays: complete 9h, partial 4.5h/6h, missing 0h
        const memberHoursPattern: Record<string, number[]> = {
          'alexandre.le': [9, 9, 9, 9, 7.5],
          'minh.nguyen': [9, 9, 6, 4.5, 9],
          'thao.tran': [9, 9, 9, 9, 9],
          'hung.pham': [9, 4.5, 9, 0, 6],
          'linh.vo': [9, 9, 9, 4.5, 0],
          'nam.hoang': [9, 9, 9, 9, 9],
        }

        const worklogs1043: RawJiraWorklogEntry[] = []
        const worklogs1047: RawJiraWorklogEntry[] = []
        let seq = 1
        previewDays.forEach((day, idx) => {
          if (day.isWeekend || day.isFuture) return
          membersConfig.forEach((m, mIdx) => {
            const pattern = memberHoursPattern[m.username] ?? [9, 9, 9, 9, 9]
            const hours = pattern[idx % pattern.length] ?? 0
            if (hours <= 0) return
            const entry: RawJiraWorklogEntry = {
              id: `demo-wl-${seq++}`,
              started: `${day.date}T09:00:00.000+0700`,
              timeSpentSeconds: Math.round(hours * 3600),
              author: { name: m.username, displayName: m.displayName },
            }
            if (mIdx % 2 === 0) worklogs1043.push(entry)
            else worklogs1047.push(entry)
          })
        })

        const demoComplianceIssues: RawComplianceIssue[] = [
          {
            key: 'ACME-1043',
            fields: {
              summary: '[BE] Tối ưu lock tồn kho khi xuất bán đồng thời',
              status: { name: 'In Progress' },
              issuetype: { name: 'Task' },
              assignee: { name: 'minh.nguyen', displayName: 'Minh Nguyen' },
              timeoriginalestimate: 12 * 3600,
              timespent: Math.round(16.5 * 3600),
              worklog: { total: worklogs1043.length, maxResults: 50, worklogs: worklogs1043 },
            },
          },
          {
            key: 'ACME-1047',
            fields: {
              summary: '[FS] Lưu bộ lọc bảng đối soát theo kho & kỳ kế toán',
              status: { name: 'Chờ kiểm' },
              issuetype: { name: 'Story' },
              assignee: { name: 'thao.tran', displayName: 'Thao Tran' },
              timeoriginalestimate: 8 * 3600,
              timespent: Math.round(10.5 * 3600),
              worklog: { total: worklogs1047.length, maxResults: 50, worklogs: worklogs1047 },
            },
          },
        ]

        const wlMap = new Map<string, RawJiraWorklogEntry[]>([
          ['ACME-1043', worklogs1043],
          ['ACME-1047', worklogs1047],
        ])

        const matrix = buildLogworkComplianceMatrix({
          configuredMembers: membersConfig,
          thresholds,
          issues: demoComplianceIssues,
          worklogsByIssue: wlMap,
          from: range.from,
          to: range.to,
          today: range.today,
          jiraBaseUrl: 'https://jira.acme.local',
        })

        return {
          projectKey: 'ACME',
          from: range.from,
          to: range.to,
          today: range.today,
          days: matrix.days,
          members: matrix.members,
          overEstimateIssues: matrix.overEstimateIssues,
          summary: matrix.summary,
          cache: {
            cached: false,
            fetchedAt: now.toISOString(),
            ttlSeconds: 90,
          },
          warnings: [],
        }
      }

      const defaultCompliance = buildDemoLogworkCompliance()
      const rhythmHighlights = buildRhythmHighlights({
        tasks: allTrackedDemoTasks,
        sprintHealth,
        bottlenecks,
        todayLogworkProgress: {
          loggedMembers: defaultCompliance.summary.todayLoggedMembersCount,
          completeMembers: defaultCompliance.summary.todayCompleteMembersCount,
          totalMembers: defaultCompliance.summary.totalMembersCount,
          targetHours: thresholds.dailyLogworkTargetHours,
          available: true,
        },
      })

      const demoBoard = {
        projectKey: 'ACME',
        capabilities,
        sprintHealth,
        bottlenecks,
        rhythmHighlights,
        needsLeaderActionCount,
        outsideSprintCount,
        activeFilter: 'all' as const,
        members,
        triageQueue,
        tasks: demoTasks,
        handedOffToQaIssues,
        cache: {
          cached: false,
          fetchedAt: now.toISOString(),
          ttlSeconds: 90,
        },
        warnings: [],
      }

      const getDemoStandupDigest = (rawDate?: string, rawMode?: LeaderStandupDigestMode) => {
        const targetDate = rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : today
        const mode: LeaderStandupDigestMode = rawMode === 'eod' ? 'eod' : 'standup'
        const comp = buildDemoLogworkCompliance(yesterday, targetDate)
        return buildLeaderStandupDigest({
          board: demoBoard,
          compliance: comp,
          date: targetDate,
          mode,
          nowMs: now.getTime(),
        })
      }

      return {
        config: leaderConfig,
        capabilities,
        board: demoBoard,
        getLogworkCompliance: buildDemoLogworkCompliance,
        getStandupDigest: getDemoStandupDigest,
        priorities: [
          { id: '1', name: 'Highest' },
          { id: '2', name: 'High' },
          { id: '3', name: 'Medium' },
          { id: '4', name: 'Low' },
          { id: '5', name: 'Lowest' },
        ],
        transitions: [
          { id: '11', name: 'To Do', toName: 'To Do', toCategory: 'todo' as const },
          { id: '21', name: 'In Progress', toName: 'In Progress', toCategory: 'inprogress' as const },
          { id: '31', name: 'Chờ kiểm', toName: 'Chờ kiểm', toCategory: 'inprogress' as const },
          { id: '41', name: 'Done', toName: 'Done', toCategory: 'done' as const },
        ],
        directoryUsers: [
          ...membersConfig.map((m) => ({
            username: m.username,
            displayName: m.displayName,
            emailAddress: `${m.username}@acme.local`,
          })),
          ...baUsers.map((b) => ({
            username: b.username,
            displayName: b.displayName,
            emailAddress: `${b.username}@acme.local`,
          })),
        ],
      }
    })(),
  }
}
