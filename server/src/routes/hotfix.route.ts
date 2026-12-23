import { Router } from 'express'
import { z } from 'zod'
import {
  createBackportMr,
  createFollowupRootCauseTicket,
  getEffectiveFreezeStatus,
  getHotfixOverview,
  getRollbackCard,
  inspectThreeWayBackport,
  savePostMortemToPlaybook,
  startHotfixSession,
  updateFreezeOverride,
} from '../services/hotfix.service'
import { ApiError } from '../utils/http'

export const hotfixRouter = Router()

const freezeOverrideSchema = z.object({
  manualOverride: z.boolean().optional(),
  manualUnfreezeOverride: z.boolean().optional(),
  autoSyncFromJiraHotfix: z.boolean().optional(),
  reason: z.string().max(240).optional(),
})

hotfixRouter.get('/overview', (_req, res, next) => {
  try {
    res.json(getHotfixOverview())
  } catch (error) {
    next(error)
  }
})

hotfixRouter.get('/freeze-status', (_req, res, next) => {
  try {
    res.json(getEffectiveFreezeStatus())
  } catch (error) {
    next(error)
  }
})

hotfixRouter.put('/freeze-override', async (req, res, next) => {
  try {
    const patch = freezeOverrideSchema.parse(req.body ?? {})
    res.json(await updateFreezeOverride(patch))
  } catch (error) {
    next(error)
  }
})

hotfixRouter.post('/start', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const issueKey = typeof body.issueKey === 'string' ? body.issueKey.trim() : ''
    if (!issueKey) throw new ApiError(400, 'Thiếu issueKey')
    const metaRaw = (body.hotfixMeta && typeof body.hotfixMeta === 'object' ? body.hotfixMeta : {}) as Record<string, unknown>
    const result = await startHotfixSession({
      issueKey,
      severity: body.severity === 'critical' ? 'critical' : 'high',
      summary: typeof body.summary === 'string' ? body.summary : undefined,
      repoId: typeof body.repoId === 'string' ? body.repoId : undefined,
      repoPath: typeof body.repoPath === 'string' ? body.repoPath : undefined,
      createBranch: body.createBranch === true,
      hotfixMeta: {
        reason: typeof metaRaw.reason === 'string' ? metaRaw.reason : '',
        impact: typeof metaRaw.impact === 'string' ? metaRaw.impact : '',
        linkedBug: typeof metaRaw.linkedBug === 'string' ? metaRaw.linkedBug : '',
        expeditedReason: typeof metaRaw.expeditedReason === 'string' ? metaRaw.expeditedReason : '',
      },
    })
    res.json(result)
  } catch (error) {
    next(error)
  }
})

hotfixRouter.post('/backport/inspect', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const result = await inspectThreeWayBackport({
      repoId: typeof body.repoId === 'string' ? body.repoId : undefined,
      repoPath: typeof body.repoPath === 'string' ? body.repoPath : undefined,
      commitHash: typeof body.commitHash === 'string' ? body.commitHash : undefined,
      branchName: typeof body.branchName === 'string' ? body.branchName : undefined,
      issueKey: typeof body.issueKey === 'string' ? body.issueKey : undefined,
    })
    res.json(result)
  } catch (error) {
    next(error)
  }
})

hotfixRouter.post('/backport/mr', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const issueKey = typeof body.issueKey === 'string' ? body.issueKey.trim() : ''
    const sourceBranch = typeof body.sourceBranch === 'string' ? body.sourceBranch.trim() : ''
    const targetBranchKey = body.targetBranchKey === 'develop' ? 'develop' : 'staging'
    if (!issueKey || !sourceBranch) {
      throw new ApiError(400, 'Thiếu issueKey hoặc sourceBranch')
    }
    const result = await createBackportMr({
      repoId: typeof body.repoId === 'string' ? body.repoId : undefined,
      repoPath: typeof body.repoPath === 'string' ? body.repoPath : undefined,
      issueKey,
      sourceBranch,
      targetBranchKey,
      commitHash: typeof body.commitHash === 'string' ? body.commitHash : undefined,
    })
    res.json(result)
  } catch (error) {
    next(error)
  }
})

hotfixRouter.get('/rollback-card/:issueKey', (req, res, next) => {
  try {
    const issueKey = (req.params.issueKey ?? '').trim()
    const reason = typeof req.query.reason === 'string' ? req.query.reason : undefined
    res.json(getRollbackCard(issueKey, reason))
  } catch (error) {
    next(error)
  }
})

hotfixRouter.post('/followup-ticket', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const hotfixIssueKey = typeof body.hotfixIssueKey === 'string' ? body.hotfixIssueKey.trim() : ''
    const summary = typeof body.summary === 'string' ? body.summary.trim() : ''
    const description = typeof body.description === 'string' ? body.description.trim() : ''
    if (!hotfixIssueKey || !summary) {
      throw new ApiError(400, 'Thiếu hotfixIssueKey hoặc summary')
    }
    const result = await createFollowupRootCauseTicket({
      hotfixIssueKey,
      projectKey: typeof body.projectKey === 'string' ? body.projectKey : undefined,
      summary,
      description,
      issueTypeName: typeof body.issueTypeName === 'string' ? body.issueTypeName : undefined,
      priorityName: typeof body.priorityName === 'string' ? body.priorityName : undefined,
      assigneeUsername: typeof body.assigneeUsername === 'string' ? body.assigneeUsername : undefined,
      linkToHotfix: body.linkToHotfix !== false,
    })
    res.json(result)
  } catch (error) {
    next(error)
  }
})

hotfixRouter.post('/post-mortem', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const hotfixIssueKey = typeof body.hotfixIssueKey === 'string' ? body.hotfixIssueKey.trim() : ''
    if (!hotfixIssueKey) throw new ApiError(400, 'Thiếu hotfixIssueKey')
    const result = await savePostMortemToPlaybook({
      hotfixIssueKey,
      summary: typeof body.summary === 'string' ? body.summary : hotfixIssueKey,
      hotfixMeta: body.hotfixMeta && typeof body.hotfixMeta === 'object' ? (body.hotfixMeta as Record<string, string>) : undefined,
      followupIssueKey: typeof body.followupIssueKey === 'string' ? body.followupIssueKey : undefined,
    })
    res.json(result)
  } catch (error) {
    next(error)
  }
})
