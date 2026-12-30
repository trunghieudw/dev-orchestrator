import { Router } from 'express'
import { z } from 'zod'
import {
  getCurrentWorkspaceProviderBinding,
  saveGoogleBridgeConfig,
  setCurrentWorkspaceProviderBinding,
  toPublicGoogleBridgeConfigView,
} from '../services/google-bridge-config.service'
import { googleHubService } from '../services/google-hub.service'
import { googleOAuthService } from '../services/google-oauth.service'
import { ApiError } from '../utils/http'

export const googleBridgeRouter = Router()
export const workspaceProvidersRouter = Router()

const configPatchSchema = z.object({
  enabled: z.boolean().optional(),
  oauthClientId: z.string().trim().max(240).optional(),
  oauthClientSecret: z.string().trim().max(240).optional(),
  clearOauthClientSecret: z.boolean().optional(),
  appModeHint: z.enum(['testing', 'production']).optional(),
  sheets: z
    .object({
      spreadsheetId: z.string().trim().max(160).optional(),
      sheetTabName: z.string().trim().min(1).max(100).optional(),
      headerRow: z.number().int().min(1).max(20).optional(),
      columns: z
        .object({
          taskId: z.string().trim().max(4).optional(),
          title: z.string().trim().max(4).optional(),
          status: z.string().trim().max(4).optional(),
          priorityScore: z.string().trim().max(4).optional(),
          branchPrTag: z.string().trim().max(4).optional(),
          acNotes: z.string().trim().max(4).optional(),
          docSectionRef: z.string().trim().max(4).optional(),
        })
        .optional(),
      dorColumns: z
        .object({
          objectiveAndNonScope: z.string().trim().max(4).optional(),
          targetFilesOrModules: z.string().trim().max(4).optional(),
          acceptanceCriteriaAndEdgeCases: z.string().trim().max(4).optional(),
          agentMode: z.string().trim().max(4).optional(),
        })
        .optional(),
    })
    .optional(),
  docs: z
    .object({
      specDocId: z.string().trim().max(160).optional(),
      appendProgressLog: z.boolean().optional(),
    })
    .optional(),
  sanitizer: z
    .object({
      strictBlockOnResidualSecret: z.boolean().optional(),
      blockedPatterns: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
    })
    .optional(),
})

googleBridgeRouter.get('/config', (_req, res, next) => {
  try {
    res.json({
      config: toPublicGoogleBridgeConfigView(),
      providerBinding: getCurrentWorkspaceProviderBinding(),
    })
  } catch (err) {
    next(err)
  }
})

googleBridgeRouter.put('/config', async (req, res, next) => {
  try {
    const patch = configPatchSchema.parse(req.body ?? {})
    const config = await saveGoogleBridgeConfig(patch)
    googleHubService.invalidateCache()
    res.json({
      config,
      providerBinding: getCurrentWorkspaceProviderBinding(),
    })
  } catch (err) {
    if (err instanceof z.ZodError) {
      next(new ApiError(400, 'Cấu hình Google Bridge không hợp lệ', err.flatten()))
      return
    }
    next(err)
  }
})

googleBridgeRouter.get('/auth/status', async (_req, res, next) => {
  try {
    res.json(await googleOAuthService.getAuthStatus())
  } catch (err) {
    next(err)
  }
})

googleBridgeRouter.post('/auth/start', async (_req, res, next) => {
  try {
    const started = await googleOAuthService.startInteractiveOAuth()
    res.json(started)
  } catch (err) {
    next(err)
  }
})

googleBridgeRouter.post('/auth/disconnect', async (_req, res, next) => {
  try {
    await googleOAuthService.disconnect()
    googleHubService.invalidateCache()
    res.json(await googleOAuthService.getAuthStatus())
  } catch (err) {
    next(err)
  }
})

workspaceProvidersRouter.get('/current', (_req, res, next) => {
  try {
    res.json(getCurrentWorkspaceProviderBinding())
  } catch (err) {
    next(err)
  }
})

workspaceProvidersRouter.put('/current', async (req, res, next) => {
  try {
    const body = z
      .object({
        provider: z.enum(['atlassian', 'google_workspace']),
      })
      .parse(req.body ?? {})
    const binding = await setCurrentWorkspaceProviderBinding(body.provider)
    googleHubService.invalidateCache()
    res.json(binding)
  } catch (err) {
    if (err instanceof z.ZodError) {
      next(new ApiError(400, 'Loại Workspace Provider không hợp lệ', err.flatten()))
      return
    }
    next(err)
  }
})

googleBridgeRouter.get('/backlog', async (req, res, next) => {
  try {
    const refresh = req.query.refresh === '1' || req.query.refresh === 'true'
    res.json(await googleHubService.listBacklog({ refresh }))
  } catch (err) {
    next(err)
  }
})

googleBridgeRouter.post('/tasks/:taskId/pull-spec', async (req, res, next) => {
  try {
    const taskId = String(req.params.taskId ?? '').trim()
    if (!taskId) throw new ApiError(400, 'Thiếu taskId')
    const body = z
      .object({
        originKind: z.enum(['atlassian', 'jira', 'confluence', 'google_workspace', 'local']).optional(),
        refreshBacklog: z.boolean().optional(),
      })
      .parse(req.body ?? {})
    res.json(await googleHubService.pullTaskSpecToTaskPack(taskId, body))
  } catch (err) {
    if (err instanceof z.ZodError) {
      next(new ApiError(400, 'Tham số pull-spec không hợp lệ', err.flatten()))
      return
    }
    next(err)
  }
})

const syncResultSchema = z.object({
  dryRun: z.boolean().optional().default(true),
  status: z.string().trim().max(80).optional(),
  branchPrTag: z.string().trim().max(300).optional(),
  acNotes: z.string().trim().max(10_000).optional(),
  progressSummary: z.string().trim().max(2000).optional(),
  appendDocLog: z.boolean().optional(),
  originKind: z.enum(['atlassian', 'jira', 'confluence', 'google_workspace', 'local']).optional(),
  skipStepIds: z.array(z.enum(['sheets_update', 'docs_append'])).max(5).optional(),
})

googleBridgeRouter.post('/tasks/:taskId/sync-result', async (req, res, next) => {
  try {
    const taskId = String(req.params.taskId ?? '').trim()
    if (!taskId) throw new ApiError(400, 'Thiếu taskId')
    const body = syncResultSchema.parse(req.body ?? {})
    if (body.dryRun) {
      res.json(await googleHubService.syncTaskResult(taskId, body, { dryRun: true }))
    } else {
      res.json(await googleHubService.syncTaskResult(taskId, body, { dryRun: false }))
    }
  } catch (err) {
    if (err instanceof z.ZodError) {
      next(new ApiError(400, 'Dữ liệu sync-result không hợp lệ', err.flatten()))
      return
    }
    next(err)
  }
})
