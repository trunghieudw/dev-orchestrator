import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const repoRoot = path.resolve(__dirname, '..')

const serverEntry = path.join(repoRoot, 'server', 'dist', 'index.js')
const clientIndex = path.join(repoRoot, 'client', 'dist', 'index.html')

if (!fs.existsSync(serverEntry) || !fs.existsSync(clientIndex)) {
  console.error('[demo:start] Missing compiled server/dist or client/dist. Run "npm run build" first.')
  process.exit(1)
}

const demoHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-orch-demo-'))
const port = process.env.PORT || '3456'

const child = spawn(process.execPath, [serverEntry], {
  cwd: repoRoot,
  stdio: 'inherit',
  env: {
    ...process.env,
    PORT: port,
    DEV_ORCHESTRATOR_HOME: demoHome,
    DEV_ORCHESTRATOR_DEMO_MODE: 'true',
  },
})

function cleanup() {
  try {
    fs.rmSync(demoHome, { recursive: true, force: true })
  } catch {
    // Ignore cleanup errors on shutdown
  }
}

process.on('SIGINT', () => {
  child.kill('SIGINT')
})
process.on('SIGTERM', () => {
  child.kill('SIGTERM')
})

child.on('exit', (code) => {
  cleanup()
  process.exit(code ?? 0)
})
