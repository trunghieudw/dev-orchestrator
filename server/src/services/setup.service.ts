import fs from 'node:fs/promises'
import path from 'node:path'
import {
  CURRENT_SCHEMA_VERSION,
  WORKSPACE_SCHEMA_VERSION,
  findDuplicateRepoId,
  getConfig,
  migrateWorkspaceConfig,
  reloadConfig,
  workspaceSchema,
  type AppConfig,
  type RepoConfig,
} from '../config'
import { assertSchemaNotNewer } from '../utils/storage-guard'
import { invalidateActivityCache } from './activity.service'
import { probeConfluencePat, type ConfluenceSelfInfo } from './confluence.service'
import { validateRepoPath } from './git.service'
import { clearJiraFieldCache, probeJiraPat, type JiraSelfInfo } from './jira.service'
import { readJsonFile, withFileLock, writeJsonAtomic, writeTextAtomic } from '../utils/json-file'

export type SetupState = {
  onboardingCompleted: boolean
  completedAt: string | null
}

export type SetupStatus = {
  needsOnboarding: boolean
  onboardingCompleted: boolean
  hasJiraPat: boolean
  maskedJiraPat: string | null
  hasConfluencePat: boolean
  maskedConfluencePat: string | null
  allowSelfSignedSsl: boolean
  jiraBaseUrl: string
  confluenceBaseUrl: string
  aiTasksRoot: string
  defaultBaseBranch: string
  repos: RepoConfig[]
}

export type SaveSetupInput = {
  jiraBaseUrl: string
  jiraPat?: string
  confluenceBaseUrl: string
  confluencePat?: string
  allowSelfSignedSsl: boolean
  aiTasksRoot?: string
  defaultBaseBranch?: string
  repos?: RepoConfig[]
}

let rootDirOverride: string | null = null

export function setSetupRootForTests(dir: string | null): void {
  rootDirOverride = dir
}

function activeRootDir(): string {
  return rootDirOverride ?? getConfig().homeDir
}

function setupStatePath(): string {
  return path.join(activeRootDir(), 'data', 'setup-state.json')
}

export function maskSecret(value: string | null | undefined): string | null {
  const trimmed = (value ?? '').trim()
  if (!trimmed) return null
  if (trimmed.length <= 4) return '••••'
  return `••••${trimmed.slice(-4)}`
}

function formatEnvValue(raw: string): string {
  const trimmed = raw.replace(/[\r\n]/g, '').trim()
  if (/[\s#"']/.test(trimmed)) {
    const escaped = trimmed.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    return `"${escaped}"`
  }
  return trimmed
}

/** Upserts keys into an existing .env file while preserving unrelated keys, comments, and line order. */
export function upsertEnvText(raw: string, updates: Record<string, string>): string {
  const eol = raw.includes('\r\n') ? '\r\n' : '\n'
  const lines = raw.length > 0 ? raw.replace(/\r\n/g, '\n').split('\n') : []
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()

  const seen = new Set<string>()
  const nextLines = lines.map((line) => {
    const match = line.match(/^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)\s*=/)
    if (!match) return line
    const key = match[2]!
    if (!Object.prototype.hasOwnProperty.call(updates, key)) return line
    seen.add(key)
    return `${match[1] ?? ''}${key}=${formatEnvValue(updates[key]!)}`
  })

  for (const [key, value] of Object.entries(updates)) {
    if (seen.has(key)) continue
    nextLines.push(`${key}=${formatEnvValue(value)}`)
  }

  return `${nextLines.join(eol)}${eol}`
}

async function readEnvBase(homeDir: string): Promise<string> {
  const envFile = path.join(homeDir, '.env')
  try {
    return await fs.readFile(envFile, 'utf8')
  } catch {
    if (rootDirOverride) return ''
    const exampleFile = path.join(getConfig().rootDir, '.env.example')
    try {
      return await fs.readFile(exampleFile, 'utf8')
    } catch {
      return ''
    }
  }
}

function normalizeHttpOrigin(rawUrl: string): string | null {
  const trimmed = rawUrl.trim()
  if (!trimmed) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.origin.toLowerCase()
  } catch {
    return null
  }
}

