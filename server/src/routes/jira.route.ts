import { Router } from 'express'
import { z } from 'zod'
import { ApiError } from '../utils/http'
import { escapeJqlString } from '../utils/jql'
import {
  createBulkSubtasks,
  fetchJiraAttachmentBinary,
  getMyTasks,
  getSubtaskCreateMeta,
  getTaskContext,
} from '../services/jira.service'

export const jiraRouter = Router()

const querySchema = z.object({
  q: z.string().trim().max(200).optional(),
  key: z.string().trim().max(40).optional(),
})

jiraRouter.get('/my-tasks', async (req, res, next) => {
  try {
    const query = querySchema.parse(req.query)
    const key = query.key?.trim()
    const text = query.q?.trim()
    if (key) {
      const data = await getMyTasks({ key })
      res.json(data)
      return
    }
    if (text && /^[A-Za-z][A-Za-z0-9]+-\d+$/.test(text)) {
      const data = await getMyTasks({ key: text })
      res.json(data)
      return
    }
    if (text) {
      escapeJqlString(text)
    }
    const data = await getMyTasks({ text: text || undefined })
    res.json(data)
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ApiError(400, 'Query không hợp lệ', error.flatten()))
      return
    }
    if (error instanceof Error && /không hợp lệ|Giá trị lọc/.test(error.message)) {
      next(new ApiError(400, error.message))
      return
    }
    next(error)
  }
})

jiraRouter.get('/tasks/:key/context', async (req, res, next) => {
  try {
    const data = await getTaskContext(req.params.key)
    res.json(data)
  } catch (error) {
    if (error instanceof Error && error.message.includes('không hợp lệ')) {
      next(new ApiError(400, error.message))
      return
    }
    next(error)
  }
})

const bulkSubtasksSchema = z.object({
  issueTypeId: z.string().trim().max(40).nullable().optional(),
  inheritComponents: z.boolean().optional(),
  inheritPriority: z.boolean().optional(),
  items: z
    .array(
      z.object({
        summary: z.string().trim().min(1).max(255),
        description: z.string().max(50_000).optional(),
        scope: z.string().trim().max(32).nullable().optional(),
        originalEstimate: z.string().trim().max(40).nullable().optional(),
        priority: z.string().trim().max(80).nullable().optional(),
        components: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
        labels: z.array(z.string().trim().min(1).max(64)).max(20).optional(),
        assignee: z
          .object({
            name: z.string().trim().max(120).nullable().optional(),
            accountId: z.string().trim().max(120).nullable().optional(),
            displayName: z.string().trim().max(160).nullable().optional(),
          })
          .nullable()
          .optional(),
      }),
    )
    .min(1)
    .max(30),
})

jiraRouter.get('/tasks/:key/subtask-meta', async (req, res, next) => {
  try {
    const data = await getSubtaskCreateMeta(req.params.key)
    res.json(data)
  } catch (error) {
    if (error instanceof Error && error.message.includes('không hợp lệ')) {
      next(new ApiError(400, error.message))
      return
    }
    next(error)
  }
})

jiraRouter.post('/tasks/:key/subtasks/bulk', async (req, res, next) => {
  try {
    const body = bulkSubtasksSchema.parse(req.body ?? {})
    const data = await createBulkSubtasks(req.params.key, body)
    res.json(data)
  } catch (error) {
    if (error instanceof z.ZodError) {
      next(new ApiError(400, 'Danh sách Sub-task không hợp lệ', error.flatten()))
      return
    }
    if (error instanceof Error && error.message.includes('không hợp lệ')) {
      next(new ApiError(400, error.message))
      return
    }
    next(error)
  }
})

jiraRouter.get('/attachments/:id/content', async (req, res, next) => {
  try {
    const thumbnail = req.query.thumb === '1' || req.query.thumb === 'true'
    const { buffer, contentType } = await fetchJiraAttachmentBinary(req.params.id, { thumbnail })
    res.setHeader('Content-Type', contentType)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'")
    res.setHeader('Cache-Control', 'private, max-age=3600')
    res.send(buffer)
  } catch (error) {
    next(error)
  }
})
