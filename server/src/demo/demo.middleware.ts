import crypto from 'node:crypto'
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
import {
  buildMergedSubtaskDescription,
  buildMergedSubtaskSummary,
  pickCloseMergeTransition,
  sumSubtaskOriginalEstimateSeconds,
  sumSubtaskOriginalEstimates,
  type MergeSourceActionResult,
  type MergeSubtaskPreviewSource,
} from '../utils/merge-subtasks'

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
