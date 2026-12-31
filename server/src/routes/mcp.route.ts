import { Router } from 'express'
import { z } from 'zod'
import { mcpOrchestratorService } from '../services/mcp-orchestrator.service'
import { ApiError } from '../utils/http'

export const mcpRouter = Router()

const configPatchSchema = z.object({
  enabled: z.boolean().optional(),
  autoSyncReportToSheets: z.boolean().optional(),
  worktreeBaseDir: z.string().trim().max(300).optional(),
  allowedAutoSafe: z.boolean().optional(),
})

const prepareWorktreeSchema = z.object({
  taskId: z.string().trim().min(1).max(64),
  repoId: z.string().trim().max(80).optional(),
  title: z.string().trim().max(240).optional(),
  baseRef: z.string().trim().max(120).optional(),
})

const reportTaskSchema = z.object({
  commitSha: z.string().trim().min(7).max(40),
  prUrl: z.string().trim().max(500).nullable().optional(),
  testsPassed: z.number().int().min(0),
  testsTotal: z.number().int().min(0),
  zeroLeakPassed: z.boolean(),
  verificationStatus: z.enum(['PASS', 'PARTIAL', 'BLOCKED']),
  summary: z.string().trim().max(2000).optional(),
  status: z.string().trim().max(80).optional(),
  branchPrTag: z.string().trim().max(300).optional(),
  syncToCloud: z.boolean().optional(),
})

const proposeLessonSchema = z.object({
  taskId: z.string().trim().min(1).max(64),
  title: z.string().trim().min(3).max(200),
  body: z.string().trim().min(10).max(8000),
  tags: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
  verificationStatus: z.enum(['PASS', 'PARTIAL', 'BLOCKED']),
  testsPassed: z.number().int().min(0),
  testsTotal: z.number().int().min(0),
  zeroLeakPassed: z.boolean(),
  buildPassed: z.boolean().optional(),
  desktopBuildPassed: z.boolean().optional(),
  commitSha: z.string().trim().min(7).max(40),
})

const createScheduleSchema = z.object({
  taskId: z.string().trim().min(1).max(64),
  scheduledAt: z.string().trim().max(64).optional(),
})

mcpRouter.get('/config', (_req, res, next) => {
  try {
    res.json(mcpOrchestratorService.getStateSnapshot())
  } catch (err) {
    next(err)
  }
})

mcpRouter.put('/config', async (req, res, next) => {
  try {
    const patch = configPatchSchema.parse(req.body ?? {})
    res.json(await mcpOrchestratorService.updateConfig(patch))
  } catch (err) {
    if (err instanceof z.ZodError) {
      next(new ApiError(400, 'Cấu hình MCP Orchestrator không hợp lệ', err.flatten()))
      return
    }
    next(err)
  }
})

mcpRouter.get('/tasks/ready', async (req, res, next) => {
  try {
    const refresh = req.query.refresh === '1' || req.query.refresh === 'true'
    res.json(await mcpOrchestratorService.getReadyTasksForMcp({ refresh }))
  } catch (err) {
    next(err)
  }
})

mcpRouter.get('/tasks/:taskId/context', async (req, res, next) => {
  try {
    const taskId = String(req.params.taskId ?? '').trim()
    res.json(await mcpOrchestratorService.buildTaskContextForMcp(taskId))
  } catch (err) {
    next(err)
  }
})

mcpRouter.get('/worktrees', async (_req, res, next) => {
  try {
    res.json(await mcpOrchestratorService.listWorktrees())
  } catch (err) {
    next(err)
  }
})

mcpRouter.post('/worktrees/prepare', async (req, res, next) => {
  try {
    const body = prepareWorktreeSchema.parse(req.body ?? {})
    res.json(await mcpOrchestratorService.prepareWorktreeForTask(body))
  } catch (err) {
    if (err instanceof z.ZodError) {
      next(new ApiError(400, 'Tham số prepare worktree không hợp lệ', err.flatten()))
      return
    }
    next(err)
  }
})

mcpRouter.delete('/worktrees/:taskId', async (req, res, next) => {
  try {
    const taskId = String(req.params.taskId ?? '').trim()
    const repoId = typeof req.query.repoId === 'string' ? req.query.repoId.trim() : undefined
    res.json(await mcpOrchestratorService.cleanupWorktree(taskId, repoId))
  } catch (err) {
    next(err)
  }
})

mcpRouter.post('/tasks/:taskId/report', async (req, res, next) => {
  try {
    const taskId = String(req.params.taskId ?? '').trim()
    const body = reportTaskSchema.parse(req.body ?? {})
    res.json(await mcpOrchestratorService.reportTaskResult({ taskId, ...body }))
  } catch (err) {
    if (err instanceof z.ZodError) {
      next(new ApiError(400, 'Dữ liệu report_task_result không hợp lệ', err.flatten()))
      return
    }
    next(err)
  }
})

mcpRouter.get('/notes/search', async (req, res, next) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q : ''
    const notes = await mcpOrchestratorService.searchPlaybookNotesSafe(q)
    res.json({ notes })
  } catch (err) {
    next(err)
  }
})

mcpRouter.get('/lessons/pending', (_req, res, next) => {
  try {
    const state = mcpOrchestratorService.getStateSnapshot()
    res.json({ lessons: state.pendingLessons })
  } catch (err) {
    next(err)
  }
})

mcpRouter.post('/lessons/propose', async (req, res, next) => {
  try {
    const body = proposeLessonSchema.parse(req.body ?? {})
    res.json(await mcpOrchestratorService.proposeLessonLearned(body))
  } catch (err) {
    if (err instanceof z.ZodError) {
      next(new ApiError(400, 'Dữ liệu đề xuất bài học không hợp lệ', err.flatten()))
      return
    }
    next(err)
  }
})

mcpRouter.post('/lessons/:id/approve', async (req, res, next) => {
  try {
    const id = String(req.params.id ?? '').trim()
    res.json(await mcpOrchestratorService.approvePendingLesson(id))
  } catch (err) {
    next(err)
  }
})

mcpRouter.post('/lessons/:id/dismiss', async (req, res, next) => {
  try {
    const id = String(req.params.id ?? '').trim()
    res.json(await mcpOrchestratorService.dismissPendingLesson(id))
  } catch (err) {
    next(err)
  }
})

mcpRouter.post('/schedules', async (req, res, next) => {
  try {
    const body = createScheduleSchema.parse(req.body ?? {})
    res.json(await mcpOrchestratorService.createSchedule(body))
  } catch (err) {
    if (err instanceof z.ZodError) {
      next(new ApiError(400, 'Tham số tạo lịch chuẩn bị không hợp lệ', err.flatten()))
      return
    }
    next(err)
  }
})

mcpRouter.delete('/schedules/:id', async (req, res, next) => {
  try {
    const id = String(req.params.id ?? '').trim()
    res.json(await mcpOrchestratorService.deleteSchedule(id))
  } catch (err) {
    next(err)
  }
})

mcpRouter.post('/schedules/:id/run-now', async (req, res, next) => {
  try {
    const id = String(req.params.id ?? '').trim()
    res.json(await mcpOrchestratorService.runScheduleById(id))
  } catch (err) {
    next(err)
  }
})

mcpRouter.get('/client-config-snippet', (_req, res, next) => {
  try {
    res.json(mcpOrchestratorService.buildClientConfigSnippet())
  } catch (err) {
    next(err)
  }
})
