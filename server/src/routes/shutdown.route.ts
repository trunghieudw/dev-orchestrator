import { Router } from 'express'
import { z } from 'zod'
import { ApiError } from '../utils/http'
import {
  completeShutdown,
  deferShutdownReminders,
  getShutdownStatus,
  stopAllRunningTimers,
} from '../services/shutdown.service'

export const shutdownRouter = Router()

const completeSchema = z.object({
  nextMorningTitle: z.string().trim().max(300).optional(),
  nextMorningBody: z.string().trim().max(2000).optional(),
  linkedIssueKey: z.string().trim().max(40).nullable().optional(),
  stopRunningTimers: z.boolean().optional().default(true),
})

shutdownRouter.get('/status', async (_req, res, next) => {
  try {
    res.json(await getShutdownStatus())
  } catch (error) {
    next(error)
  }
})

shutdownRouter.post('/stop-timers', async (_req, res, next) => {
  try {
    res.json(await stopAllRunningTimers())
  } catch (error) {
    next(error)
  }
})

shutdownRouter.post('/defer-reminders', async (_req, res, next) => {
  try {
    res.json(await deferShutdownReminders())
  } catch (error) {
    next(error)
  }
})

shutdownRouter.post('/complete', async (req, res, next) => {
  try {
    const body = completeSchema.parse(req.body ?? {})
    res.json(await completeShutdown(body))
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ApiError(400, 'Dữ liệu chốt ngày không hợp lệ', error.flatten()))
      return
    }
    next(error)
  }
})
