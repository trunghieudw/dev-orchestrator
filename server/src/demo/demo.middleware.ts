import type express from 'express'
import { createEventStreamHandler } from '../routes/sync.route'
import { EventHub } from '../services/event-hub'
import { applyJiraSyncConfigPatch, defaultJiraSyncConfig } from '../services/jira-sync-config.service'
import type { JiraNotificationItem } from '../services/jira-notifications.service'
import { ApiError } from '../utils/http'
import type { JiraSyncStatus } from '../services/jira-sync.service'
import { buildDemoFixtures } from './demo-fixtures'
import { applyLeaderBoardFilter, type LeaderBoardFilter } from '../utils/leader-board'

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

export function createDemoMiddleware(options?: { runtimeMode?: 'single-server' | 'dev'; appHomeDir?: string }): express.RequestHandler {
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
    if (method === 'GET' && p === '/setup/status') {
      res.json(fx.setupStatus)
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

    if (method === 'GET' && p === '/jira/my-tasks') {
      res.json({
        issues: fx.activeIssues,
        total: fx.activeIssues.length,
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
      res.json(fx.taskContextByKey(decoded.toUpperCase()))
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
      const includeClosed = req.query.includeClosed === 'true'
      const filtered = fx.notes.filter((note) => {
        if (linked && note.linkedIssueKey !== linked) return false
        if (!includeClosed && (note.status === 'done' || note.status === 'skipped')) return false
        return true
      })
      res.json({ notes: filtered, today: fx.today })
      return
    }
    if (method === 'GET' && (p === '/notes/standup-summary' || p === '/notes/standup')) {
      res.json({
        date: fx.today,
        summary: '- Implement Batch Receipt API & Idempotency (ACME-1042)\n- Fix warehouse stock rounding (ACME-1048)',
        notes: fx.notes.slice(0, 2).map((n) => ({ id: n.id, title: n.title, linkedIssueKey: n.linkedIssueKey })),
        commits: ['Add batch receipt endpoint & DTO validation'],
      })
      return
    }
    if (method === 'GET' && p === '/notes/due-reminders') {
      res.json({ notes: [] })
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
        snapshots: fx.wipSnapshots,
        liveRepos: fx.health.repos,
        runningTaskTimer: fx.timers[0] ?? null,
        runningNoteTimer: fx.notes[0] ?? null,
      })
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
      res.json({
        date: fx.today,
        nextWorkDay: fx.today,
        allClear: false,
        repos: fx.health.repos.map((r) => ({ ...r, lastConflict: null })),
        dirtyRepoCount: 0,
        unpushedRepoCount: 2,
        logwork: {
          ok: true,
          loggedSeconds: 27000,
          targetSeconds: 32400,
          missingSeconds: 5400,
          complete: false,
          error: null,
        },
        runningTimers: [{ kind: 'note', id: 'note-demo-1', label: fx.notes[0]!.title }],
        existingCheckpoint: null,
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
