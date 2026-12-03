import { Router } from 'express'
import { z } from 'zod'
import { ApiError } from '../utils/http'
import type { AuditRange } from '../utils/task-audit'
import { cleanupTaskLocalBranch, getTaskAuditDetail, listDoneTasksAudit } from '../services/task-audit.service'

export const taskAuditRouter = Router()

const rangeSchema = z.enum(['7d', 'sprint', '30d'])

const cleanupBranchSchema = z.object({
  repoId: z.string().trim().min(1).max(60),
  branchName: z.string().trim().min(1).max(200),
})

function reject(error: unknown, next: (error: unknown) => void) {
  if (error instanceof ApiError || error instanceof z.ZodError) {
    next(error)
    return
  }
  if (error instanceof Error && /không hợp lệ/.test(error.message)) {
    next(new ApiError(400, error.message))
    return
  }
  next(error)
}

taskAuditRouter.get('/done', async (req, res, next) => {
  try {
    const rawRange = typeof req.query.range === 'string' ? req.query.range : '7d'
    const parsedRange = rangeSchema.safeParse(rawRange)
    const range: AuditRange = parsedRange.success ? parsedRange.data : '7d'
    const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 120) : undefined
    res.json(await listDoneTasksAudit(range, q))
  } catch (error) {
    reject(error, next)
  }
})

taskAuditRouter.get('/:key', async (req, res, next) => {
  try {
    res.json(await getTaskAuditDetail(req.params.key, { fetch: false }))
  } catch (error) {
    reject(error, next)
  }
})

taskAuditRouter.post('/:key/verify-staging', async (req, res, next) => {
  try {
    res.json(await getTaskAuditDetail(req.params.key, { fetch: true }))
  } catch (error) {
    reject(error, next)
  }
})

taskAuditRouter.post('/:key/cleanup-branch', async (req, res, next) => {
  try {
    const body = cleanupBranchSchema.parse(req.body ?? {})
    res.json(await cleanupTaskLocalBranch(req.params.key, body))
  } catch (error) {
    reject(error, next)
  }
})
