import fs from 'node:fs'
import path from 'node:path'

export type BuildInfo = {
  app: string
  version: string
  author: string
  handle: string
  repositoryUrl: string
  commitSha: string
  commitFullSha?: string
  branch?: string
  builtAt: string
  channel: string
}

export type LoadBuildInfoOptions = {
  buildInfoPath?: string
  rootPackageJsonPath?: string
}

const DEFAULT_APP = 'Dev Orchestrator'
const DEFAULT_AUTHOR = 'Lê Trung Hiếu'
const DEFAULT_HANDLE = 'trunghieudw'
const DEFAULT_REPO_URL = 'https://github.com/trunghieudw/dev-orchestrator'

function parseAuthorName(raw: unknown): string {
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/<[^>]*>/g, '').trim()
    return cleaned || DEFAULT_AUTHOR
  }
  if (raw && typeof raw === 'object' && typeof (raw as { name?: unknown }).name === 'string') {
    const cleaned = (raw as { name: string }).name.trim()
    return cleaned || DEFAULT_AUTHOR
  }
  return DEFAULT_AUTHOR
}

function normalizeRepoUrl(rawPkg: Record<string, unknown>): string {
  const repo = rawPkg.repository
  const candidate =
    typeof repo === 'string'
      ? repo
      : repo && typeof repo === 'object' && typeof (repo as { url?: unknown }).url === 'string'
        ? (repo as { url: string }).url
        : typeof rawPkg.homepage === 'string'
          ? rawPkg.homepage
          : DEFAULT_REPO_URL
  return candidate.replace(/^git\+/, '').replace(/\.git$/i, '').replace(/\/+$/, '') || DEFAULT_REPO_URL
}

function extractHandle(repoUrl: string, rawAuthor: unknown): string {
  const repoMatch = repoUrl.match(/github\.com\/([^/]+)\//i)
  if (repoMatch?.[1]) return repoMatch[1]
  if (typeof rawAuthor === 'string') {
    const emailMatch = rawAuthor.match(/<([^@>]+)@/)
    if (emailMatch?.[1]) return emailMatch[1]
  }
  return DEFAULT_HANDLE
}

function normalizeBuildInfoRecord(raw: Record<string, unknown>, fallback: BuildInfo): BuildInfo {
  const str = (key: string, defaultVal: string): string => {
    const value = raw[key]
    return typeof value === 'string' && value.trim() ? value.trim() : defaultVal
  }
  const optionalStr = (key: string): string | undefined => {
    const value = raw[key]
    return typeof value === 'string' && value.trim() ? value.trim() : undefined
  }
  return {
    app: str('app', fallback.app),
    version: str('version', fallback.version),
    author: str('author', fallback.author),
    handle: str('handle', fallback.handle),
    repositoryUrl: str('repositoryUrl', fallback.repositoryUrl).replace(/\/+$/, ''),
    commitSha: str('commitSha', fallback.commitSha),
    ...(optionalStr('commitFullSha') ? { commitFullSha: optionalStr('commitFullSha') } : {}),
    ...(optionalStr('branch') ? { branch: optionalStr('branch') } : {}),
    builtAt: typeof raw.builtAt === 'string' ? raw.builtAt.trim() : fallback.builtAt,
    channel: str('channel', fallback.channel),
  }
}

function loadFallbackFromPackageJson(rootPackageJsonPath?: string): BuildInfo {
  const candidates = rootPackageJsonPath
    ? [path.resolve(rootPackageJsonPath)]
    : [
        path.resolve(__dirname, '../../../package.json'),
        path.resolve(process.cwd(), 'package.json'),
        path.resolve(process.cwd(), '../package.json'),
      ]

  for (const pkgPath of candidates) {
    if (!fs.existsSync(pkgPath)) continue
    try {
      const parsed = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as Record<string, unknown>
      const version =
        typeof parsed.version === 'string' && parsed.version.trim() ? parsed.version.trim() : '1.0.0'
      const repositoryUrl = normalizeRepoUrl(parsed)
      const author = parseAuthorName(parsed.author)
      const handle = extractHandle(repositoryUrl, parsed.author)
      return {
        app: DEFAULT_APP,
        version,
        author,
        handle,
        repositoryUrl,
        commitSha: 'dev',
        builtAt: '',
        channel: 'dev',
      }
    } catch {
      // Thử ứng viên kế tiếp nếu package.json không đọc được.
    }
  }

  return {
    app: DEFAULT_APP,
    version: '1.0.0',
    author: DEFAULT_AUTHOR,
    handle: DEFAULT_HANDLE,
    repositoryUrl: DEFAULT_REPO_URL,
    commitSha: 'dev',
    builtAt: '',
    channel: 'dev',
  }
}

export function loadBuildInfo(options?: LoadBuildInfoOptions): BuildInfo {
  const fallback = loadFallbackFromPackageJson(options?.rootPackageJsonPath)

  const candidates = options?.buildInfoPath
    ? [path.resolve(options.buildInfoPath)]
    : [
        // Khi chạy từ desktop/resources/server/index.cjs
        path.resolve(__dirname, 'build-info.json'),
        // Khi chạy từ server/dist/utils/build-info.js
        path.resolve(__dirname, '../build-info.json'),
        // Khi chạy từ server/src/utils/build-info.ts (tsx)
        path.resolve(__dirname, '../../dist/build-info.json'),
      ]

  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue
    try {
      const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return normalizeBuildInfoRecord(parsed as Record<string, unknown>, fallback)
      }
    } catch {
      // Nếu file build-info.json bị hỏng, fallback an toàn về package.json.
    }
  }

  return fallback
}

let cachedBuildInfo: BuildInfo | null = null

export function getBuildInfo(): BuildInfo {
  if (!cachedBuildInfo) {
    cachedBuildInfo = loadBuildInfo()
  }
  return cachedBuildInfo
}

export function resetBuildInfoCache(): void {
  cachedBuildInfo = null
}
