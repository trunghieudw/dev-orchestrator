import { Router } from 'express'
import { z } from 'zod'
import { normalizeIssueKey } from '../config'
import { taskPipelineService, type TaskPipelineService } from '../services/task-pipeline.service'
import { ApiError } from '../utils/http'

const visibilitySchema = z.object({ visible: z.boolean() }).strict()

export function createPipelineRouter(service: TaskPipelineService = taskPipelineService): Router {
  const router = Router()

  router.get('/radar', async (req, res, next) => {
    try {
      const refresh = req.query.refresh === '1' || req.query.refresh === 'true'
      const fetch = req.query.fetch === '1' || req.query.fetch === 'true'
      res.json(await service.getRadar({ refresh, fetch }))
    } catch (error) {
      next(error)
    }
  })

  router.get('/summary', async (req, res, next) => {
    try {
      const refresh = req.query.refresh === '1' || req.query.refresh === 'true'
      res.json(await service.getSummary({ refresh }))
    } catch (error) {
      next(error)
    }
  })

  router.post('/tasks/:issueKey/refresh', async (req, res, next) => {
    try {
      const issueKey = normalizeIssueKey(String(req.params.issueKey ?? ''))
      if (!issueKey) throw new ApiError(400, 'Mã Jira không hợp lệ')
      const body = (req.body ?? {}) as { fetch?: boolean }
      const row = await service.refreshTask(issueKey, { fetch: body.fetch === true })
      if (!row) {
        res.status(404).json({ error: `Chưa có manifest theo dõi cho ${issueKey}`, status: 404 })
        return
      }
      res.json({ ok: true, row })
    } catch (error) {
      next(error)
    }
  })

  router.post('/visibility', (req, res, next) => {
    try {
      const body = visibilitySchema.parse(req.body ?? {})
      res.json(service.setVisibility(body.visible))
    } catch (error) {
      next(error)
    }
  })

  return router
}

export const pipelineRouter = createPipelineRouter()
