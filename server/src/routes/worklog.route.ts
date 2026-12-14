import { Router } from 'express'
import { z } from 'zod'
import { ApiError } from '../utils/http'
import { withActiveSubmission } from '../utils/active-submissions'
import { formatJiraDcTimestamp, tryParseDuration } from '../utils/jira-time'
import {
  addComment,
  addWorklog,
  applyPostWorklogHandoff,
  deleteWorklog,
  executeDirectHandoff,
  getTransitions,
  getWorklogs,
  prepareAutoEstimate,
  searchAssignableUsers,
  updateWorklog,
} from '../services/jira.service'
import { invalidateActivityCache } from '../services/activity.service'
import { invalidateLeaderBoardCache, invalidateLeaderComplianceCache } from '../services/leader-board.service'
import { getTaskCommits, getTaskQaHandoff } from '../services/git.service'
import { buildTaskApiEvidence } from '../services/api-test.service'
import { applyTimerAction, listTimers } from '../services/timer.service'

export const worklogRouter = Router()
export const gitCommitsRouter = Router()
export const timerRouter = Router()

const assigneeTargetSchema = z
  .object({
    name: z.string().trim().max(120).nullable().optional(),
    accountId: z.string().trim().max(120).nullable().optional(),
    displayName: z.string().trim().max(160).nullable().optional(),
  })
  .optional()

const worklogBodySchema = z
  .object({
    timeSpent: z.string().trim().max(40).optional(),
    timeSpentSeconds: z.number().int().positive().optional(),
    started: z.string().trim().min(1).max(40),
    comment: z.string().max(10000).optional().default(''),
    adjustEstimate: z.enum(['auto', 'leave', 'new']),
    newEstimate: z.string().trim().max(40).optional(),
    transitionId: z.string().trim().regex(/^\d+$/).optional(),
    autoEstimateIfMissing: z.boolean().optional().default(false),
    assignToReporter: z.boolean().optional().default(false),
    assignee: assigneeTargetSchema,
    alsoPostComment: z.boolean().optional().default(false),
    commentBody: z.string().max(10000).optional(),
  })
  .superRefine((value, ctx) => {
    if (!value.timeSpent?.trim() && value.timeSpentSeconds == null) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Cần timeSpent hoặc timeSpentSeconds', path: ['timeSpent'] })
    }
    if (value.adjustEstimate === 'new' && !value.newEstimate?.trim()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Cần newEstimate khi adjustEstimate=new', path: ['newEstimate'] })
    }
  })

const worklogEditSchema = z
  .object({
    timeSpent: z.string().trim().max(40).optional(),
    timeSpentSeconds: z.number().int().positive().optional(),
    started: z.string().trim().min(1).max(40),
    comment: z.string().max(10000).optional().default(''),
    adjustEstimate: z.enum(['auto', 'leave', 'new']).optional().default('auto'),
    newEstimate: z.string().trim().max(40).optional(),
  })
  .superRefine((value, ctx) => {
    if (!value.timeSpent?.trim() && value.timeSpentSeconds == null) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Cần timeSpent hoặc timeSpentSeconds', path: ['timeSpent'] })
    }
    if (value.adjustEstimate === 'new' && !value.newEstimate?.trim()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Cần newEstimate khi adjustEstimate=new', path: ['newEstimate'] })
    }
  })

function reject(error: unknown, next: (error: unknown) => void) {
  if (error instanceof ApiError) {
    next(error)
    return
  }
  if (error instanceof z.ZodError) {
    next(new ApiError(400, 'Dữ liệu worklog không hợp lệ', error.flatten()))
    return
  }
  if (error instanceof Error && /không hợp lệ|lớn hơn 0/.test(error.message)) {
    next(new ApiError(400, error.message))
    return
  }
  next(error)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Lỗi không xác định'
}

