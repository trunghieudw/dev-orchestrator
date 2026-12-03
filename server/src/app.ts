import fs from 'node:fs'
import path from 'node:path'
import express from 'express'
import cors from 'cors'
import { ZodError } from 'zod'
import axios from 'axios'
import { getConfig } from './config'
import { createDemoMiddleware } from './demo/demo.middleware'
import { getBuildInfo, type BuildInfo } from './utils/build-info'
import { ApiError, axiosFailure, redactSecrets } from './utils/http'
import { healthRouter } from './routes/health.route'
import { jiraRouter } from './routes/jira.route'
import { confluenceRouter, taskpackRouter } from './routes/taskpack.route'
import { gitRouter } from './routes/git.route'
import { gitCommitsRouter, timerRouter, worklogRouter } from './routes/worklog.route'
import { dailyLogworkRouter } from './routes/daily-logwork.route'
import { dailyReportRouter } from './routes/daily-report.route'
import { reportRouter } from './routes/report.route'
import { notesRouter } from './routes/notes.route'
import { setupRouter } from './routes/setup.route'
import { shutdownRouter } from './routes/shutdown.route'
import { wipSnapshotRouter } from './routes/wip-snapshot.route'
import { apiTestRouter } from './routes/api-test.route'
import { taskAuditRouter } from './routes/task-audit.route'

export type CreateAppOptions = {
  clientDistDir?: string
  buildInfo?: BuildInfo
}

export function resolveRuntimeMode(clientDistDir: string): 'single-server' | 'dev' {
  const hasBuiltClient = fs.existsSync(path.join(clientDistDir, 'index.html'))
  if (!hasBuiltClient) return 'dev'
  const runningTs = __filename.endsWith('.ts') || process.argv.some((arg) => arg.endsWith('.ts'))
  if (!runningTs || process.env.NODE_ENV === 'production' || Boolean(process.env.CLIENT_DIST_DIR?.trim())) {
    return 'single-server'
  }
  return 'dev'
}

export function createApp(options?: CreateAppOptions): {
  app: express.Express
  singleServerEnabled: boolean
  runtimeMode: 'single-server' | 'dev'
} {
  const config = getConfig()
  const clientDistDir = options?.clientDistDir
    ? path.resolve(options.clientDistDir)
    : process.env.CLIENT_DIST_DIR?.trim()
      ? path.resolve(process.env.CLIENT_DIST_DIR.trim())
      : path.join(config.rootDir, 'client', 'dist')
  const clientIndexHtml = path.join(clientDistDir, 'index.html')
  const singleServerEnabled = fs.existsSync(clientIndexHtml)
  const runtimeMode = options?.clientDistDir
    ? singleServerEnabled
      ? 'single-server'
      : 'dev'
    : resolveRuntimeMode(clientDistDir)

  const app = express()
  app.use(cors())
  app.use(express.json({ limit: '25mb' }))

  app.use('/api', (_req, res, next) => {
    const info = options?.buildInfo ?? getBuildInfo()
    res.setHeader('X-Dev-Orchestrator-Version', info.version)
    next()
  })

  // Chỉ bật Demo Showcase Middleware khi DEV_ORCHESTRATOR_DEMO_MODE=true
  if (process.env.DEV_ORCHESTRATOR_DEMO_MODE === 'true') {
    app.use('/api', createDemoMiddleware({ runtimeMode, appHomeDir: config.homeDir }))
  }

  app.get('/api/about', (_req, res) => {
    const info = options?.buildInfo ?? getBuildInfo()
    const currentConfig = getConfig()
    res.json({
      app: info.app,
      version: info.version,
      author: info.author,
      handle: info.handle,
      repositoryUrl: info.repositoryUrl,
      commitSha: info.commitSha,
      builtAt: info.builtAt,
      channel: info.channel,
      runtimeMode,
      nodeVersion: process.version,
      appHomeDir: currentConfig.homeDir,
    })
  })

  app.use('/api/health', healthRouter)
  app.use('/api/jira', jiraRouter)
  app.use('/api/confluence', confluenceRouter)
  app.use('/api/task-pack', taskpackRouter)
  app.use('/api/git', gitRouter)
  app.use('/api/jira', worklogRouter)
  app.use('/api/git', gitCommitsRouter)
  app.use('/api/timers', timerRouter)
  app.use('/api/daily-logwork', dailyLogworkRouter)
  app.use('/api/daily-report', dailyReportRouter)
  app.use('/api/reports', reportRouter)
  app.use('/api/notes', notesRouter)
  app.use('/api/setup', setupRouter)
  app.use('/api/shutdown', shutdownRouter)
  app.use('/api/wip-snapshots', wipSnapshotRouter)
  app.use('/api/api-test', apiTestRouter)
  app.use('/api/task-audit', taskAuditRouter)

  // Return clean JSON 404 for unknown API endpoints instead of falling through to SPA HTML.
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route không tồn tại', detail: null, status: 404 })
  })

  if (singleServerEnabled) {
    app.use(express.static(clientDistDir, { index: false }))
    app.get('*', (_req, res) => {
      res.sendFile(clientIndexHtml)
    })
  }

  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (error instanceof ApiError) {
      const detail = typeof error.detail === 'string' ? redactSecrets(error.detail) : error.detail
      res.status(error.status).json({ error: error.message, detail, status: error.status })
      return
    }
    if (error instanceof ZodError) {
      res.status(400).json({ error: 'Dữ liệu không hợp lệ', detail: error.flatten(), status: 400 })
      return
    }
    if (axios.isAxiosError(error)) {
      const mapped = axiosFailure(error.response?.status ?? 502, error.response?.data ?? error.message, error.code)
      res.status(mapped.status).json({ error: mapped.message, detail: mapped.detail, status: mapped.status })
      return
    }
    const message = error instanceof Error ? redactSecrets(error.message) : 'Lỗi không xác định'
    res.status(500).json({ error: message, detail: null, status: 500 })
  })

  return { app, singleServerEnabled, runtimeMode }
}
