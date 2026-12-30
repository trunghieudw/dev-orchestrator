import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import dotenv from 'dotenv'
import { z } from 'zod'
import { BASE_REF_ERROR, isValidBaseRef } from './utils/git-ref'
import { assertSchemaNotNewer } from './utils/storage-guard'

export const CURRENT_SCHEMA_VERSION = 1
export const WORKSPACE_SCHEMA_VERSION = 2

export const LEADER_MODES = ['auto', 'on', 'off'] as const
export type LeaderModeSetting = (typeof LEADER_MODES)[number]

const PROJECT_KEY_RE = /^[A-Z][A-Z0-9_]{0,39}$/

export const leaderMemberSchema = z.object({
  username: z.string().trim().min(1, 'Thiếu username thành viên').max(120),
  displayName: z.string().trim().min(1, 'Thiếu tên hiển thị thành viên').max(160),
  role: z.string().trim().max(80).optional().default(''),
  dailyTargetHours: z.number().positive().max(24).optional().default(9),
})

export const leaderBaUserSchema = z.object({
  username: z.string().trim().min(1, 'Thiếu username BA').max(120),
  displayName: z.string().trim().min(1, 'Thiếu tên hiển thị BA').max(160),
})

export const leaderThresholdsSchema = z.object({
  staleInProgressDays: z.number().int().min(1).max(60).default(3),
  staleReviewDays: z.number().int().min(1).max(60).default(2),
  overloadTaskCount: z.number().int().min(1).max(50).default(4),
  overloadRemainingHours: z.number().positive().max(200).default(24),
  dailyLogworkTargetHours: z.number().positive().max(24).default(9),
})

export const leaderModeConfigSchema = z.object({
  mode: z.enum(LEADER_MODES).default('auto'),
  projectKey: z
    .string()
    .trim()
    .max(40)
    .transform((value) => value.toUpperCase())
    .refine((value) => value === '' || PROJECT_KEY_RE.test(value), {
      message: 'Mã project Jira không hợp lệ (ví dụ: ERP)',
    })
    .default(''),
  members: z.array(leaderMemberSchema).max(50).default([]),
  baUsers: z.array(leaderBaUserSchema).max(30).default([]),
  triageJqlOverride: z.string().trim().max(1000).default(''),
  thresholds: leaderThresholdsSchema.default({}),
})

export type LeaderMemberConfig = z.infer<typeof leaderMemberSchema>
export type LeaderBaUserConfig = z.infer<typeof leaderBaUserSchema>
export type LeaderThresholdsConfig = z.infer<typeof leaderThresholdsSchema>
export type LeaderModeConfig = z.infer<typeof leaderModeConfigSchema>

export function defaultLeaderModeConfig(): LeaderModeConfig {
  return leaderModeConfigSchema.parse({})
}

/** Nhánh gốc riêng của repo; chuỗi rỗng được coi như không đặt (dùng `defaultBaseBranch`). */
export const repoBaseBranchSchema = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value ? value : undefined))
  .refine((value) => value === undefined || isValidBaseRef(value), { message: BASE_REF_ERROR })

export const REPO_RUNTIME_ROLES = ['backend', 'frontend', 'fullstack', 'mobile', 'other'] as const
export type RepoRuntimeRole = (typeof REPO_RUNTIME_ROLES)[number]

export const REPO_RUNTIME_STACKS = [
  'dotnet',
  'angular',
  'react-vite',
  'react-cra',
  'nextjs',
  'flutter',
  'react-native',
  'expo',
  'dotnet-maui',
  'android-native',
  'maven',
  'gradle',
  'node',
  'other',
] as const
export type RepoRuntimeStack = (typeof REPO_RUNTIME_STACKS)[number]

export const REPO_PACKAGE_MANAGERS = ['npm', 'pnpm', 'yarn', 'bun', 'dotnet', 'flutter', 'gradle', 'maven'] as const
export type RepoPackageManager = (typeof REPO_PACKAGE_MANAGERS)[number]

export const MOBILE_PLATFORMS = ['android', 'ios', 'both'] as const
export type MobilePlatform = (typeof MOBILE_PLATFORMS)[number]

export const MOBILE_UI_TEST_TOOLS = ['maestro', 'integration_test', 'uiautomator', 'none'] as const
export type MobileUiTestTool = (typeof MOBILE_UI_TEST_TOOLS)[number]

