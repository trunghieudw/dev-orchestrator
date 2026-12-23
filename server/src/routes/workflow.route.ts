import { Router } from 'express'
import { getConfig, normalizeIssueKey } from '../config'
import {
  approveManifest,
  listApprovedManifests,
} from '../services/release-manifest.service'
import {
  buildActionDryRunPreview,
  completeSubtaskAction,
  handoffStoryToQcAction,
  promoteToStagingAction,
  startWorkflowTask,
  type WorkflowExecutionActionKind,
} from '../services/workflow-actions.service'
import { getTaskWorkflowState } from '../services/workflow-state.service'
import {
  readWorkflowPolicy,
  resetWorkflowPolicy,
  saveWorkflowPolicy,
} from '../services/workflow-policy.service'
import { ApiError } from '../utils/http'
import { validateWorkflowPolicy } from '../utils/workflow-policy'

export const workflowRouter = Router()

workflowRouter.get('/policy', (_req, res, next) => {
  try {
    const policy = readWorkflowPolicy()
    res.json({ policy })
  } catch (error) {
    next(error)
  }
})

workflowRouter.put('/policy', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    try {
      const current = readWorkflowPolicy()
      validateWorkflowPolicy(body, current)
    } catch (error) {
      throw new ApiError(400, error instanceof Error ? error.message : 'Workflow Policy không hợp lệ')
    }
    const policy = await saveWorkflowPolicy(body)
    res.json({ ok: true, policy })
  } catch (error) {
    next(error)
  }
})

workflowRouter.post('/policy/reset', async (_req, res, next) => {
  try {
    const policy = await resetWorkflowPolicy()
    res.json({ ok: true, policy })
  } catch (error) {
    next(error)
  }
})

workflowRouter.get('/task-state/:issueKey', async (req, res, next) => {
  try {
    let issueKey: string
    try {
      issueKey = normalizeIssueKey(req.params.issueKey)
    } catch {
      throw new ApiError(400, 'issueKey không hợp lệ')
    }

    const folderKeyRaw = typeof req.query.folderKey === 'string' ? req.query.folderKey.trim() : undefined
    const summary = typeof req.query.summary === 'string' ? req.query.summary : undefined
    const issueType = typeof req.query.issueType === 'string' ? req.query.issueType : undefined
    const repoIdsRaw = typeof req.query.repoIds === 'string' ? req.query.repoIds : ''
    const repoIds = repoIdsRaw
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)

    const state = await getTaskWorkflowState(issueKey, {
      folderKey: folderKeyRaw || issueKey,
      summary,
      issueType,
      repoIds: repoIds.length > 0 ? repoIds : undefined,
    })
    res.json(state)
  } catch (error) {
    next(error)
  }
})

workflowRouter.get('/manifests', (_req, res, next) => {
  try {
    const manifests = listApprovedManifests()
    res.json({ manifests, count: manifests.length })
  } catch (error) {
    next(error)
  }
})

workflowRouter.post('/manifest/:issueKey/approve', async (req, res, next) => {
  try {
    let issueKey: string
    try {
      issueKey = normalizeIssueKey(req.params.issueKey)
    } catch {
      throw new ApiError(400, 'issueKey không hợp lệ')
    }
    const body = (req.body ?? {}) as Record<string, unknown>
    const manifest = await approveManifest({
      issueKey,
      parentKey: typeof body.parentKey === 'string' ? body.parentKey : undefined,
      folderKey: typeof body.folderKey === 'string' ? body.folderKey : undefined,
      checklist: body.checklist as Parameters<typeof approveManifest>[0]['checklist'],
      services: Array.isArray(body.services)
        ? (body.services as Parameters<typeof approveManifest>[0]['services'])
        : undefined,
      dependencyOrder: Array.isArray(body.dependencyOrder)
        ? body.dependencyOrder.map((x) => String(x))
        : undefined,
      migration: body.migration as Parameters<typeof approveManifest>[0]['migration'],
      configChange: body.configChange as Parameters<typeof approveManifest>[0]['configChange'],
      releaseNotesInternal:
        typeof body.releaseNotesInternal === 'string' ? body.releaseNotesInternal : undefined,
      releaseNotesUser:
        typeof body.releaseNotesUser === 'string' ? body.releaseNotesUser : undefined,
      rollbackPlan: typeof body.rollbackPlan === 'string' ? body.rollbackPlan : undefined,
      rollbackTag:
        typeof body.rollbackTag === 'string' || body.rollbackTag === null ? body.rollbackTag : undefined,
      qcTag: typeof body.qcTag === 'string' || body.qcTag === null ? body.qcTag : undefined,
    })

    const folderKey = manifest.folderKey
    const state = await getTaskWorkflowState(issueKey, {
      folderKey,
      repoIds: getConfig().repos.map((r) => r.id),
    })

    res.json({ ok: true, manifest, state })
  } catch (error) {
    next(error)
  }
})

