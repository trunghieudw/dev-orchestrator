import type express from 'express'
import { buildDemoFixtures } from './demo-fixtures'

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

    if (method === 'GET' && p === '/about') {
      res.json(fx.about)
      return
    }
    if (method === 'GET' && p === '/setup/status') {
      res.json(fx.setupStatus)
      return
    }
    if (method === 'GET' && p === '/health') {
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
      res.json(fx.taskContextByKey(decodeURIComponent(ctxMatch[1]!).toUpperCase()))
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
      })
      return
    }

    if (method === 'GET' && p === '/task-audit/done') {
      res.json({ range: '7d', total: fx.doneAuditItems.length, items: fx.doneAuditItems })
      return
    }

    const auditMatch = p.match(/^\/task-audit\/([^/]+)$/)
    if (method === 'GET' && auditMatch) {
      const key = decodeURIComponent(auditMatch[1]!).toUpperCase()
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
      const taskKey = decodeURIComponent(apiSuiteMatch[1]!).toUpperCase()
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
      res.json({ dueNotes: [] })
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

    next()
  }
}
