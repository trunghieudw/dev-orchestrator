import fs from 'node:fs'
import path from 'node:path'

export const SUPPORTED_SCHEMA_VERSION = 1
export const WORKSPACE_SCHEMA_VERSION = 2
export const NOTES_SCHEMA_VERSION = 2
export const DESKTOP_SETTINGS_SCHEMA_VERSION = 2

export const SUPPORTED_SCHEMA_VERSIONS: Record<string, number> = {
  'workspace.config.json': WORKSPACE_SCHEMA_VERSION,
  'daily-logwork.config.json': SUPPORTED_SCHEMA_VERSION,
  'daily-logwork-history.json': SUPPORTED_SCHEMA_VERSION,
  'daily-report.config.json': SUPPORTED_SCHEMA_VERSION,
  'daily-report-drafts.json': SUPPORTED_SCHEMA_VERSION,
  'dev-notes.json': NOTES_SCHEMA_VERSION,
  'scheduler-state.json': SUPPORTED_SCHEMA_VERSION,
  'setup-state.json': SUPPORTED_SCHEMA_VERSION,
  'timers.json': SUPPORTED_SCHEMA_VERSION,
  'wip-snapshots.json': SUPPORTED_SCHEMA_VERSION,
  'api-environments.json': SUPPORTED_SCHEMA_VERSION,
  'desktop-settings.json': DESKTOP_SETTINGS_SCHEMA_VERSION,
  'jira-sync.config.json': SUPPORTED_SCHEMA_VERSION,
  'jira-notifications.json': SUPPORTED_SCHEMA_VERSION,
  'repo-runtime.json': SUPPORTED_SCHEMA_VERSION,
  'task-graph.json': SUPPORTED_SCHEMA_VERSION,
  'workflow-policy.json': SUPPORTED_SCHEMA_VERSION,
  'release-manifests.json': SUPPORTED_SCHEMA_VERSION,
  'google-bridge.json': SUPPORTED_SCHEMA_VERSION,
  'workspace-providers.json': SUPPORTED_SCHEMA_VERSION,
  'mcp-orchestrator.json': SUPPORTED_SCHEMA_VERSION,
}

export type StorageSchemaConflict = {
  relativePath: string
  foundVersion: number
  supportedVersion: number
}

export type StorageGuardStatus = {
  ok: boolean
  supportedVersion: number
  conflicts: StorageSchemaConflict[]
}

export class SchemaVersionTooNewError extends Error {
  readonly code = 'SCHEMA_VERSION_TOO_NEW'
  readonly fileName: string
  readonly foundVersion: number
  readonly supportedVersion: number

  constructor(fileName: string, foundVersion: number, supportedVersion: number) {
    super(
      `File "${fileName}" sử dụng schemaVersion=${foundVersion} mới hơn phiên bản ứng dụng hỗ trợ (v${supportedVersion}).`,
    )
    this.name = 'SchemaVersionTooNewError'
    this.fileName = fileName
    this.foundVersion = foundVersion
    this.supportedVersion = supportedVersion
  }
}

export function getSupportedSchemaVersion(fileName: string, override?: number): number {
  if (typeof override === 'number' && Number.isInteger(override) && override > 0) {
    return override
  }
  return SUPPORTED_SCHEMA_VERSIONS[fileName] ?? SUPPORTED_SCHEMA_VERSION
}

export function extractSchemaVersion(raw: unknown): number | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  const value = (raw as { schemaVersion?: unknown }).schemaVersion
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value
  }
  return null
}

/**
 * Guards against silently downgrading or overwriting data written by a newer version.
 * Never swallows errors and never renames files to .bak.
 */
export function assertSchemaNotNewer(
  raw: unknown,
  fileName: string,
  supportedVersion?: number,
): void {
  const limit = getSupportedSchemaVersion(fileName, supportedVersion)
  const foundVersion = extractSchemaVersion(raw)
  if (foundVersion !== null && foundVersion > limit) {
    throw new SchemaVersionTooNewError(fileName, foundVersion, limit)
  }
}

function inspectJsonCandidate(
  absPath: string,
  relativePath: string,
  conflicts: StorageSchemaConflict[],
): void {
  if (!fs.existsSync(absPath)) return
  try {
    const stat = fs.statSync(absPath)
    if (!stat.isFile()) return
    const rawText = fs.readFileSync(absPath, 'utf8').replace(/^\uFEFF/, '')
    const parsed = JSON.parse(rawText) as unknown
    const foundVersion = extractSchemaVersion(parsed)
    const fileName = path.basename(absPath)
    const supportedVersion = getSupportedSchemaVersion(fileName)
    if (foundVersion !== null && foundVersion > supportedVersion) {
      conflicts.push({
        relativePath,
        foundVersion,
        supportedVersion,
      })
    }
  } catch {
    // Không sửa, không xóa và không đổi tên file khi quét audit.
  }
}

function collectJsonFilesInDir(
  dirPath: string,
  relPrefix: string,
  conflicts: StorageSchemaConflict[],
): void {
  if (!fs.existsSync(dirPath)) return
  let entries: fs.Dirent[] = []
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.isFile()) continue
    const lower = entry.name.toLowerCase()
    if (!lower.endsWith('.json')) continue
    if (lower.endsWith('.bak') || lower.includes('.tmp')) continue
    inspectJsonCandidate(
      path.join(dirPath, entry.name),
      `${relPrefix}/${entry.name}`,
      conflicts,
    )
  }
}

export function auditStorageSchemas(homeDir: string): StorageGuardStatus {
  const conflicts: StorageSchemaConflict[] = []
  const resolvedHome = path.resolve(homeDir)

  inspectJsonCandidate(
    path.join(resolvedHome, 'workspace.config.json'),
    'workspace.config.json',
    conflicts,
  )

  const dataDir = path.join(resolvedHome, 'data')
  collectJsonFilesInDir(dataDir, 'data', conflicts)
  collectJsonFilesInDir(path.join(dataDir, 'api-tests'), 'data/api-tests', conflicts)

  return {
    ok: conflicts.length === 0,
    supportedVersion: SUPPORTED_SCHEMA_VERSION,
    conflicts,
  }
}