workflowRouter.post('/actions/preview', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const issueKey = typeof body.issueKey === 'string' ? body.issueKey.trim() : ''
    if (!issueKey) throw new ApiError(400, 'Thiếu issueKey')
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

    const preview = await buildActionDryRunPreview({
      issueKey,
      actionKind,
      folderKey: typeof body.folderKey === 'string' ? body.folderKey : undefined,
      repoId: typeof body.repoId === 'string' ? body.repoId : undefined,
      sourceBranch: typeof body.sourceBranch === 'string' ? body.sourceBranch : undefined,
      targetBranch: typeof body.targetBranch === 'string' ? body.targetBranch : undefined,
      mrUrls: Array.isArray(body.mrUrls) ? body.mrUrls.map((u) => String(u)) : undefined,
      impactedModulesNote:
        typeof body.impactedModulesNote === 'string' ? body.impactedModulesNote : undefined,
      summaryPoints: Array.isArray(body.summaryPoints)
        ? body.summaryPoints.map((s) => String(s))
        : undefined,
    })
    res.json(preview)
  } catch (error) {
    next(error)
  }
})

workflowRouter.post('/actions/start-task', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const issueKey = typeof body.issueKey === 'string' ? body.issueKey.trim() : ''
    if (!issueKey) throw new ApiError(400, 'Thiếu issueKey')
    const result = await startWorkflowTask({
      issueKey,
      createBranches: body.createBranches === true,
      repoIds: Array.isArray(body.repoIds) ? body.repoIds.map((r) => String(r)) : undefined,
      branchNamesByRepo:
        body.branchNamesByRepo && typeof body.branchNamesByRepo === 'object' && !Array.isArray(body.branchNamesByRepo)
          ? (body.branchNamesByRepo as Record<string, string>)
          : undefined,
      isHotfix: typeof body.isHotfix === 'boolean' ? body.isHotfix : undefined,
    })
    res.json(result)
  } catch (error) {
    next(error)
  }
})

workflowRouter.post('/actions/complete-subtask', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const issueKey = typeof body.issueKey === 'string' ? body.issueKey.trim() : ''
    if (!issueKey) throw new ApiError(400, 'Thiếu issueKey')
    const result = await completeSubtaskAction({
      issueKey,
      folderKey: typeof body.folderKey === 'string' ? body.folderKey : undefined,
      alsoHandoffParentStory: body.alsoHandoffParentStory === true,
      commentOverride: typeof body.commentOverride === 'string' ? body.commentOverride : undefined,
      reviewerUsername:
        typeof body.reviewerUsername === 'string' || body.reviewerUsername === null
          ? body.reviewerUsername
          : undefined,
      overrideSubtaskGate: body.overrideSubtaskGate === true,
      overrideVerification: body.overrideVerification === true,
      overrideReason: typeof body.overrideReason === 'string' ? body.overrideReason : undefined,
      skipStepIds: Array.isArray(body.skipStepIds) ? body.skipStepIds.map((x) => String(x)) : undefined,
    })
    res.json(result)
  } catch (error) {
    next(error)
  }
})

workflowRouter.post('/actions/handoff-qc', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const issueKey = typeof body.issueKey === 'string' ? body.issueKey.trim() : ''
    if (!issueKey) throw new ApiError(400, 'Thiếu issueKey')
    const result = await handoffStoryToQcAction({
      issueKey,
      folderKey: typeof body.folderKey === 'string' ? body.folderKey : undefined,
      commentOverride: typeof body.commentOverride === 'string' ? body.commentOverride : undefined,
      reviewerUsername:
        typeof body.reviewerUsername === 'string' || body.reviewerUsername === null
          ? body.reviewerUsername
          : undefined,
      overrideSubtaskGate: body.overrideSubtaskGate === true,
      overrideVerification: body.overrideVerification === true,
      overrideReason: typeof body.overrideReason === 'string' ? body.overrideReason : undefined,
      skipStepIds: Array.isArray(body.skipStepIds) ? body.skipStepIds.map((x) => String(x)) : undefined,
    })
    res.json(result)
  } catch (error) {
    next(error)
  }
})

workflowRouter.post('/actions/promote-staging', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const issueKey = typeof body.issueKey === 'string' ? body.issueKey.trim() : ''
    const tagName = typeof body.tagName === 'string' ? body.tagName.trim() : ''
    if (!issueKey || !tagName) {
      throw new ApiError(400, 'Thiếu issueKey hoặc tagName')
    }
    const result = await promoteToStagingAction({
      issueKey,
      tagName,
      repoIds: Array.isArray(body.repoIds) ? body.repoIds.map((x) => String(x)) : undefined,
      mrUrls: Array.isArray(body.mrUrls) ? body.mrUrls.map((x) => String(x)) : undefined,
      notes: typeof body.notes === 'string' ? body.notes : undefined,
      commentOverride: typeof body.commentOverride === 'string' ? body.commentOverride : undefined,
      folderKey: typeof body.folderKey === 'string' ? body.folderKey : undefined,
      skipStepIds: Array.isArray(body.skipStepIds) ? body.skipStepIds.map((x) => String(x)) : undefined,
    })
    res.json(result)
  } catch (error) {
    next(error)
  }
})