export const repoMobileRuntimeSchema = z.object({
  platform: z.enum(MOBILE_PLATFORMS).optional(),
  avdName: z
    .string()
    .trim()
    .max(120, 'Tên AVD tối đa 120 ký tự')
    .optional()
    .transform((value) => (value ? value : undefined)),
  appId: z
    .string()
    .trim()
    .max(160, 'App/Package ID tối đa 160 ký tự')
    .optional()
    .transform((value) => (value ? value : undefined)),
  uiTestTool: z.enum(MOBILE_UI_TEST_TOOLS).optional(),
  reversePorts: z
    .array(z.number().int('Cổng phải là số nguyên').min(1, 'Cổng tối thiểu 1').max(65535, 'Cổng tối đa 65535'))
    .max(10, 'Tối đa 10 cổng reverse')
    .optional(),
})

export type RepoMobileRuntimeConfig = z.infer<typeof repoMobileRuntimeSchema>

export function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

export const repoRuntimeSchema = z.object({
  role: z.enum(REPO_RUNTIME_ROLES).optional(),
  stack: z.enum(REPO_RUNTIME_STACKS).optional(),
  packageManager: z.enum(REPO_PACKAGE_MANAGERS).optional(),
  startupProjectPath: z
    .string()
    .trim()
    .max(300, 'Đường dẫn startup project tối đa 300 ký tự')
    .optional()
    .transform((value) => (value ? value : undefined)),
  launchProfile: z
    .string()
    .trim()
    .max(120, 'Tên launch profile tối đa 120 ký tự')
    .optional()
    .transform((value) => (value ? value : undefined)),
  proxyConfigPath: z
    .string()
    .trim()
    .max(300, 'Đường dẫn proxy config tối đa 300 ký tự')
    .optional()
    .transform((value) => (value ? value : undefined)),
  hasUnitTests: z.boolean().optional(),
  buildCmd: z
    .string()
    .trim()
    .max(300, 'Lệnh build tối đa 300 ký tự')
    .optional()
    .transform((value) => (value ? value : undefined)),
  testCmd: z
    .string()
    .trim()
    .max(300, 'Lệnh test tối đa 300 ký tự')
    .optional()
    .transform((value) => (value ? value : undefined)),
  startCmd: z
    .string()
    .trim()
    .max(300, 'Lệnh start tối đa 300 ký tự')
    .optional()
    .transform((value) => (value ? value : undefined)),
  healthUrl: z
    .string()
    .trim()
    .max(500, 'Health URL tối đa 500 ký tự')
    .optional()
    .transform((value) => (value ? value : undefined))
    .refine((value) => value === undefined || isSafeHttpUrl(value), {
      message: 'Health URL phải bắt đầu bằng http:// hoặc https:// hợp lệ',
    }),
  readyTimeoutSec: z
    .number()
    .int('Timeout phải là số nguyên')
    .min(5, 'Timeout tối thiểu 5 giây')
    .max(180, 'Timeout tối đa 180 giây')
    .optional(),
  notes: z
    .string()
    .trim()
    .max(1000, 'Ghi chú runtime tối đa 1000 ký tự')
    .optional()
    .transform((value) => (value ? value : undefined)),
  mobile: repoMobileRuntimeSchema.optional(),
})

export type RepoRuntimeConfig = z.infer<typeof repoRuntimeSchema>

export function normalizeRepoMobileRuntime(mobile?: RepoMobileRuntimeConfig | null): RepoMobileRuntimeConfig | undefined {
  if (!mobile) return undefined
  const out: RepoMobileRuntimeConfig = {}
  if (mobile.platform) out.platform = mobile.platform
  if (mobile.avdName?.trim()) out.avdName = mobile.avdName.trim()
  if (mobile.appId?.trim()) out.appId = mobile.appId.trim()
  if (mobile.uiTestTool) out.uiTestTool = mobile.uiTestTool
  if (Array.isArray(mobile.reversePorts) && mobile.reversePorts.length > 0) {
    out.reversePorts = [...new Set(mobile.reversePorts)]
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** Loại bỏ object runtime rỗng để giữ `data/repo-runtime.json` gọn và tương thích ngược. */
export function normalizeRepoRuntime(runtime?: RepoRuntimeConfig | null): RepoRuntimeConfig | undefined {
  if (!runtime) return undefined
  const out: RepoRuntimeConfig = {}
  if (runtime.role) out.role = runtime.role
  if (runtime.stack) out.stack = runtime.stack
  if (runtime.packageManager) out.packageManager = runtime.packageManager
  if (runtime.startupProjectPath?.trim()) out.startupProjectPath = runtime.startupProjectPath.trim()
  if (runtime.launchProfile?.trim()) out.launchProfile = runtime.launchProfile.trim()
  if (runtime.proxyConfigPath?.trim()) out.proxyConfigPath = runtime.proxyConfigPath.trim()
  if (typeof runtime.hasUnitTests === 'boolean') out.hasUnitTests = runtime.hasUnitTests
  if (runtime.buildCmd?.trim()) out.buildCmd = runtime.buildCmd.trim()
  if (runtime.testCmd?.trim()) out.testCmd = runtime.testCmd.trim()
  if (runtime.startCmd?.trim()) out.startCmd = runtime.startCmd.trim()
  if (runtime.healthUrl?.trim()) out.healthUrl = runtime.healthUrl.trim()
  if (typeof runtime.readyTimeoutSec === 'number' && Number.isFinite(runtime.readyTimeoutSec)) {
    out.readyTimeoutSec = runtime.readyTimeoutSec
  }
  if (runtime.notes?.trim()) out.notes = runtime.notes.trim()
  const normalizedMobile = normalizeRepoMobileRuntime(runtime.mobile)
  if (normalizedMobile) out.mobile = normalizedMobile
  return Object.keys(out).length > 0 ? out : undefined
}

const repoSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().trim().min(1),
  path: z.string().trim().min(1),
  matchKeywords: z.array(z.string().trim().min(1)).min(1),
  baseBranch: repoBaseBranchSchema,
})

