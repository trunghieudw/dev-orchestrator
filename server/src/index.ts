import { createApp } from './app'
import { getConfig } from './config'
import { startScheduler } from './services/scheduler.service'
import { getBuildInfo } from './utils/build-info'

const config = getConfig()
const buildInfo = getBuildInfo()
const { app, runtimeMode } = createApp({ buildInfo })

startScheduler()

const server = app.listen(config.port, '127.0.0.1', () => {
  const commitTag = buildInfo.commitSha && buildInfo.commitSha !== 'unknown' ? ` (#${buildInfo.commitSha})` : ''
  const modeLabel = runtimeMode === 'single-server' ? 'Single-Server' : 'Dev API'
  console.log(`${buildInfo.app} v${buildInfo.version}${commitTag} · by ${buildInfo.author} (@${buildInfo.handle})`)
  console.log(`http://127.0.0.1:${config.port} [${modeLabel}] · Data: ${config.homeDir}`)
})

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    console.error(
      `[Dev Orchestrator] Cổng ${config.port} trên 127.0.0.1 đang bị chiếm dụng (EADDRINUSE). ` +
        `Hãy kiểm tra tiến trình đang dùng cổng này hoặc đổi PORT trong ${config.homeDir}\\.env.`,
    )
    process.exit(1)
  }
  console.error(`[Dev Orchestrator] Lỗi khởi động server: ${error.message}`)
  process.exit(1)
})
