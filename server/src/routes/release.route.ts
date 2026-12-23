import { Router } from 'express'
import { z } from 'zod'
import { normalizeIssueKey } from '../config'
import {
  createBuildSubtasks,
  generateProdDeployPack,
  getReleaseReadiness,
  patchReleaseManifestProdFields,
  previewBuildSubtasks,
} from '../services/release-pack.service'
import { ApiError } from '../utils/http'

export const releaseRouter = Router()

const patchManifestProdSchema = z.object({
  previousProdTag: z.string().trim().max(80).nullable().optional(),
  qcTag: z.string().trim().max(80).nullable().optional(),
  releaseNotesInternal: z.string().max(4000).optional(),
  releaseNotesUser: z.string().max(4000).optional(),
  rollbackPlan: z.string().max(4000).optional(),
  riskLevel: z.enum(['low', 'medium', 'high']).optional(),
  hasDowntime: z.boolean().optional(),
  approvedByUser: z.boolean().optional(),
  migration: z
    .object({
      hasMigration: z.boolean().optional(),
      scripts: z.array(z.string().max(300)).max(30).optional(),
      rollbackSteps: z.string().max(4000).optional(),
    })
    .optional(),
  configChange: z
    .object({
      hasConfigChange: z.boolean().optional(),
      keys: z.array(z.string().max(120)).max(40).optional(),
      note: z.string().max(2000).optional(),
    })
    .optional(),
  servicePatch: z
    .object({
      serviceName: z.string().trim().min(1).max(120),
      repoId: z.string().trim().max(80).optional(),
      deployOrder: z.number().int().min(1).max(99).nullable().optional(),
      buildProfile: z.string().trim().max(100).optional(),
      deployTarget: z.string().trim().max(140).optional(),
      dependsOn: z.array(z.string().trim().max(120)).max(20).optional(),
      previousProdTag: z.string().trim().max(80).nullable().optional(),
      qcTag: z.string().trim().max(80).nullable().optional(),
      headCommitSha: z.string().trim().max(64).optional(),
    })
    .optional(),
})

releaseRouter.get('/readiness', async (req, res, next) => {
  try {
    const projectKey = typeof req.query.projectKey === 'string' ? req.query.projectKey.trim() : undefined
    const refresh = req.query.refresh === '1' || req.query.refresh === 'true'
    const selectedRaw = typeof req.query.issueKeys === 'string' ? req.query.issueKeys : ''
    const selectedIssueKeys = selectedRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    const result = await getReleaseReadiness({
      projectKey,
      refresh,
      selectedIssueKeys: selectedIssueKeys.length > 0 ? selectedIssueKeys : undefined,
    })
    res.json(result)
  } catch (error) {
    next(error)
  }
})

releaseRouter.patch('/manifest/:issueKey', async (req, res, next) => {
  try {
    const issueKey = normalizeIssueKey(req.params.issueKey ?? '')
    if (!issueKey) {
      throw new ApiError(400, `Mã Jira không hợp lệ: "${req.params.issueKey ?? ''}"`)
    }
    const patch = patchManifestProdSchema.parse(req.body ?? {})
    const manifest = await patchReleaseManifestProdFields(issueKey, patch)
    const readiness = await getReleaseReadiness({ refresh: true })
    res.json({ ok: true, manifest, readiness })
  } catch (error) {
    next(error)
  }
})

releaseRouter.post('/build-subtasks/preview', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const parentIssueKey = typeof body.parentIssueKey === 'string' ? body.parentIssueKey.trim() : ''
    if (!parentIssueKey) throw new ApiError(400, 'Thiếu parentIssueKey')
    const preview = await previewBuildSubtasks({
      parentIssueKey,
      issueKeys: Array.isArray(body.issueKeys) ? body.issueKeys.map((x) => String(x)) : undefined,
      serviceNames: Array.isArray(body.serviceNames) ? body.serviceNames.map((x) => String(x)) : undefined,
      projectKey: typeof body.projectKey === 'string' ? body.projectKey : undefined,
      releaseTitle: typeof body.releaseTitle === 'string' ? body.releaseTitle : undefined,
    })
    res.json(preview)
  } catch (error) {
    next(error)
  }
})

releaseRouter.post('/build-subtasks', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const parentIssueKey = typeof body.parentIssueKey === 'string' ? body.parentIssueKey.trim() : ''
    if (!parentIssueKey) throw new ApiError(400, 'Thiếu parentIssueKey')
    const result = await createBuildSubtasks({
      parentIssueKey,
      issueKeys: Array.isArray(body.issueKeys) ? body.issueKeys.map((x) => String(x)) : undefined,
      serviceNames: Array.isArray(body.serviceNames) ? body.serviceNames.map((x) => String(x)) : undefined,
      issueTypeId: typeof body.issueTypeId === 'string' ? body.issueTypeId : undefined,
      assigneeUsername: typeof body.assigneeUsername === 'string' ? body.assigneeUsername : undefined,
      inheritComponents: typeof body.inheritComponents === 'boolean' ? body.inheritComponents : true,
      inheritPriority: typeof body.inheritPriority === 'boolean' ? body.inheritPriority : true,
      releaseTitle: typeof body.releaseTitle === 'string' ? body.releaseTitle : undefined,
    })
    res.json(result)
  } catch (error) {
    next(error)
  }
})

releaseRouter.post('/prod-deploy-pack', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const result = await generateProdDeployPack({
      issueKeys: Array.isArray(body.issueKeys) ? body.issueKeys.map((x) => String(x)) : undefined,
      releaseTitle: typeof body.releaseTitle === 'string' ? body.releaseTitle : undefined,
      releaseWindowOverride:
        typeof body.releaseWindowOverride === 'string' ? body.releaseWindowOverride : undefined,
      publishToIssueKey: typeof body.publishToIssueKey === 'string' ? body.publishToIssueKey : undefined,
      projectKey: typeof body.projectKey === 'string' ? body.projectKey : undefined,
    })
    res.json(result)
  } catch (error) {
    next(error)
  }
})