/** Trả về mã ID đầu tiên bị trùng (không phân biệt hoa/thường sau khi trim), hoặc `null` nếu hợp lệ. */
export function findDuplicateRepoId(repos: ReadonlyArray<{ id: string }>): string | null {
  const seen = new Set<string>()
  for (const repo of repos) {
    const trimmed = repo.id.trim()
    if (!trimmed) continue
    const key = trimmed.toLowerCase()
    if (seen.has(key)) return trimmed
    seen.add(key)
  }
  return null
}

/**
 * Đảm bảo mọi repo trong `workspace.config.json` có `id` duy nhất (so sánh không phân biệt hoa/thường),
 * tự gắn hậu tố `-2`, `-3` cho bản trùng cũ để không bao giờ gây duplicate tick/state ở UI.
 */
export function deduplicateWorkspaceRepos(repos: RepoConfig[]): { repos: RepoConfig[]; changed: boolean } {
  const seen = new Set<string>()
  let changed = false
  const nextRepos = repos.map((repo) => {
    const rawId = repo.id.trim()
    const baseKey = rawId.toLowerCase()
    if (!seen.has(baseKey)) {
      seen.add(baseKey)
      if (rawId !== repo.id) changed = true
      return rawId !== repo.id ? { ...repo, id: rawId } : repo
    }
    let suffix = 2
    while (seen.has(`${baseKey}-${suffix}`)) suffix += 1
    const uniqueId = `${rawId}-${suffix}`
    seen.add(uniqueId.toLowerCase())
    changed = true
    return { ...repo, id: uniqueId }
  })
  return { repos: nextRepos, changed }
}

export const workspaceSchema = z.object({
  schemaVersion: z.number().int().positive().optional().default(WORKSPACE_SCHEMA_VERSION),
  jiraBaseUrl: z.string().url(),
  confluenceBaseUrl: z.string().url(),
  aiTasksRoot: z.string().min(1),
  defaultBaseBranch: z.string().min(1),
  repos: z.array(repoSchema).min(1),
  leaderMode: leaderModeConfigSchema.optional().default(defaultLeaderModeConfig),
})

export type RepoConfig = z.infer<typeof repoSchema>
export type WorkspaceConfig = z.infer<typeof workspaceSchema>

export type AppConfig = WorkspaceConfig & {
  port: number
  jiraPat: string
  confluencePat: string
  postmanApiKey: string
  postmanWorkspaceId: string
  gitlabBaseUrl: string
  gitlabPat: string
  googleOauthClientId: string
  googleOauthClientSecret: string
  allowSelfSignedSsl: boolean
  /** Repository / application root directory (used to locate client/dist & templates). */
  rootDir: string
  /** User-private config & data directory (defaults to %USERPROFILE%\.dev-orchestrator). */
  homeDir: string
  /** Persistent JSON data directory inside homeDir (%USERPROFILE%\.dev-orchestrator\data). */
  dataDir: string
}

export function resolveAppHomeDir(override?: string): string {
  const direct = override?.trim()
  if (direct) return path.resolve(direct)
  const fromEnv = process.env.DEV_ORCHESTRATOR_HOME?.trim()
  if (fromEnv) return path.resolve(fromEnv)
  return path.join(os.homedir(), '.dev-orchestrator')
}

