import { Router } from 'express'
import { z } from 'zod'
import { leaderModeConfigSchema } from '../config'
import { ApiError } from '../utils/http'
import {
  dispatchTriageTask,
  executeLeaderQuickAction,
  getLeaderBoard,
  getLeaderCapabilities,
  getLeaderLogworkCompliance,
  getLeaderStandupDigest,
  invalidateLeaderCaches,
  listJiraPriorities,
  searchLeaderUsers,
} from '../services/leader-board.service'
import type { LeaderBoardFilter } from '../utils/leader-board'
import { getTransitions } from '../services/jira.service'
import { readLeaderConfig, resolveEffectiveProjectKey, updateLeaderConfig } from '../services/leader-config.service'

export const leaderRouter = Router()

const refreshFlag = (raw: unknown): boolean => raw === '1' || raw === 'true'

const boardFilterSchema = z.enum(['all', 'action', 'stale', 'overdue']).default('all')
const digestModeSchema = z.enum(['standup', 'eod']).default('standup')

const dispatchBodySchema = z.object({
  assigneeUsername: z.string().trim().min(1, 'Cần chọn thành viên nhận việc').max(120),
  priorityName: z.string().trim().max(60).optional(),
  dueDate: z
    .string()
    .trim()
    .refine((value) => value === '' || /^\d{4}-\d{2}-\d{2}$/.test(value), 'Due Date phải có định dạng YYYY-MM-DD')
    .optional(),
  transitionId: z.string().trim().regex(/^\d+$/, 'transitionId không hợp lệ').optional(),
  note: z.string().trim().max(5000).optional(),
})

const quickActionBodySchema = z
  .object({
    action: z.enum(['reassign', 'transition']),
    assigneeUsername: z.string().trim().max(120).optional(),
    transitionId: z.string().trim().max(40).optional(),
    note: z.string().trim().max(5000).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.action === 'reassign' && !value.assigneeUsername?.trim()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Cần assigneeUsername khi action=reassign', path: ['assigneeUsername'] })
    }
    if (value.action === 'transition' && !/^\d+$/.test(value.transitionId?.trim() ?? '')) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Cần transitionId hợp lệ khi action=transition', path: ['transitionId'] })
    }
  })

const configPatchSchema = leaderModeConfigSchema.partial()

function reject(error: unknown, next: (err: unknown) => void) {
  if (error instanceof ApiError) {
    next(error)
    return
  }
  if (error instanceof z.ZodError) {
    next(new ApiError(400, 'Dữ liệu Leader Board không hợp lệ', error.flatten()))
    return
  }
  if (error instanceof Error && /không hợp lệ|Cần |Bắt buộc/i.test(error.message)) {
    next(new ApiError(400, error.message))
    return
  }
  next(error)
}

leaderRouter.get('/config', async (_req, res, next) => {
  try {
    const config = await readLeaderConfig()
    const resolvedProjectKey = await resolveEffectiveProjectKey()
    res.json({ config, resolvedProjectKey })
  } catch (error) {
    reject(error, next)
  }
})

leaderRouter.put('/config', async (req, res, next) => {
  try {
    const patch = configPatchSchema.parse(req.body ?? {})
    const config = await updateLeaderConfig(patch)
    invalidateLeaderCaches()
    const capabilities = await getLeaderCapabilities({ refresh: true })
    res.json({ config, capabilities })
  } catch (error) {
    reject(error, next)
  }
})

leaderRouter.get('/capabilities', async (req, res, next) => {
  try {
    const projectKey = typeof req.query.projectKey === 'string' ? req.query.projectKey : undefined
    const refresh = refreshFlag(req.query.refresh)
    res.json(await getLeaderCapabilities({ projectKey, refresh }))
  } catch (error) {
    reject(error, next)
  }
})

leaderRouter.get('/board', async (req, res, next) => {
  try {
    const projectKey = typeof req.query.projectKey === 'string' ? req.query.projectKey : undefined
    const refresh = refreshFlag(req.query.refresh)
    const rawFilter = typeof req.query.filter === 'string' ? req.query.filter.trim().toLowerCase() : 'all'
    const filter: LeaderBoardFilter = boardFilterSchema.parse(rawFilter || 'all')
    res.json(await getLeaderBoard({ projectKey, refresh, filter }))
  } catch (error) {
    reject(error, next)
  }
})

leaderRouter.get('/logwork-compliance', async (req, res, next) => {
  try {
    const projectKey = typeof req.query.projectKey === 'string' ? req.query.projectKey : undefined
    const from = typeof req.query.from === 'string' ? req.query.from : undefined
    const to = typeof req.query.to === 'string' ? req.query.to : undefined
    const refresh = refreshFlag(req.query.refresh)
    res.json(await getLeaderLogworkCompliance({ projectKey, from, to, refresh }))
  } catch (error) {
    reject(error, next)
  }
})

leaderRouter.get('/standup-digest', async (req, res, next) => {
  try {
    const projectKey = typeof req.query.projectKey === 'string' ? req.query.projectKey : undefined
    const date = typeof req.query.date === 'string' ? req.query.date : undefined
    const rawMode = typeof req.query.mode === 'string' ? req.query.mode.trim().toLowerCase() : 'standup'
    const mode = digestModeSchema.parse(rawMode || 'standup')
    const refresh = refreshFlag(req.query.refresh)
    res.json(await getLeaderStandupDigest({ projectKey, date, mode, refresh }))
  } catch (error) {
    reject(error, next)
  }
})

leaderRouter.get('/users/search', async (req, res, next) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 80) : ''
    const projectKey = typeof req.query.projectKey === 'string' ? req.query.projectKey : undefined
    res.json({ users: await searchLeaderUsers(q, projectKey) })
  } catch (error) {
    reject(error, next)
  }
})

leaderRouter.get('/priorities', async (_req, res, next) => {
  try {
    res.json({ priorities: await listJiraPriorities() })
  } catch (error) {
    reject(error, next)
  }
})

leaderRouter.get('/tasks/:issueKey/transitions', async (req, res, next) => {
  try {
    res.json({ transitions: await getTransitions(req.params.issueKey) })
  } catch (error) {
    reject(error, next)
  }
})

leaderRouter.post('/triage/:issueKey/dispatch', async (req, res, next) => {
  try {
    const body = dispatchBodySchema.parse(req.body ?? {})
    res.json(await dispatchTriageTask(req.params.issueKey, body))
  } catch (error) {
    reject(error, next)
  }
})

leaderRouter.post('/tasks/:issueKey/quick-action', async (req, res, next) => {
  try {
    const body = quickActionBodySchema.parse(req.body ?? {})
    res.json(await executeLeaderQuickAction(req.params.issueKey, body))
  } catch (error) {
    reject(error, next)
  }
})
