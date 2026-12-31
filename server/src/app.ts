import fs from 'node:fs'
import path from 'node:path'
import express from 'express'
import cors from 'cors'
import { ZodError } from 'zod'
import axios from 'axios'
import { findProjectRoot, getConfig, resolveAppHomeDir } from './config'
import { createDemoMiddleware } from './demo/demo.middleware'
import { getBuildInfo, type BuildInfo } from './utils/build-info'
import { buildDiagnosticsBundle, recordDiagnosticLog } from './utils/diagnostics'
import { ApiError, axiosFailure, redactSecrets } from './utils/http'
import { auditStorageSchemas, SchemaVersionTooNewError } from './utils/storage-guard'
import { evaluateVersionFloor } from './utils/version-floor'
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
import { leaderRouter } from './routes/leader.route'
import { eventsRouter, syncRouter } from './routes/sync.route'
import { workflowRouter } from './routes/workflow.route'
import { gitGuardRouter } from './routes/git-guard.route'
import { gitlabRouter } from './routes/gitlab.route'
import { releaseRouter } from './routes/release.route'
import { hotfixRouter } from './routes/hotfix.route'
import { pipelineRouter } from './routes/pipeline.route'
import { googleBridgeRouter, workspaceProvidersRouter } from './routes/google-bridge.route'
import { mcpRouter } from './routes/mcp.route'

export type CreateAppOptions = {
  clientDistDir?: string
  buildInfo?: BuildInfo
  port?: number
}

const DEV_UI_PORTS = [5173]

function parseLoopbackHostPort(hostHeader: string | undefined): number | null {
  if (!hostHeader) return null
  const trimmed = hostHeader.trim().toLowerCase()
  const match = trimmed.match(/^(?:127\.0\.0\.1|localhost):(\d{1,5})$/)
  if (!match?.[1]) return null
  const parsed = Number.parseInt(match[1], 10)
  return Number.isFinite(parsed) && parsed > 0 && parsed < 65536 ? parsed : null
}

function resolveAllowedLoopbackPorts(
  req: Pick<express.Request, 'headers'>,
  configuredPort: number,
  allowDevOrigins: boolean,
): Set<number> {
  const ports = new Set<number>([configuredPort])
  const hostPort = parseLoopbackHostPort(typeof req.headers.host === 'string' ? req.headers.host : undefined)
  if (hostPort) ports.add(hostPort)
  if (allowDevOrigins) {
    for (const devPort of DEV_UI_PORTS) ports.add(devPort)
  }
  return ports
}

export function isAllowedLoopbackOrigin(origin: string, allowedPorts: Iterable<number>): boolean {
  const trimmed = origin.trim()
  if (!trimmed) return false
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:') return false
    const host = parsed.hostname.toLowerCase()
    if (host !== '127.0.0.1' && host !== 'localhost') return false
    const port = parsed.port ? Number.parseInt(parsed.port, 10) : 80
    if (!Number.isFinite(port)) return false
    for (const allowed of allowedPorts) {
      if (allowed === port) return true
    }
    return false
  } catch {
    return false
  }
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

function resolveSafeRuntimePaths(): { rootDir: string; homeDir: string; port: number } {
  try {
    const config = getConfig()
    return { rootDir: config.rootDir, homeDir: config.homeDir, port: config.port }
  } catch (error) {
    if (error instanceof SchemaVersionTooNewError) {
      const envPort = Number.parseInt(process.env.PORT ?? '', 10)
      return {
        rootDir: findProjectRoot(process.cwd()),
        homeDir: resolveAppHomeDir(),
        port: Number.isFinite(envPort) && envPort > 0 && envPort < 65536 ? envPort : 3456,
      }
    }
    throw error
  }
}