async function readSetupState(): Promise<SetupState> {
  const raw = await readJsonFile(setupStatePath())
  if (!raw || typeof raw !== 'object') {
    return { onboardingCompleted: false, completedAt: null }
  }
  const obj = raw as { onboardingCompleted?: unknown; completedAt?: unknown }
  return {
    onboardingCompleted: Boolean(obj.onboardingCompleted),
    completedAt: typeof obj.completedAt === 'string' ? obj.completedAt : null,
  }
}

export function buildSetupStatus(config: AppConfig, state: SetupState): SetupStatus {
  const hasJiraPat = Boolean(config.jiraPat.trim())
  const hasConfluencePat = Boolean(config.confluencePat.trim())
  return {
    needsOnboarding: !hasJiraPat,
    onboardingCompleted: state.onboardingCompleted,
    hasJiraPat,
    maskedJiraPat: maskSecret(config.jiraPat),
    hasConfluencePat,
    maskedConfluencePat: maskSecret(config.confluencePat),
    allowSelfSignedSsl: config.allowSelfSignedSsl,
    jiraBaseUrl: config.jiraBaseUrl,
    confluenceBaseUrl: config.confluenceBaseUrl,
    aiTasksRoot: config.aiTasksRoot,
    defaultBaseBranch: config.defaultBaseBranch,
    repos: config.repos,
  }
}

export async function getSetupStatus(): Promise<SetupStatus> {
  const config = rootDirOverride ? reloadConfig({ rootDir: rootDirOverride }) : getConfig()
  const state = await readSetupState()
  return buildSetupStatus(config, state)
}

export async function testJiraSetup(input: {
  baseUrl?: string
  pat?: string
  allowSelfSignedSsl?: boolean
}): Promise<{ ok: true; user: JiraSelfInfo } | { ok: false; error: string }> {
  const config = rootDirOverride ? reloadConfig({ rootDir: rootDirOverride }) : getConfig()
  const baseUrl = (input.baseUrl ?? '').trim() || config.jiraBaseUrl
  const targetOrigin = normalizeHttpOrigin(baseUrl)
  if (!targetOrigin) {
    return { ok: false, error: 'URL Jira không hợp lệ (chỉ hỗ trợ http:// hoặc https://)' }
  }
  const explicitPat = (input.pat ?? '').trim()
  let pat = explicitPat
  if (!pat) {
    const savedOrigin = normalizeHttpOrigin(config.jiraBaseUrl)
    if (!savedOrigin || targetOrigin !== savedOrigin) {
      return {
        ok: false,
        error: 'URL Jira đã đổi máy chủ — vui lòng nhập JIRA_PAT mới cho máy chủ này (không tái sử dụng PAT cũ).',
      }
    }
    pat = config.jiraPat
  }
  const allowSsl = input.allowSelfSignedSsl ?? config.allowSelfSignedSsl
  if (!pat) {
    return { ok: false, error: 'Vui lòng nhập Jira Personal Access Token (JIRA_PAT)' }
  }
  try {
    const user = await probeJiraPat({ baseUrl, pat, allowSelfSignedSsl: allowSsl })
    return { ok: true, user }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Không kiểm tra được kết nối Jira'
    return { ok: false, error: message }
  }
}

