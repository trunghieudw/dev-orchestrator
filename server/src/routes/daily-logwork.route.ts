import { Router } from 'express'
import { z } from 'zod'
import { ApiError } from '../utils/http'
import { localDateString, tryParseDuration } from '../utils/jira-time'
import { readDailyConfig, writeDailyConfig } from '../services/daily-config.service'
import { buildDailyPlan, executeBatchLogwork, listHistory, undoBatch } from '../services/daily-logwork.service'
import { invalidateActivityCache } from '../services/activity.service'
import { invalidateLeaderBoardCache, invalidateLeaderComplianceCache } from '../services/leader-board.service'
import { getSchedulerStatus } from '../services/scheduler.service'

export const dailyLogworkRouter = Router()

const entrySchema = z.object({
  issueKey: z.string().trim().min(1).max(40),
  timeSpent: z.string().trim().max(40).optional(),
  timeSpentSeconds: z.number().positive().optional(),
  started: z.string().trim().min(1).max(40),
  comment: z.string().max(10000).optional().default(''),
  adjustEstimate: z.enum(['auto', 'leave', 'new']).optional(),
  newEstimate: z.string().trim().max(40).optional(),
  enabled: z.boolean().optional().default(true),
  sourceNoteId: z.string().trim().min(1).max(80).optional(),
  autoEstimateIfMissing: z.boolean().optional().default(false),
  autoHandoff: z.boolean().optional().default(false),
})

const submitSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  allowOverTarget: z.boolean().optional().default(false),
  entries: z.array(entrySchema).min(1).max(40),
})

function reject(error: unknown, next: (error: unknown) => void) {
  if (error instanceof ApiError || error instanceof z.ZodError) {
    next(error)
    return
  }
  if (error instanceof Error && /không hợp lệ|lớn hơn 0|started/.test(error.message)) {
    next(new ApiError(400, error.message))
    return
  }
  next(error)
}

dailyLogworkRouter.get('/plan', async (req, res, next) => {
  try {
    const date = typeof req.query.date === 'string' && req.query.date ? req.query.date : localDateString(new Date())
    res.json(await buildDailyPlan(date))
  } catch (error) {
    reject(error, next)
  }
})

dailyLogworkRouter.post('/submit', async (req, res, next) => {
  try {
    const body = submitSchema.parse(req.body)
    const selected = body.entries.filter((entry) => entry.enabled !== false)
    if (selected.length === 0) throw new ApiError(400, 'Chưa chọn dòng nào để ghi')
    const entries = selected.map((entry) => {
      const parsed = entry.timeSpent?.trim() ? tryParseDuration(entry.timeSpent) : null
      const seconds = parsed ? (parsed.ok ? parsed.seconds : null) : entry.timeSpentSeconds
      if (parsed && !parsed.ok) throw new ApiError(400, `${entry.issueKey}: ${parsed.error}`)
      if (seconds == null) throw new ApiError(400, `${entry.issueKey}: thiếu thời gian`)
      return {
        issueKey: entry.issueKey,
        timeSpentSeconds: seconds,
        started: entry.started,
        comment: entry.comment,
        adjustEstimate: entry.adjustEstimate,
        newEstimate: entry.newEstimate,
        sourceNoteId: entry.sourceNoteId,
        autoEstimateIfMissing: entry.autoEstimateIfMissing,
        autoHandoff: entry.autoHandoff,
      }
    })
    const run = await executeBatchLogwork(body.date, entries, { allowOverTarget: body.allowOverTarget, mode: 'manual' })
    invalidateActivityCache()
    invalidateLeaderBoardCache()
    invalidateLeaderComplianceCache()
    res.json(run)
  } catch (error) {
    reject(error, next)
  }
})

dailyLogworkRouter.post('/undo/:runId', async (req, res, next) => {
  try {
    const run = await undoBatch(req.params.runId)
    invalidateActivityCache()
    invalidateLeaderBoardCache()
    invalidateLeaderComplianceCache()
    res.json(run)
  } catch (error) {
    reject(error, next)
  }
})

dailyLogworkRouter.get('/config', async (_req, res, next) => {
  try {
    res.json(await readDailyConfig())
  } catch (error) {
    reject(error, next)
  }
})

dailyLogworkRouter.put('/config', async (req, res, next) => {
  try {
    const updated = await writeDailyConfig(req.body)
    invalidateActivityCache()
    res.json(updated)
  } catch (error) {
    reject(error, next)
  }
})

dailyLogworkRouter.get('/history', async (_req, res, next) => {
  try {
    res.json({ runs: await listHistory() })
  } catch (error) {
    reject(error, next)
  }
})

dailyLogworkRouter.get('/scheduler-status', async (_req, res, next) => {
  try {
    res.json(await getSchedulerStatus())
  } catch (error) {
    reject(error, next)
  }
})
