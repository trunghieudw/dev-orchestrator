import { getBuildInfo } from '../utils/build-info'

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
      { id: 'be', name: 'acme-core-api', path: 'C:/Workspace/acme-core-api', matchKeywords: ['[BE]', '[DEV][BE]', '[FS]'], baseBranch: 'origin/develop' },
      { id: 'admin', name: 'acme-admin-web', path: 'C:/Workspace/acme-admin-web', matchKeywords: ['[FE]', '[DEV][FE]', '[FS]'] },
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
  const notes = [
    {
      id: 'note-demo-1',
      title: 'Kiểm tra công thức làm tròn tồn kho khi tách lô #ACME-1048',
      body: 'Đối chiếu 3 số lẻ thập phân giữa BE decimal(18,4) và input FE.',
      category: 'urgent',
      status: 'in_progress',
      pinned: true,
      linkedIssueKey: 'ACME-1048',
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
      completedAt: null,
      loggedToWorklog: false,
      queuedForWorklog: false,
      sortOrder: 0,
      archived: false,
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
      pinned: true,
      linkedIssueKey: 'ACME-1042',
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
      completedAt: null,
      loggedToWorklog: false,
      queuedForWorklog: true,
      sortOrder: 1,
      archived: false,
      overdueDays: 0,
      displaySeconds: 900,
      running: false,
    },
    {
      id: 'note-demo-3',
      title: 'Chờ QA confirm mẫu biên bản xuất kho nhiều đơn vị tính',
      body: '',
      category: 'waiting',
      status: 'todo',
      pinned: false,
      linkedIssueKey: 'ACME-1048',
      checklist: [],
      trackedSeconds: 0,
      runningSince: null,
      remindAt: null,
      reminderFired: false,
      targetDate: today,
      createdAt: `${yesterday}T16:10:00.000Z`,
      completedAt: null,
      loggedToWorklog: false,
      queuedForWorklog: false,
      sortOrder: 2,
      archived: false,
      overdueDays: 1,
      displaySeconds: 0,
      running: false,
    },
    {
      id: 'note-demo-4',
      title: 'Tối ưu index idx_receipt_warehouse_date trên staging',
      body: '',
      category: 'tech',
      status: 'done',
      pinned: false,
      linkedIssueKey: 'ACME-1039',
      checklist: [],
      trackedSeconds: 1800,
      runningSince: null,
      remindAt: null,
      reminderFired: false,
      targetDate: yesterday,
      createdAt: `${yesterday}T10:00:00.000Z`,
      completedAt: `${yesterday}T15:30:00.000Z`,
      loggedToWorklog: true,
      queuedForWorklog: false,
      sortOrder: 3,
      archived: false,
      overdueDays: 0,
      displaySeconds: 1800,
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
  }
}
