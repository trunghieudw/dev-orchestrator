import { Router } from 'express'
import { z } from 'zod'
import { ApiError } from '../utils/http'
import { localDateString } from '../utils/jira-time'
import {
  getMorningReport,
  pickAndStartIssue,
  writeDailyReportConfig,
  writeDailyReportDraft,
} from '../services/daily-report.service'

export const dailyReportRouter = Router()

const pickStartSchema = z.object({
  transitionId: z.string().trim().min(1).max(40).optional(),
})

function handleRouteError(error: unknown, next: (error: unknown) => void) {
  if (error instanceof ApiError || error instanceof z.ZodError) {
    next(error)
    return
  }
  if (error instanceof Error && /không hợp lệ|Mã issue/.test(error.message)) {
    next(new ApiError(400, error.message))
    return
  }
  next(error)
}

dailyReportRouter.get('/', async (req, res, next) => {
  try {
    const reportDate =
      typeof req.query.date === 'string' && req.query.date.trim()
        ? req.query.date.trim()
        : localDateString(new Date())
    const previousDate =
      typeof req.query.previousDate === 'string' && req.query.previousDate.trim()
        ? req.query.previousDate.trim()
        : undefined
    res.json(await getMorningReport({ reportDate, previousDate }))
  } catch (error) {
    handleRouteError(error, next)
  }
})

dailyReportRouter.put('/config', async (req, res, next) => {
  try {
    res.json(await writeDailyReportConfig(req.body))
  } catch (error) {
    handleRouteError(error, next)
  }
})

dailyReportRouter.put('/draft', async (req, res, next) => {
  try {
    res.json(await writeDailyReportDraft(req.body))
  } catch (error) {
    handleRouteError(error, next)
  }
})

dailyReportRouter.post('/pick-and-start/:key', async (req, res, next) => {
  try {
    const body = pickStartSchema.parse(req.body ?? {})
    res.json(await pickAndStartIssue(req.params.key, body.transitionId))
  } catch (error) {
    handleRouteError(error, next)
  }
})