export async function testConfluenceSetup(input: {
  baseUrl?: string
  pat?: string
  allowSelfSignedSsl?: boolean
}): Promise<{ ok: true; user: ConfluenceSelfInfo } | { ok: false; error: string }> {
  const config = rootDirOverride ? reloadConfig({ rootDir: rootDirOverride }) : getConfig()
  const baseUrl = (input.baseUrl ?? '').trim() || config.confluenceBaseUrl
  const targetOrigin = normalizeHttpOrigin(baseUrl)
  if (!targetOrigin) {
    return { ok: false, error: 'URL Confluence không hợp lệ (chỉ hỗ trợ http:// hoặc https://)' }
  }
  const explicitPat = (input.pat ?? '').trim()
  let pat = explicitPat
  if (!pat) {
    const savedOrigin = normalizeHttpOrigin(config.confluenceBaseUrl)
    if (!savedOrigin || targetOrigin !== savedOrigin) {
      return {
        ok: false,
        error:
          'URL Confluence đã đổi máy chủ — vui lòng nhập CONFLUENCE_PAT mới cho máy chủ này (không tái sử dụng PAT cũ).',
      }
    }
    pat = config.confluencePat
  }
  const allowSsl = input.allowSelfSignedSsl ?? config.allowSelfSignedSsl
  if (!pat) {
    return { ok: false, error: 'Vui lòng nhập Confluence Personal Access Token (CONFLUENCE_PAT)' }
  }
  try {
    const user = await probeConfluencePat({ baseUrl, pat, allowSelfSignedSsl: allowSsl })
    return { ok: true, user }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Không kiểm tra được kết nối Confluence'
    return { ok: false, error: message }
  }
}

export async function validateSetupRepo(repoPath: string) {
  return validateRepoPath(repoPath)
}

export async function saveSetup(input: SaveSetupInput): Promise<SetupStatus> {
  return withFileLock('setup-save', async () => {
    const rootDir = activeRootDir()
    const currentWorkspaceRaw = (await fs.readFile(path.join(rootDir, 'workspace.config.json'), 'utf8')).replace(/^\uFEFF/, '')
    const parsedWorkspace = JSON.parse(currentWorkspaceRaw) as unknown
    const { config: currentWorkspace } = migrateWorkspaceConfig(parsedWorkspace)

    if (input.repos && input.repos.length > 0) {
      const dup = findDuplicateRepoId(input.repos)
      if (dup) {
        throw new Error(`Mã Repo ID "${dup}" bị trùng — mỗi Git repo cần một ID duy nhất.`)
      }
    }

    const nextWorkspace = workspaceSchema.parse({
      schemaVersion: WORKSPACE_SCHEMA_VERSION,
      jiraBaseUrl: input.jiraBaseUrl.trim().replace(/\/+$/, ''),
      confluenceBaseUrl: input.confluenceBaseUrl.trim().replace(/\/+$/, ''),
      aiTasksRoot: input.aiTasksRoot?.trim() || currentWorkspace.aiTasksRoot,
      defaultBaseBranch: input.defaultBaseBranch?.trim() || currentWorkspace.defaultBaseBranch,
      repos: input.repos && input.repos.length > 0 ? input.repos : currentWorkspace.repos,
      leaderMode: currentWorkspace.leaderMode,
    })

    const envUpdates: Record<string, string> = {
      ALLOW_SELF_SIGNED_SSL: input.allowSelfSignedSsl ? 'true' : 'false',
    }
    const nextJiraPat = input.jiraPat?.trim()
    const nextConfluencePat = input.confluencePat?.trim()
    if (nextJiraPat) envUpdates.JIRA_PAT = nextJiraPat
    if (nextConfluencePat) envUpdates.CONFLUENCE_PAT = nextConfluencePat

    const existingEnv = await readEnvBase(rootDir)
    const nextEnvText = upsertEnvText(existingEnv, envUpdates)

    await writeTextAtomic(path.join(rootDir, '.env'), nextEnvText)
    await writeJsonAtomic(path.join(rootDir, 'workspace.config.json'), nextWorkspace)

    for (const [key, value] of Object.entries(envUpdates)) {
      process.env[key] = value
    }

    const nextState: SetupState = {
      onboardingCompleted: true,
      completedAt: new Date().toISOString(),
    }
    await writeJsonAtomic(setupStatePath(), { schemaVersion: CURRENT_SCHEMA_VERSION, ...nextState })

    const reloaded = rootDirOverride
      ? reloadConfig({ rootDir: rootDirOverride, homeDir: rootDirOverride, overrideEnv: true })
      : reloadConfig({ homeDir: rootDir, overrideEnv: true })
    clearJiraFieldCache()
    if (!rootDirOverride) {
      invalidateActivityCache()
    }
    return buildSetupStatus(reloaded, nextState)
  })
}
