import { Router } from 'express'
import { z } from 'zod'
import { ApiError } from '../utils/http'
import { escapeJqlString } from '../utils/jql'
import { fetchJiraAttachmentBinary, getMyTasks, getTaskContext } from '../services/jira.service'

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