export function findProjectRoot(start: string): string {
  let dir = path.resolve(start)
  for (let i = 0; i < 6; i += 1) {
    const pkgPath = path.join(dir, 'package.json')
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as { name?: string; workspaces?: unknown }
        if (pkg.name === 'dev-orchestrator' || Array.isArray(pkg.workspaces)) {
          return dir
        }
      } catch {
        // Continue climbing if package.json is unreadable
      }
    }
    if (fs.existsSync(path.join(dir, 'workspace.config.example.json'))) return dir
    if (fs.existsSync(path.join(dir, 'workspace.config.json'))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return path.resolve(start)
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '')
}

function copyDirIfMissing(srcDir: string, dstDir: string): void {
  if (!fs.existsSync(srcDir)) return
  fs.mkdirSync(dstDir, { recursive: true })
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name)
    const dstPath = path.join(dstDir, entry.name)
    if (entry.isDirectory()) {
      copyDirIfMissing(srcPath, dstPath)
    } else if (!fs.existsSync(dstPath)) {
      fs.copyFileSync(srcPath, dstPath)
    }
  }
}

export function defaultWorkspaceConfig(homeDir: string): WorkspaceConfig {
  return {
    schemaVersion: WORKSPACE_SCHEMA_VERSION,
    jiraBaseUrl: 'https://jira.example.com',
    confluenceBaseUrl: 'https://confluence.example.com',
    aiTasksRoot: path.join(homeDir, 'tasks').replace(/\\/g, '/'),
    defaultBaseBranch: 'origin/staging',
    repos: [
      {
        id: 'be',
        name: 'backend-repo',
        path: path.join(homeDir, 'repos', 'backend-repo').replace(/\\/g, '/'),
        matchKeywords: ['[BE]', '[DEV][BE]', '[FS]'],
      },
      {
        id: 'fe',
        name: 'frontend-repo',
        path: path.join(homeDir, 'repos', 'frontend-repo').replace(/\\/g, '/'),
        matchKeywords: ['[FE]', '[DEV][FE]', '[FS]'],
      },
    ],
    leaderMode: defaultLeaderModeConfig(),
  }
}

export function migrateWorkspaceConfig(raw: unknown): { config: WorkspaceConfig; migrated: boolean } {
  assertSchemaNotNewer(raw, 'workspace.config.json')
  const rawRecord = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const prevVersion = typeof rawRecord.schemaVersion === 'number' ? rawRecord.schemaVersion : 1
  const hadLeaderMode = rawRecord.leaderMode !== undefined && rawRecord.leaderMode !== null
  const parsed = workspaceSchema.parse(raw)
  const deduped = deduplicateWorkspaceRepos(parsed.repos)
  const migrated = prevVersion < WORKSPACE_SCHEMA_VERSION || !hadLeaderMode || deduped.changed
  return {
    config: {
      ...parsed,
      repos: deduped.repos,
      schemaVersion: WORKSPACE_SCHEMA_VERSION,
      leaderMode: parsed.leaderMode ?? defaultLeaderModeConfig(),
    },
    migrated,
  }
}

function writeWorkspaceSyncAtomic(filePath: string, payload: WorkspaceConfig): void {
  const tempPath = `${filePath}.tmp-${process.pid}-${Date.now()}`
  try {
    fs.writeFileSync(tempPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
    fs.renameSync(tempPath, filePath)
  } catch {
    try {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath)
    } catch {
      // Ignore cleanup failure
    }
  }
}

/**
 * Ensures `%USERPROFILE%\.dev-orchestrator` exists and holds `.env`, `workspace.config.json`,
 * and `data/`. Safely migrates legacy files from `projectRoot` if present and not yet in `homeDir`,
 * or initializes clean defaults on a fresh machine so the onboarding wizard boots cleanly.
 */
export function ensureUserHomeInitialized(
  homeDir: string,
  projectRoot: string,
  options?: { migrateLegacy?: boolean },
): void {
  const dataDir = path.join(homeDir, 'data')
  fs.mkdirSync(dataDir, { recursive: true })

  const migrateLegacy =
    options?.migrateLegacy !== false && path.resolve(homeDir).toLowerCase() !== path.resolve(projectRoot).toLowerCase()

  const homeEnv = path.join(homeDir, '.env')
  const legacyEnv = path.join(projectRoot, '.env')
  const exampleEnv = path.join(projectRoot, '.env.example')
  if (!fs.existsSync(homeEnv)) {
    if (migrateLegacy && fs.existsSync(legacyEnv)) {
      fs.copyFileSync(legacyEnv, homeEnv)
    } else if (fs.existsSync(exampleEnv)) {
      fs.copyFileSync(exampleEnv, homeEnv)
    } else {
      fs.writeFileSync(homeEnv, 'PORT=3456\nJIRA_PAT=\nCONFLUENCE_PAT=\nGITLAB_BASE_URL=\nGITLAB_PAT=\nALLOW_SELF_SIGNED_SSL=true\n', 'utf8')
    }
  }

  const homeWorkspace = path.join(homeDir, 'workspace.config.json')
  const legacyWorkspace = path.join(projectRoot, 'workspace.config.json')
  if (!fs.existsSync(homeWorkspace)) {
    if (migrateLegacy && fs.existsSync(legacyWorkspace)) {
      fs.copyFileSync(legacyWorkspace, homeWorkspace)
    } else {
      fs.writeFileSync(homeWorkspace, `${JSON.stringify(defaultWorkspaceConfig(homeDir), null, 2)}\n`, 'utf8')
    }
  }

  if (migrateLegacy) {
    const legacyData = path.join(projectRoot, 'data')
    if (fs.existsSync(legacyData)) {
      copyDirIfMissing(legacyData, dataDir)
    }
  }
}

