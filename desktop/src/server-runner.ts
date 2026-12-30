import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { utilityProcess, type UtilityProcess } from 'electron'
import { GoogleOAuthVault } from './google-oauth-vault'

const MAX_BOOT_LOG_LINES = 80
const SENSITIVE_KEYS = [
  'JIRA_PAT',
  'CONFLUENCE_PAT',
  'GITLAB_PAT',
  'GOOGLE_OAUTH_CLIENT_SECRET',
  'POSTMAN_API_KEY',
  'POSTMAN_WORKSPACE_ID',
]

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function readConfiguredPort(homeDir: string): number {
  const envPath = path.join(homeDir, '.env')
  if (fs.existsSync(envPath)) {
    try {
      const raw = fs.readFileSync(envPath, 'utf8')
      for (const line of raw.replace(/\r\n/g, '\n').split('\n')) {
        const match = line.trim().match(/^PORT\s*=\s*["']?(\d+)["']?$/)
        if (match?.[1]) {
          const parsed = Number.parseInt(match[1], 10)
          if (Number.isFinite(parsed) && parsed > 0 && parsed < 65536) return parsed
        }
      }
    } catch {
      // Fallback to default port when .env cannot be parsed.
    }
  }
  const envPort = Number.parseInt(process.env.PORT ?? '', 10)
  return Number.isFinite(envPort) && envPort > 0 ? envPort : 3456
}

function readEnvSecrets(homeDir: string): string[] {
  const envPath = path.join(homeDir, '.env')
  const secrets: string[] = []
  for (const key of SENSITIVE_KEYS) {
    const val = process.env[key]?.trim()
    if (val && val.length >= 4) secrets.push(val)
  }
  if (fs.existsSync(envPath)) {
    try {
      const raw = fs.readFileSync(envPath, 'utf8')
      for (const line of raw.replace(/\r\n/g, '\n').split('\n')) {
        const match = line.trim().match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+)$/)
        if (!match) continue
        if (SENSITIVE_KEYS.includes(match[1]!)) {
          const clean = match[2]!.trim().replace(/^["']|["']$/g, '')
          if (clean.length >= 4) secrets.push(clean)
        }
      }
    } catch {
      // Ignore unreadable .env
    }
  }
  return secrets
}

export function redactDesktopLog(line: string, homeDir?: string): string {
  let text = line
  if (homeDir) {
    for (const secret of readEnvSecrets(homeDir)) {
      text = text.replace(new RegExp(escapeRegExp(secret), 'gi'), '[REDACTED]')
    }
  }
  const userHome = os.homedir()
  if (userHome && userHome.length >= 4) {
    text = text.replace(new RegExp(escapeRegExp(userHome), 'gi'), '<USER_HOME>')
    text = text.replace(new RegExp(escapeRegExp(userHome.replace(/\\/g, '/')), 'gi'), '<USER_HOME>')
  }
  return text
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [REDACTED]')
    .replace(/\b(Authorization|Cookie|Set-Cookie)\s*:\s*[^\r\n]+/gi, '$1: [REDACTED]')
    .replace(/\b([a-z0-9_]*(?:pat|token|secret|password|apikey|api_key))\b(\s*[:=]\s*)(["']?)([^"'\s,;\r\n]{4,})\3/gi, '$1$2$3[REDACTED]$3')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[REDACTED_EMAIL]')
}

export class EmbeddedServerRunner {
  private child: UtilityProcess | null = null
  private bootLogs: string[] = []
  private stopping = false
  private port = 3456
  private readonly homeDir: string
  private readonly googleVault: GoogleOAuthVault
  private readonly pendingClearAcks = new Map<string, () => void>()

  constructor(homeDir: string, googleVault?: GoogleOAuthVault) {
    this.homeDir = homeDir
    this.googleVault = googleVault ?? new GoogleOAuthVault(homeDir)
  }

  getGoogleVault(): GoogleOAuthVault {
    return this.googleVault
  }

  getPort(): number {
    return this.port
  }

  getBootLogs(): string[] {
    return [...this.bootLogs]
  }

  private appendLog(chunk: string): void {
    const lines = chunk
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((item) => item.trimEnd())
      .filter(Boolean)
    for (const line of lines) {
      this.bootLogs.push(redactDesktopLog(line, this.homeDir))
    }
    if (this.bootLogs.length > MAX_BOOT_LOG_LINES) {
      this.bootLogs.splice(0, this.bootLogs.length - MAX_BOOT_LOG_LINES)
    }
  }

  start(serverEntryPath: string, clientDistDir: string): number {
    this.stopping = false
    this.bootLogs = []
    this.port = readConfiguredPort(this.homeDir)

    const child = utilityProcess.fork(serverEntryPath, [], {
      cwd: path.dirname(serverEntryPath),
      stdio: 'pipe',
      serviceName: 'dev-orchestrator-server',
      env: {
        ...process.env,
        NODE_ENV: 'production',
        PORT: String(this.port),
        CLIENT_DIST_DIR: clientDistDir,
        DEV_ORCHESTRATOR_RUNTIME: 'desktop',
        DEV_ORCHESTRATOR_HOME: this.homeDir,
      },
    })

    this.child = child

    child.stdout?.on('data', (buf: Buffer) => {
      this.appendLog(buf.toString('utf8'))
    })
    child.stderr?.on('data', (buf: Buffer) => {
      this.appendLog(buf.toString('utf8'))
    })
    child.on('message', (msg: unknown) => {
      if (msg && typeof msg === 'object' && !Array.isArray(msg)) {
        const raw = msg as { type?: string; requestId?: string }
        if (raw.type === 'google-vault:clear-ram-ack' && typeof raw.requestId === 'string') {
          const resolver = this.pendingClearAcks.get(raw.requestId)
          if (resolver) {
            this.pendingClearAcks.delete(raw.requestId)
            resolver()
          }
          return
        }
      }
      const reply = this.googleVault.handleUtilityBrokerMessage(msg)
      if (reply && this.child === child) {
        child.postMessage(reply)
      }
    })
    child.on('exit', (code) => {
      this.appendLog(`[server-runner] Embedded server exited with code ${code}`)
      if (this.child === child) this.child = null
      for (const resolver of this.pendingClearAcks.values()) resolver()
      this.pendingClearAcks.clear()
    })

    return this.port
  }

  async clearGoogleVaultSession(timeoutMs = 1200): Promise<void> {
    this.googleVault.clear()
    const proc = this.child
    if (!proc) return
    const requestId = crypto.randomUUID()
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingClearAcks.delete(requestId)
        resolve()
      }, timeoutMs)
      if (typeof timer.unref === 'function') timer.unref()
      this.pendingClearAcks.set(requestId, () => {
        clearTimeout(timer)
        resolve()
      })
      try {
        proc.postMessage({ type: 'google-vault:clear-ram', requestId })
      } catch {
        clearTimeout(timer)
        this.pendingClearAcks.delete(requestId)
        resolve()
      }
    })
  }

  async waitForServerHealth(port: number, timeoutMs = 15000): Promise<void> {
    const startedAt = Date.now()
    let lastError = 'Server chưa phản hồi'
    while (Date.now() - startedAt < timeoutMs) {
      if (!this.child && !this.stopping) {
        throw new Error(`Embedded server đã thoát trước khi sẵn sàng (${lastError}).`)
      }
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/health?fast=1`, {
          signal: AbortSignal.timeout(3000),
        })
        if (res.ok) return
        lastError = `HTTP ${res.status}`
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error)
      }
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
    throw new Error(`Hết thời gian chờ server sau ${Math.round(timeoutMs / 1000)}s (${lastError}).`)
  }

  async stopServer(): Promise<void> {
    this.stopping = true
    const proc = this.child
    if (!proc) return
    await new Promise<void>((resolve) => {
      let settled = false
      const finish = () => {
        if (settled) return
        settled = true
        resolve()
      }
      const timer = setTimeout(finish, 3000)
      proc.once('exit', () => {
        clearTimeout(timer)
        finish()
      })
      try {
        proc.kill()
      } catch {
        clearTimeout(timer)
        finish()
      }
    })
    this.child = null
  }
}
