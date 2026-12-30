import { Router, type RequestHandler } from 'express'
import { z } from 'zod'
import { eventHub, formatSseFrame, type EventHub } from '../services/event-hub'
import {
  clearJiraNotifications,
  listJiraNotifications,
  markAllJiraNotificationsRead,
  markJiraNotificationRead,
} from '../services/jira-notifications.service'
import { readJiraSyncConfig, updateJiraSyncConfig } from '../services/jira-sync-config.service'
import { jiraSyncService, type JiraSyncService } from '../services/jira-sync.service'
import { taskPipelineService } from '../services/task-pipeline.service'

export const SSE_HEARTBEAT_MS = 25_000
const SSE_RETRY_MS = 5_000

export type EventStreamOptions = {
  hub?: EventHub
  heartbeatMs?: number
  /** Trạng thái gửi ngay khi client kết nối để UI không phải chờ chu kỳ poll kế tiếp. */
  initialStatus?: () => unknown
}

/** `GET /api/events/stream`: SSE thuần Express, heartbeat định kỳ, dọn listener/timer khi client đóng. */
export function createEventStreamHandler(options: EventStreamOptions = {}): RequestHandler {
  const hub = options.hub ?? eventHub
  const heartbeatMs = options.heartbeatMs ?? SSE_HEARTBEAT_MS
  return (req, res) => {
    res.status(200)
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache')
    res.setHeader('Connection', 'keep-alive')
    res.setHeader('X-Accel-Buffering', 'no')
    res.flushHeaders()
    req.socket.setNoDelay(true)

    let closed = false
    const write = (chunk: string) => {
      if (closed || res.writableEnded || res.destroyed) return
      res.write(chunk)
    }

    write(`retry: ${SSE_RETRY_MS}\n\n`)
    if (options.initialStatus) write(formatSseFrame('jira:sync-status', options.initialStatus()))

    const unsubscribe = hub.subscribe((event, data) => write(formatSseFrame(event, data)))
    const heartbeat = setInterval(() => write(': ping\n\n'), heartbeatMs)
    if (typeof heartbeat.unref === 'function') heartbeat.unref()

    const cleanup = () => {
      if (closed) return
      closed = true
      clearInterval(heartbeat)
      unsubscribe()
    }
    req.on('close', cleanup)
    res.on('close', cleanup)
    res.on('error', cleanup)
  }
}

export function createEventsRouter(options: EventStreamOptions = {}): Router {
  const router = Router()
  router.get('/stream', createEventStreamHandler(options))
  return router
}

const visibilitySchema = z.object({ visible: z.boolean() }).strict()

export function createSyncRouter(service: JiraSyncService = jiraSyncService): Router {
  const router = Router()

  router.get('/jira/status', (_req, res) => {
    res.json(service.getStatus())
  })

  router.get('/jira/config', async (_req, res, next) => {
    try {
      res.json(await readJiraSyncConfig())
    } catch (error) {
      next(error)
    }
  })

  router.put('/jira/config', async (req, res, next) => {
    try {
      const config = await updateJiraSyncConfig(req.body)
      service.reconfigure(config)
      res.json(config)
    } catch (error) {
      next(error)
    }
  })

  router.post('/jira/trigger', (_req, res) => {
    res.json(service.trigger())
  })

  router.post('/jira/visibility', (req, res, next) => {
    try {
      const body = visibilitySchema.parse(req.body ?? {})
      taskPipelineService.setVisibility(body.visible)
      res.json(service.setVisibility(body.visible))
    } catch (error) {
      next(error)
    }
  })

  router.get('/jira/notifications', async (_req, res, next) => {
    try {
      res.json(await listJiraNotifications())
    } catch (error) {
      next(error)
    }
  })

  router.post('/jira/notifications/read-all', async (_req, res, next) => {
    try {
      res.json(await markAllJiraNotificationsRead())
    } catch (error) {
      next(error)
    }
  })

  router.post('/jira/notifications/:id/read', async (req, res, next) => {
    try {
      res.json(await markJiraNotificationRead(String(req.params.id ?? '')))
    } catch (error) {
      next(error)
    }
  })

  router.delete('/jira/notifications', async (_req, res, next) => {
    try {
      res.json(await clearJiraNotifications())
    } catch (error) {
      next(error)
    }
  })

  return router
}

export const eventsRouter = createEventsRouter({ initialStatus: () => jiraSyncService.getStatus() })
export const syncRouter = createSyncRouter()