export function loadConfig(options?: {
  rootDir?: string
  homeDir?: string
  overrideEnv?: boolean
  migrateLegacy?: boolean
}): AppConfig {
  const projectRoot = options?.rootDir ? path.resolve(options.rootDir) : findProjectRoot(process.cwd())
  // When tests explicitly pass `rootDir` without `homeDir`, keep them isolated in that temp folder.
  const homeDir = options?.homeDir
    ? path.resolve(options.homeDir)
    : options?.rootDir
      ? path.resolve(options.rootDir)
      : resolveAppHomeDir()

  ensureUserHomeInitialized(homeDir, projectRoot, { migrateLegacy: options?.migrateLegacy })

  dotenv.config({ path: path.join(homeDir, '.env'), override: options?.overrideEnv ?? false })

  const port = Number(process.env.PORT || 3456)
  if (!Number.isFinite(port) || port <= 0) {
    throw new Error('PORT không hợp lệ')
  }

  const allowRaw = (process.env.ALLOW_SELF_SIGNED_SSL ?? 'true').trim().toLowerCase()
  const allowSelfSignedSsl = allowRaw === 'true' || allowRaw === '1' || allowRaw === 'yes'

  const workspacePath = path.join(homeDir, 'workspace.config.json')
  const raw = fs.readFileSync(workspacePath, 'utf8').replace(/^\uFEFF/, '')
  const parsedWorkspace = JSON.parse(raw) as unknown
  const { config: workspace, migrated } = migrateWorkspaceConfig(parsedWorkspace)
  if (migrated) {
    writeWorkspaceSyncAtomic(workspacePath, workspace)
  }

  return {
    ...workspace,
    schemaVersion: WORKSPACE_SCHEMA_VERSION,
    jiraBaseUrl: stripTrailingSlash(workspace.jiraBaseUrl),
    confluenceBaseUrl: stripTrailingSlash(workspace.confluenceBaseUrl),
    port,
    jiraPat: (process.env.JIRA_PAT ?? '').trim(),
    confluencePat: (process.env.CONFLUENCE_PAT ?? '').trim(),
    postmanApiKey: (process.env.POSTMAN_API_KEY ?? '').trim(),
    postmanWorkspaceId: (process.env.POSTMAN_WORKSPACE_ID ?? '').trim(),
    gitlabBaseUrl: stripTrailingSlash((process.env.GITLAB_BASE_URL ?? '').trim()),
    gitlabPat: (process.env.GITLAB_PAT ?? '').trim(),
    googleOauthClientId: (process.env.GOOGLE_OAUTH_CLIENT_ID ?? '').trim(),
    googleOauthClientSecret: (process.env.GOOGLE_OAUTH_CLIENT_SECRET ?? '').trim(),
    allowSelfSignedSsl,
    rootDir: projectRoot,
    homeDir,
    dataDir: path.join(homeDir, 'data'),
  }
}

let cached: AppConfig | null = null

export function getConfig(): AppConfig {
  if (!cached) cached = loadConfig()
  return cached
}

export function reloadConfig(options?: {
  rootDir?: string
  homeDir?: string
  overrideEnv?: boolean
  migrateLegacy?: boolean
}): AppConfig {
  cached = loadConfig(options)
  return cached
}

export function resetConfigCacheForTests(): void {
  cached = null
}

export const ISSUE_KEY_RE = /^[A-Z][A-Z0-9]+-\d+$/

export function normalizeIssueKey(input: string): string {
  const trimmed = input.trim().toUpperCase()
  if (!ISSUE_KEY_RE.test(trimmed)) {
    throw new Error('Mã issue không hợp lệ. Ví dụ: PROJ-101')
  }
  return trimmed
}
