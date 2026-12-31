import path from 'node:path'
import { createApp } from './app'
import { getConfig, resolveAppHomeDir } from './config'
import { jiraSyncService } from './services/jira-sync.service'
import { mcpOrchestratorService } from './services/mcp-orchestrator.service'
import { taskPipelineService } from './services/task-pipeline.service'
import { startScheduler } from './services/scheduler.service'
import { getBuildInfo } from './utils/build-info'
import { recordDiagnosticLog } from './utils/diagnostics'
import { auditStorageSchemas, SchemaVersionTooNewError } from './utils/storage-guard'

let port = Number.parseInt(process.env.PORT ?? '', 10)
if (!Number.isFinite(port) || port <= 0) port = 3456
let homeDir = resolveAppHomeDir()

try {
  const config = getConfig()
  port = config.port
  homeDir = config.homeDir
} catch (error) {
  if (error instanceof SchemaVersionTooNewError) {
    recordDiagnosticLog('warn', 'startup', error.message)
    console.warn(`[Storage Guard] ${error.message}`)
  } else {
    throw error
  }
}

const buildInfo = getBuildInfo()
const { app, runtimeMode } = createApp({ buildInfo, port })
const storageGuard = auditStorageSchemas(homeDir)

if (storageGuard.ok) {
  startScheduler()
  // Tự bỏ qua khi Demo Mode, khi tắt trong cấu hình hoặc khi chưa có JIRA_PAT.
  jiraSyncService.start()
  taskPipelineService.start()
  mcpOrchestratorService.startScheduler()
} else {
  recordDiagnosticLog(
    'warn',
    'scheduler',
    `Tạm dừng scheduler và Jira Live Sync do Storage Guard phát hiện ${storageGuard.conflicts.length} file có schemaVersion mới hơn.`,
  )
}

const server = app.listen(port, '127.0.0.1', () => {
  const commitTag = buildInfo.commitSha && buildInfo.commitSha !== 'unknown' ? ` (#${buildInfo.commitSha})` : ''
  const modeLabel = runtimeMode === 'single-server' ? 'Single-Server' : 'Dev API'
  console.log(`${buildInfo.app} v${buildInfo.version}${commitTag} · by ${buildInfo.author} (@${buildInfo.handle})`)
  console.log(`http://127.0.0.1:${port} [${modeLabel}] · Data: ${homeDir}`)
})

server.on('error', (error: NodeJS.ErrnoException) => {
  recordDiagnosticLog('error', 'server', `Startup failure (${error.code ?? 'UNKNOWN'}): ${error.message}`)
  if (error.code === 'EADDRINUSE') {
    console.error(
      `[Dev Orchestrator] Cổng ${port} trên 127.0.0.1 đang bị chiếm dụng (EADDRINUSE). ` +
        `Hãy kiểm tra tiến trình đang dùng cổng này hoặc đổi PORT trong ${path.join(homeDir, '.env')}.`,
    )
    process.exit(1)
  }
  console.error(`[Dev Orchestrator] Lỗi khởi động server: ${error.message}`)
  process.exit(1)
})

let shuttingDown = false
function handleShutdownSignal(): void {
  if (shuttingDown) return
  shuttingDown = true
  mcpOrchestratorService.stopScheduler()
  taskPipelineService.stop()
  const forceTimer = setTimeout(() => process.exit(0), 2000)
  if (typeof forceTimer.unref === 'function') forceTimer.unref()
  server.close(() => {
    clearTimeout(forceTimer)
    process.exit(0)
  })
}

process.once('SIGINT', handleShutdownSignal)
process.once('SIGTERM', handleShutdownSignal)