function parseStarted(input: string): Date {
  const trimmed = input.trim()
  const local = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(trimmed)
  if (local) {
    const year = Number(local[1])
    const month = Number(local[2])
    const day = Number(local[3])
    const hour = Number(local[4])
    const minute = Number(local[5])
    const second = Number(local[6] ?? 0)
    const fraction = local[7]
    const ms = fraction ? Number(fraction.padEnd(3, '0')) : 0
    const date = new Date(year, month - 1, day, hour, minute, second, ms)
    if (
      Number.isNaN(date.getTime()) ||
      date.getFullYear() !== year ||
      date.getMonth() !== month - 1 ||
      date.getDate() !== day ||
      date.getHours() !== hour ||
      date.getMinutes() !== minute
    ) {
      throw new ApiError(400, 'started không hợp lệ')
    }
    return date
  }
  const normalized = trimmed.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')
  const date = new Date(normalized)
  if (Number.isNaN(date.getTime())) throw new ApiError(400, 'started không hợp lệ')
  return date
}

worklogRouter.get('/tasks/:key/worklogs', async (req, res, next) => {
  try {
    const data = await getWorklogs(req.params.key)
    let transitions: Awaited<ReturnType<typeof getTransitions>> = []
    let transitionError: string | null = null
    try {
      transitions = await getTransitions(req.params.key)
    } catch (error) {
      transitionError = errorMessage(error)
    }
    res.json({ ...data, transitions, transitionError })
  } catch (error) {
    reject(error, next)
  }
})

worklogRouter.post('/tasks/:key/worklogs', async (req, res, next) => {
  try {
    const body = worklogBodySchema.parse(req.body)
    const seconds = body.timeSpent?.trim() ? tryParseDuration(body.timeSpent) : { ok: true as const, seconds: body.timeSpentSeconds! }
    if (!seconds.ok) throw new ApiError(400, seconds.error)
    if (body.adjustEstimate === 'new') {
      const estimate = tryParseDuration(body.newEstimate ?? '')
      if (!estimate.ok) throw new ApiError(400, estimate.error)
    }
    const qaBody = (body.commentBody ?? body.comment).trim()
    if (body.alsoPostComment && !qaBody) throw new ApiError(400, 'Nội dung comment QA trống')

    const started = formatJiraDcTimestamp(parseStarted(body.started))
    const warnings: string[] = []

    const payload = await withActiveSubmission(async () => {
      let autoEstimated: { applied: boolean; estimate?: string } = { applied: false }
      if (body.autoEstimateIfMissing) {
        const est = await prepareAutoEstimate(req.params.key, seconds.seconds)
        autoEstimated = { applied: est.applied, estimate: est.estimate }
        if (est.warning) warnings.push(est.warning)
      }

      const worklog = await addWorklog(req.params.key, {
        timeSpentSeconds: seconds.seconds,
        started,
        comment: body.comment,
        adjustEstimate: body.adjustEstimate,
        newEstimate: body.adjustEstimate === 'new' ? body.newEstimate?.trim() : undefined,
      })

      const handoff = await applyPostWorklogHandoff(req.params.key, {
        transitionId: body.transitionId,
        assignToReporter: body.assignToReporter,
        assignee: body.assignee,
      })
      warnings.push(...handoff.warnings)
      let comment: { ok: true } | { ok: false; error: string } | null = null

      if (body.alsoPostComment) {
        try {
          await addComment(req.params.key, qaBody)
          comment = { ok: true }
        } catch (error) {
          const message = errorMessage(error)
          comment = { ok: false, error: message }
          warnings.push(`Worklog đã ghi nhưng không thêm comment: ${message}`)
        }
      }

      return {
        worklog,
        transition: handoff.transition,
        assigned: handoff.assigned,
        autoEstimated,
        comment,
        warnings,
      }
    })

    res.json(payload)
    invalidateActivityCache()
    invalidateLeaderBoardCache()
    invalidateLeaderComplianceCache()
  } catch (error) {
    reject(error, next)
  }
})

