import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getConfig, resolveAppHomeDir } from '../config'
import { getBuildInfo, type BuildInfo } from './build-info'
import { redactSecrets } from './http'
import { auditStorageSchemas, SchemaVersionTooNewError, type StorageGuardStatus } from './storage-guard'
import { evaluateVersionFloor, loadVersionFloor, type VersionFloorEvaluation } from './version-floor'

export type DiagnosticLogLevel = 'info' | 'warn' | 'error'

export type DiagnosticLogEntry = {
  id: number
  timestamp: string
  level: DiagnosticLogLevel
  source: string
  message: string
}

export type DiagnosticsBundle = {
  generatedAt: string
  app: {
    name: string
    version: string
    commitSha: string
    channel: string
    runtimeMode: 'single-server' | 'dev'
  }
  environment: {
    platform: NodeJS.Platform
    arch: string
    nodeVersion: string
  }
  storageGuard: StorageGuardStatus
  versionFloor: VersionFloorEvaluation
  configSummary: {
    port: number | null
    repoCount: number
    hasJiraBaseUrl: boolean
    hasConfluenceBaseUrl: boolean
    allowSelfSignedSsl: boolean
  }
  recentLogs: DiagnosticLogEntry[]
}

const MAX_DIAGNOSTIC_LOGS = 80
const GENERIC_REPO_NAMES = new Set(['core', 'node', 'test', 'app', 'api', 'web', 'server', 'client', 'desktop'])
const SENSITIVE_VAR_KEY_RE = /(?:token|secret|password|passwd|pwd|apikey|api[_-]?key|cookie|auth)/i
let nextLogId = 1
const diagnosticLogs: DiagnosticLogEntry[] = []

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function pushPathVariants(target: string[], rawPath: string): void {
  const trimmed = rawPath.trim()
  if (!trimmed) return
  target.push(trimmed)
  const slash = trimmed.replace(/\\/g, '/')
  const backslash = trimmed.replace(/\//g, '\\')
  if (slash !== trimmed) target.push(slash)
  if (backslash !== trimmed) target.push(backslash)
}

function collectRuntimeSecrets(): string[] {
  const secrets: string[] = []
  try {
    const config = getConfig()
    if (config.jiraPat) secrets.push(config.jiraPat)
    if (config.confluencePat) secrets.push(config.confluencePat)
    if (config.postmanApiKey) secrets.push(config.postmanApiKey)
    if (config.jiraBaseUrl) secrets.push(config.jiraBaseUrl)
    if (config.confluenceBaseUrl) secrets.push(config.confluenceBaseUrl)
    if (config.aiTasksRoot) pushPathVariants(secrets, config.aiTasksRoot)
    for (const repo of config.repos) {
      const repoName = repo.name.trim()
      if (repoName.length >= 5 && !GENERIC_REPO_NAMES.has(repoName.toLowerCase())) {
        secrets.push(repoName)
      }
      if (repo.path) pushPathVariants(secrets, repo.path)
    }

    const apiEnvPath = path.join(config.dataDir, 'api-environments.json')
    if (fs.existsSync(apiEnvPath)) {
      const parsed = JSON.parse(fs.readFileSync(apiEnvPath, 'utf8').replace(/^\uFEFF/, '')) as {
        environments?: Array<{
          accessToken?: unknown
          refreshToken?: unknown
          variables?: unknown
        }>
      }
      const envs = Array.isArray(parsed?.environments) ? parsed.environments : Array.isArray(parsed) ? parsed : []
      for (const env of envs) {
        if (!env || typeof env !== 'object') continue
        if (typeof env.accessToken === 'string' && env.accessToken.trim()) secrets.push(env.accessToken.trim())
        if (typeof env.refreshToken === 'string' && env.refreshToken.trim()) secrets.push(env.refreshToken.trim())
        if (Array.isArray(env.variables)) {
          for (const item of env.variables) {
            if (!item || typeof item !== 'object') continue
            const kv = item as { key?: unknown; value?: unknown }
            if (typeof kv.key === 'string' && typeof kv.value === 'string' && kv.value.trim() && SENSITIVE_VAR_KEY_RE.test(kv.key)) {
              secrets.push(kv.value.trim())
            }
          }
        } else if (env.variables && typeof env.variables === 'object') {
          for (const [k, v] of Object.entries(env.variables as Record<string, unknown>)) {
            if (typeof v === 'string' && v.trim() && SENSITIVE_VAR_KEY_RE.test(k)) {
              secrets.push(v.trim())
            }
          }
        }
      }
    }
  } catch {
    // Config might be unreadable in storage-guard mode; ignore safely.
  }
  return secrets
}

/**
 * Redacts PATs, auth headers, cookies, emails, user home paths, and configured internal endpoints.
 */
export function redactSensitiveText(input: string, extraSecrets: string[] = []): string {
  if (!input) return ''
  let text = redactSecrets(input)

  const candidates = [...collectRuntimeSecrets(), ...extraSecrets]
    .map((item) => item.trim())
    .filter((item) => item.length >= 4)
    .sort((a, b) => b.length - a.length)

  for (const secret of candidates) {
    const replacement = secret.startsWith('http://') || secret.startsWith('https://') ? '<INTERNAL_URL>' : '[REDACTED]'
    text = text.replace(new RegExp(escapeRegExp(secret), 'gi'), replacement)
  }

  const homeDir = os.homedir()
  if (homeDir && homeDir.length >= 4) {
    text = text.replace(new RegExp(escapeRegExp(homeDir), 'gi'), '<USER_HOME>')
    text = text.replace(new RegExp(escapeRegExp(homeDir.replace(/\\/g, '/')), 'gi'), '<USER_HOME>')
  }

  text = text
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [REDACTED]')
    .replace(/\b(Authorization|Cookie|Set-Cookie)\s*:\s*[^\r\n]+/gi, '$1: [REDACTED]')
    .replace(/\b(JSESSIONID|atlassian\.xsrf\.token|seraph\.rememberme\.cookie)\s*=\s*[^;\s]+/gi, '$1=[REDACTED]')
    .replace(
      /\b([a-z0-9_]*(?:pat|token|secret|password|passwd|apikey|api_key))\b(\s*[:=]\s*)(["']?)([^"'\s,;\r\n]{4,})\3/gi,
      '$1$2$3[REDACTED]$3',
    )
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[REDACTED_EMAIL]')
    .replace(/(?:[A-Za-z]:\\Users\\[^\\/\s"']+|[A-Za-z]:\/Users\/[^/\s"']+|\/Users\/[^/\s"']+|\/home\/[^/\s"']+)/gi, '<USER_HOME>')

  return text
}

export function recordDiagnosticLog(level: DiagnosticLogLevel, source: string, message: string): DiagnosticLogEntry {
  const entry: DiagnosticLogEntry = {
    id: nextLogId++,
    timestamp: new Date().toISOString(),
    level,
    source: redactSensitiveText(source),
    message: redactSensitiveText(message),
  }
  diagnosticLogs.push(entry)
  if (diagnosticLogs.length > MAX_DIAGNOSTIC_LOGS) {
    diagnosticLogs.splice(0, diagnosticLogs.length - MAX_DIAGNOSTIC_LOGS)
  }
  return entry
}

export function getRecentDiagnosticLogs(): DiagnosticLogEntry[] {
  return diagnosticLogs.map((entry) => ({ ...entry }))
}

export function clearDiagnosticLogsForTests(): void {
  diagnosticLogs.length = 0
  nextLogId = 1
}

export function buildDiagnosticsBundle(options?: {
  runtimeMode?: 'single-server' | 'dev'
  buildInfo?: BuildInfo
  homeDir?: string
  versionFloorPath?: string
}): { bundle: DiagnosticsBundle; markdown: string } {
  const buildInfo = options?.buildInfo ?? getBuildInfo()
  let homeDir = options?.homeDir ?? resolveAppHomeDir()
  let configSummary: DiagnosticsBundle['configSummary'] = {
    port: null,
    repoCount: 0,
    hasJiraBaseUrl: false,
    hasConfluenceBaseUrl: false,
    allowSelfSignedSsl: false,
  }

  try {
    const config = getConfig()
    if (!options?.homeDir) homeDir = config.homeDir
    configSummary = {
      port: config.port,
      repoCount: config.repos.length,
      hasJiraBaseUrl: Boolean(config.jiraBaseUrl),
      hasConfluenceBaseUrl: Boolean(config.confluenceBaseUrl),
      allowSelfSignedSsl: config.allowSelfSignedSsl,
    }
  } catch (error) {
    if (!(error instanceof SchemaVersionTooNewError)) {
      recordDiagnosticLog('warn', 'diagnostics', error instanceof Error ? error.message : String(error))
    }
  }

  const storageGuard = auditStorageSchemas(homeDir)
  const floorContract = loadVersionFloor(
    options?.versionFloorPath ? { filePath: options.versionFloorPath } : undefined,
  )
  const versionFloor = evaluateVersionFloor(buildInfo.version, floorContract)
  const recentLogs = getRecentDiagnosticLogs()

  const bundle: DiagnosticsBundle = {
    generatedAt: new Date().toISOString(),
    app: {
      name: buildInfo.app,
      version: buildInfo.version,
      commitSha: buildInfo.commitSha,
      channel: buildInfo.channel,
      runtimeMode: options?.runtimeMode ?? 'single-server',
    },
    environment: {
      platform: process.platform,
      arch: process.arch,
      nodeVersion: process.version,
    },
    storageGuard,
    versionFloor,
    configSummary,
    recentLogs,
  }

  const lines: string[] = [
    '### Dev Orchestrator — Sanitized Diagnostics Bundle',
    '',
    `- **Generated At:** ${bundle.generatedAt}`,
    `- **App Version:** v${bundle.app.version} (#${bundle.app.commitSha}, ${bundle.app.channel}, ${bundle.app.runtimeMode})`,
    `- **Environment:** ${bundle.environment.platform} (${bundle.environment.arch}) · Node ${bundle.environment.nodeVersion}`,
    `- **Storage Guard:** ${bundle.storageGuard.ok ? 'OK' : `BLOCKED (${bundle.storageGuard.conflicts.length} conflict)`} · Supported Schema v${bundle.storageGuard.supportedVersion}`,
    `- **Version Floor:** ${bundle.versionFloor.status} (minSupported=${bundle.versionFloor.minSupportedVersion}, minAutoUpdate=${bundle.versionFloor.minAutoUpdateVersion})`,
    `- **Config Summary:** port=${bundle.configSummary.port ?? 'n/a'}, repos=${bundle.configSummary.repoCount}, jira=${bundle.configSummary.hasJiraBaseUrl ? 'configured' : 'unset'}, confluence=${bundle.configSummary.hasConfluenceBaseUrl ? 'configured' : 'unset'}, allowSelfSignedSsl=${bundle.configSummary.allowSelfSignedSsl}`,
  ]

  if (bundle.storageGuard.conflicts.length > 0) {
    lines.push('', '#### Storage Conflicts')
    for (const conflict of bundle.storageGuard.conflicts) {
      lines.push(
        `- \`${conflict.relativePath}\`: found \`schemaVersion=${conflict.foundVersion}\` > supported \`v${conflict.supportedVersion}\``,
      )
    }
  }

  lines.push('', `#### Recent Logs (${bundle.recentLogs.length}/${MAX_DIAGNOSTIC_LOGS})`, '```text')
  if (bundle.recentLogs.length === 0) {
    lines.push('(no diagnostic events recorded)')
  } else {
    for (const entry of bundle.recentLogs) {
      lines.push(`[${entry.timestamp}] [${entry.level.toUpperCase()}] [${entry.source}] ${entry.message}`)
    }
  }
  lines.push('```')

  const markdown = redactSensitiveText(lines.join('\n'))
  return { bundle, markdown }
}
