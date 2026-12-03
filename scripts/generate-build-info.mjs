import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const repoRoot = path.resolve(__dirname, '..')

function runGit(args) {
  try {
    const out = execFileSync('git', args, {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
    return out || 'unknown'
  } catch {
    return 'unknown'
  }
}

function parseAuthorName(rawAuthor) {
  if (typeof rawAuthor === 'string') {
    const cleaned = rawAuthor.replace(/<[^>]*>/g, '').trim()
    return cleaned || 'Lê Trung Hiếu'
  }
  if (rawAuthor && typeof rawAuthor === 'object' && typeof rawAuthor.name === 'string') {
    return rawAuthor.name.trim() || 'Lê Trung Hiếu'
  }
  return 'Lê Trung Hiếu'
}

function normalizeRepositoryUrl(pkg) {
  const raw =
    typeof pkg.repository === 'string'
      ? pkg.repository
      : pkg.repository && typeof pkg.repository.url === 'string'
        ? pkg.repository.url
        : typeof pkg.homepage === 'string'
          ? pkg.homepage
          : 'https://github.com/trunghieudw/dev-orchestrator'
  return raw.replace(/^git\+/, '').replace(/\.git$/i, '').replace(/\/+$/, '')
}

function extractHandle(repoUrl, rawAuthor) {
  const repoMatch = repoUrl.match(/github\.com\/([^/]+)\//i)
  if (repoMatch && repoMatch[1]) return repoMatch[1]
  if (typeof rawAuthor === 'string') {
    const emailMatch = rawAuthor.match(/<([^@>]+)@/)
    if (emailMatch && emailMatch[1]) return emailMatch[1]
  }
  return 'trunghieudw'
}

const pkgPath = path.join(repoRoot, 'package.json')
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))

const repositoryUrl = normalizeRepositoryUrl(pkg)
const author = parseAuthorName(pkg.author)
const handle = extractHandle(repositoryUrl, pkg.author)
const commitSha = runGit(['rev-parse', '--short', 'HEAD'])
const commitFullSha = runGit(['rev-parse', 'HEAD'])
const branch = runGit(['rev-parse', '--abbrev-ref', 'HEAD'])
const channel = (process.env.DEV_ORCHESTRATOR_CHANNEL || 'stable').trim() || 'stable'

const buildInfo = {
  app: 'Dev Orchestrator',
  version: String(pkg.version || '1.0.0').trim(),
  author,
  handle,
  repositoryUrl,
  commitSha,
  commitFullSha,
  branch,
  builtAt: new Date().toISOString(),
  channel,
}

const outDir = path.join(repoRoot, 'server', 'dist')
fs.mkdirSync(outDir, { recursive: true })
const outPath = path.join(outDir, 'build-info.json')
fs.writeFileSync(outPath, `${JSON.stringify(buildInfo, null, 2)}\n`, 'utf8')

const versionFloorSrc = path.join(repoRoot, 'desktop-version-floor.json')
if (fs.existsSync(versionFloorSrc)) {
  const versionFloorDest = path.join(outDir, 'desktop-version-floor.json')
  fs.copyFileSync(versionFloorSrc, versionFloorDest)
}

console.log(
  `[build-info] ${buildInfo.app} v${buildInfo.version} (#${buildInfo.commitSha}, ${buildInfo.branch}) -> server/dist/build-info.json`,
)
