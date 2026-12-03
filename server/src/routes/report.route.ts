import { Router } from 'express'
import { z } from 'zod'
import { getActivityReport } from '../services/activity.service'
import { readDailyConfig } from '../services/daily-config.service'
import { getMyActiveSprintTasks, getMyWorklogsByRange } from '../services/jira.service'
import { ApiError } from '../utils/http'
import { addIsoDays, isIsoDate } from '../utils/jira-sprint'

export const reportRouter = Router()

const dateQuery = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

const worklogQuerySchema = z.object({
  date: dateQuery.optional(),
  from: dateQuery.optional(),
  to: dateQuery.optional(),
})

function reject(error: unknown, next: (error: unknown) => void) {
  if (error instanceof ApiError || error instanceof z.ZodError) {
    next(error)
    return
  }
  next(error)
}

function weekdayOf(isoDate: string): number {
  const [year, month, day] = isoDate.split('-').map(Number)
  return new Date(year, month - 1, day).getDay()
}

function inclusiveDates(from: string, to: string): string[] {
  const dates: string[] = []
  let cursor = from
  while (cursor <= to && dates.length < 121) {
    dates.push(cursor)
    if (cursor === to) break
    const next = addIsoDays(cursor, 1)
    if (!next) break
    cursor = next
  }
  return dates
}

reportRouter.get('/worklogs', async (req, res, next) => {
  try {
    const query = worklogQuerySchema.parse({
      date: typeof req.query.date === 'string' ? req.query.date : undefined,
      from: typeof req.query.from === 'string' ? req.query.from : undefined,
      to: typeof req.query.to === 'string' ? req.query.to : undefined,
    })
    let from = query.date ?? query.from
    let to = query.date ?? query.to
    if (!query.date && ((query.from && !query.to) || (!query.from && query.to))) {
      throw new ApiError(400, 'Cần cả from và to')
    }
    if (!from || !to) {
      const today = new Date()
      const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
      from = iso
      to = iso
    }
    if (!isIsoDate(from) || !isIsoDate(to) || from > to) throw new ApiError(400, 'Khoảng ngày không hợp lệ')
    const dates = inclusiveDates(from, to)
    if (dates.length === 0 || dates.length > 120) throw new ApiError(400, 'Khoảng ngày tối đa 120 ngày')

    const [grouped, config] = await Promise.all([getMyWorklogsByRange(from, to), readDailyConfig()])
    const targetSeconds = Math.round(config.dailyTargetHours * 3600)
    const days = dates.map((date) => {
      const bucket = grouped[date]
      const totalSeconds = bucket?.totalSeconds ?? 0
      const isSkipDate = config.skipDates.includes(date)
      const isWorkDay = config.workDays.includes(weekdayOf(date))
      const workable = isWorkDay && !isSkipDate
      return {
        date,
        totalSeconds,
        targetSeconds,
        missingSeconds: workable ? Math.max(0, targetSeconds - totalSeconds) : 0,
        isWorkDay,
        isSkipDate,
        entries: bucket?.entries ?? [],
      }
    })
    res.json({
      from,
      to,
      dailyTargetHours: config.dailyTargetHours,
      targetSeconds,
      days,
    })
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ApiError(400, 'Query không hợp lệ', error.flatten()))
      return
    }
    reject(error, next)
  }
})

reportRouter.get('/sprint', async (_req, res, next) => {
  try {
    res.json(await getMyActiveSprintTasks())
  } catch (error) {
    reject(error, next)
  }
})

reportRouter.get('/activity', async (req, res, next) => {
  try {
    const refresh = req.query.refresh === '1' || req.query.refresh === 'true'
    res.json(await getActivityReport({ refresh }))
  } catch (error) {
    reject(error, next)
  }
})