export function createApp(options?: CreateAppOptions): {
  app: express.Express
  singleServerEnabled: boolean
  runtimeMode: 'single-server' | 'dev'
} {
  const safePaths = resolveSafeRuntimePaths()
  const clientDistDir = options?.clientDistDir
    ? path.resolve(options.clientDistDir)
    : process.env.CLIENT_DIST_DIR?.trim()
      ? path.resolve(process.env.CLIENT_DIST_DIR.trim())
      : path.join(safePaths.rootDir, 'client', 'dist')
  const clientIndexHtml = path.join(clientDistDir, 'index.html')
  const singleServerEnabled = fs.existsSync(clientIndexHtml)
  const runtimeMode = options?.clientDistDir
    ? singleServerEnabled
      ? 'single-server'
      : 'dev'
    : resolveRuntimeMode(clientDistDir)

  const initialGuard = auditStorageSchemas(safePaths.homeDir)
  if (!initialGuard.ok) {
    recordDiagnosticLog(
      'warn',
      'storage-guard',
      `Detected ${initialGuard.conflicts.length} newer schema file(s); write routes locked.`,
    )
  } else {
    recordDiagnosticLog('info', 'app', `Server initialized in ${runtimeMode} mode.`)
  }

  const app = express()
  const effectivePort = options?.port ?? safePaths.port
  const allowDevOrigins = process.env.NODE_ENV !== 'production'

  app.use(
    cors((req, callback) => {
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : ''
      if (!origin) {
        callback(null, { origin: false })
        return
      }
      const allowedPorts = resolveAllowedLoopbackPorts(req, effectivePort, allowDevOrigins)
      callback(null, { origin: isAllowedLoopbackOrigin(origin, allowedPorts) })
    }),
  )
  app.use(express.json({ limit: '25mb' }))

  app.use('/api', (req, res, next) => {
    const method = req.method.toUpperCase()
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      next()
      return
    }
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : ''
    if (origin) {
      const allowedPorts = resolveAllowedLoopbackPorts(req, effectivePort, allowDevOrigins)
      if (!isAllowedLoopbackOrigin(origin, allowedPorts)) {
        recordDiagnosticLog('warn', 'security', `Blocked cross-origin ${method} ${req.originalUrl}`)
        res.status(403).json({ error: 'Origin không được phép.', detail: null, status: 403 })
        return
      }
    }
    next()
  })

  app.use('/api', (_req, res, next) => {
    const info = options?.buildInfo ?? getBuildInfo()
    res.setHeader('X-Dev-Orchestrator-Version', info.version)
    next()
  })

  // Chỉ bật Demo Showcase Middleware khi DEV_ORCHESTRATOR_DEMO_MODE=true
  if (process.env.DEV_ORCHESTRATOR_DEMO_MODE === 'true') {
    app.use('/api', createDemoMiddleware({ runtimeMode, appHomeDir: safePaths.homeDir }))
  }

  app.get('/api/about', (_req, res) => {
    const info = options?.buildInfo ?? getBuildInfo()
    const currentHomeDir = resolveSafeRuntimePaths().homeDir
    const storageGuard = auditStorageSchemas(currentHomeDir)
    const versionFloor = evaluateVersionFloor(info.version)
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
      appHomeDir: currentHomeDir,
      storageGuard,
      versionFloor,
    })
  })

  app.get('/api/diagnostics', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    const info = options?.buildInfo ?? getBuildInfo()
    const currentHomeDir = resolveSafeRuntimePaths().homeDir
    const result = buildDiagnosticsBundle({
      runtimeMode,
      buildInfo: info,
      homeDir: currentHomeDir,
    })
    res.json(result)
  })

  app.use('/api/health', healthRouter)

  app.use('/api', (req, res, next) => {
    const method = req.method.toUpperCase()
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) || req.path === '/shutdown' || req.path === '/shutdown/complete') {
      next()
      return
    }
    const guard = auditStorageSchemas(resolveSafeRuntimePaths().homeDir)
    if (!guard.ok) {
      const conflictSummary = guard.conflicts
        .map((c) => `${c.relativePath} (v${c.foundVersion} > v${c.supportedVersion})`)
        .join(', ')
      recordDiagnosticLog('warn', 'storage-guard', `Blocked ${method} ${req.originalUrl}: ${conflictSummary}`)
      res.status(409).json({
        error:
          'Phát hiện dữ liệu cục bộ từ phiên bản Dev Orchestrator mới hơn. Hệ thống đã chuyển sang chế độ chỉ đọc để tránh ghi đè.',
        code: 'SCHEMA_VERSION_TOO_NEW',
        conflicts: guard.conflicts,
        status: 409,
      })
      return
    }
    next()
  })
  app.use('/api/jira', jiraRouter)
  app.use('/api/confluence', confluenceRouter)
  app.use('/api/task-pack', taskpackRouter)
  app.use('/api/taskpack', taskpackRouter)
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
  app.use('/api/leader', leaderRouter)
  app.use('/api/workflow', workflowRouter)
  app.use('/api/git-guard', gitGuardRouter)
  app.use('/api/gitlab', gitlabRouter)
  app.use('/api/release', releaseRouter)
  app.use('/api/hotfix', hotfixRouter)
  app.use('/api/pipeline', pipelineRouter)
  app.use('/api/google-bridge', googleBridgeRouter)
  app.use('/api/workspace-providers', workspaceProvidersRouter)
  app.use('/api/mcp', mcpRouter)
  app.use('/api/events', eventsRouter)
  app.use('/api/sync', syncRouter)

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
    if (error instanceof SchemaVersionTooNewError) {
      recordDiagnosticLog('warn', 'storage-guard', error.message)
      res.status(409).json({
        error: error.message,
        code: error.code,
        detail: {
          fileName: error.fileName,
          foundVersion: error.foundVersion,
          supportedVersion: error.supportedVersion,
        },
        status: 409,
      })
      return
    }
    if (error instanceof ApiError) {
      const detail = typeof error.detail === 'string' ? redactSecrets(error.detail) : error.detail
      const errCode = (error as { code?: string }).code
      if (error.status >= 500) {
        recordDiagnosticLog('error', 'api', `HTTP ${error.status}: ${error.message}`)
      }
      res.status(error.status).json({
        error: error.message,
        ...(errCode ? { code: errCode } : {}),
        detail,
        status: error.status,
      })
      return
    }
    if (error instanceof ZodError) {
      res.status(400).json({ error: 'Dữ liệu không hợp lệ', detail: error.flatten(), status: 400 })
      return
    }
    if (axios.isAxiosError(error)) {
      const mapped = axiosFailure(error.response?.status ?? 502, error.response?.data ?? error.message, error.code)
      if (mapped.status >= 500) {
        recordDiagnosticLog('error', 'upstream', `HTTP ${mapped.status}: ${mapped.message}`)
      }
      res.status(mapped.status).json({ error: mapped.message, detail: mapped.detail, status: mapped.status })
      return
    }
    const message = error instanceof Error ? redactSecrets(error.message) : 'Lỗi không xác định'
    recordDiagnosticLog('error', 'server', message)
    res.status(500).json({ error: message, detail: null, status: 500 })
  })

  return { app, singleServerEnabled, runtimeMode }
}