worklogRouter.put('/tasks/:key/worklogs/:worklogId', async (req, res, next) => {
  try {
    const body = worklogEditSchema.parse(req.body ?? {})
    const seconds = body.timeSpent?.trim() ? tryParseDuration(body.timeSpent) : { ok: true as const, seconds: body.timeSpentSeconds! }
    if (!seconds.ok) throw new ApiError(400, seconds.error)
    if (body.adjustEstimate === 'new') {
      const estimate = tryParseDuration(body.newEstimate ?? '')
      if (!estimate.ok) throw new ApiError(400, estimate.error)
    }
    const started = formatJiraDcTimestamp(parseStarted(body.started))
    const worklog = await updateWorklog(req.params.key, req.params.worklogId, {
      timeSpentSeconds: seconds.seconds,
      started,
      comment: body.comment,
      adjustEstimate: body.adjustEstimate,
      newEstimate: body.adjustEstimate === 'new' ? body.newEstimate?.trim() : undefined,
    })
    invalidateActivityCache()
    invalidateLeaderBoardCache()
    invalidateLeaderComplianceCache()
    res.json({ worklog })
  } catch (error) {
    reject(error, next)
  }
})

worklogRouter.delete('/tasks/:key/worklogs/:worklogId', async (req, res, next) => {
  try {
    await withActiveSubmission(() => deleteWorklog(req.params.key, req.params.worklogId))
    invalidateActivityCache()
    invalidateLeaderBoardCache()
    invalidateLeaderComplianceCache()
    res.json({ ok: true })
  } catch (error) {
    reject(error, next)
  }
})

worklogRouter.get('/tasks/:key/assignable-users', async (req, res, next) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 80) : ''
    const users = await searchAssignableUsers(req.params.key, q)
    res.json({ users })
  } catch (error) {
    reject(error, next)
  }
})

const directHandoffSchema = z.object({
  commentBody: z.string().trim().max(10000).optional(),
  transitionId: z.string().trim().regex(/^\d+$/).optional(),
  autoTransition: z.boolean().optional(),
  assignToReporter: z.boolean().optional(),
  assignee: assigneeTargetSchema,
})

worklogRouter.post('/tasks/:key/handoff', async (req, res, next) => {
  try {
    const body = directHandoffSchema.parse(req.body ?? {})
    const result = await executeDirectHandoff(req.params.key, body)
    invalidateActivityCache()
    invalidateLeaderBoardCache()
    res.json(result)
  } catch (error) {
    reject(error, next)
  }
})

gitCommitsRouter.get('/tasks/:key/commits', async (req, res, next) => {
  try {
    res.json(await getTaskCommits(req.params.key))
  } catch (error) {
    reject(error, next)
  }
})

gitCommitsRouter.get('/tasks/:key/qa-handoff', async (req, res, next) => {
  try {
    const summary = typeof req.query.summary === 'string' ? req.query.summary.slice(0, 300) : ''
    const includeApiSnippets = req.query.includeApiSnippets === 'true' || req.query.includeApiSnippets === '1'
    let apiEvidence = null
    try {
      apiEvidence = await buildTaskApiEvidence(req.params.key, includeApiSnippets)
    } catch {
      apiEvidence = null
    }
    res.json(await getTaskQaHandoff(req.params.key, summary, { apiEvidence }))
  } catch (error) {
    reject(error, next)
  }
})

timerRouter.get('/', async (_req, res, next) => {
  try {
    res.json({ timers: await listTimers() })
  } catch (error) {
    next(error)
  }
})

const timerActionSchema = z.enum(['start', 'pause', 'reset'])

timerRouter.post('/:key/:action', async (req, res, next) => {
  try {
    const action = timerActionSchema.parse(req.params.action)
    res.json(await applyTimerAction(req.params.key, action))
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ApiError(400, 'Hành động timer không hợp lệ', error.flatten()))
      return
    }
    reject(error, next)
  }
})
