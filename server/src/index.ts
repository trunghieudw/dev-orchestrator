import fs from 'node:fs'
import path from 'node:path'
import express from 'express'
import cors from 'cors'
import { ZodError } from 'zod'
import axios from 'axios'
import { getConfig } from './config'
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
import { startScheduler } from './services/scheduler.service'

const config = getConfig()

const app = express()
app.use(cors())
app.use(express.json({ limit: '25mb' }))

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

// Single-Server Mode: serve compiled client/dist SPA directly when present.
const clientDistDir = path.join(config.rootDir, 'client', 'dist')
const clientIndexHtml = path.join(clientDistDir, 'index.html')
const singleServerEnabled = fs.existsSync(clientIndexHtml)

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

startScheduler()
app.listen(config.port, '127.0.0.1', () => {
  const modeLabel = singleServerEnabled ? 'Single-Server (API + Web UI)' : 'API-Only (run Vite dev server for Web UI)'
  console.log(`Dev Orchestrator v1.0.0 — http://127.0.0.1:${config.port}`)
  console.log(`Mode: ${modeLabel}`)
  console.log(`User Config & Data: ${config.homeDir}`)
})
