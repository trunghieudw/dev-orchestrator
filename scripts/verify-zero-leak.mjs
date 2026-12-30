import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const repoRoot = path.resolve(__dirname, '..')

const PERSONAL_PATH_PATTERNS = [/\b[DE]:[\\/]/i, /C:[\\/]Users[\\/]/i, /\/Users\/[^/\s"']+/i]
const SENSITIVE_ENV_KEYS = ['JIRA_PAT', 'CONFLUENCE_PAT', 'POSTMAN_API_KEY', 'POSTMAN_WORKSPACE_ID', 'GITLAB_PAT']
const TEXT_EXTENSIONS = new Set([
  '.js',
  '.mjs',
  '.cjs',
  '.json',
  '.html',
  '.css',
  '.map',
  '.txt',
  '.svg',
  '.md',
])

const violations = []

function addViolation(file, reason) {
  violations.push({ file, reason })
}

function parseEnvContent(raw) {
  const entries = new Map()
  for (const line of raw.replace(/\r\n/g, '\n').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const match = trimmed.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)
    if (!match) continue
    const key = match[1]
    let value = match[2].trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    entries.set(key, value)
  }
  return entries
}

function collectLocalSecrets() {
  const secrets = []
  const seen = new Set()
  const envCandidates = [
    path.join(repoRoot, '.env'),
    path.join(os.homedir(), '.dev-orchestrator', '.env'),
  ]
  if (process.env.DEV_ORCHESTRATOR_HOME?.trim()) {
    envCandidates.push(path.join(path.resolve(process.env.DEV_ORCHESTRATOR_HOME.trim()), '.env'))
  }

  for (const envPath of envCandidates) {
    if (!fs.existsSync(envPath)) continue
    try {
      const parsed = parseEnvContent(fs.readFileSync(envPath, 'utf8'))
      for (const key of SENSITIVE_ENV_KEYS) {
        const value = (parsed.get(key) ?? '').trim()
        if (value.length >= 6 && !seen.has(value)) {
          seen.add(value)
          secrets.push({ key, value })
        }
      }
    } catch {
      // Ignore unreadable local .env files
    }
  }
  return secrets
}

function checkTemplateText(relPath, content, secrets) {
  for (const pattern of PERSONAL_PATH_PATTERNS) {
    if (pattern.test(content)) {
      addViolation(relPath, `Contains personal/machine path matching ${pattern}`)
    }
  }
  for (const secret of secrets) {
    if (content.includes(secret.value)) {
      addViolation(relPath, `Leaks local secret value (${secret.key})`)
    }
  }
}

function checkTrackedGitFiles() {
  let rawList = ''
  try {
    rawList = execFileSync('git', ['ls-files', '-z'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  } catch {
    return { checked: false, count: 0 }
  }

  const tracked = rawList.split('\0').filter(Boolean)
  for (const relPath of tracked) {
    const normalized = relPath.replace(/\\/g, '/')
    const base = path.posix.basename(normalized)

    if (base === '.env' || (base.startsWith('.env.') && base !== '.env.example')) {
      addViolation(normalized, 'Tracked .env file is prohibited')
    }
    if (base === 'workspace.config.json') {
      addViolation(normalized, 'Tracked workspace.config.json is prohibited (use workspace.config.example.json)')
    }
    if (normalized === 'data' || normalized.startsWith('data/')) {
      addViolation(normalized, 'Tracked runtime data/ file is prohibited')
    }
    if (/\.(?:pfx|p12|cer)$/i.test(base)) {
      addViolation(normalized, 'Tracked certificate/key file (.pfx/.p12/.cer) is prohibited')
    }
    if (/\.postman_collection\.json$/i.test(base)) {
      addViolation(normalized, 'Tracked Postman collection export is prohibited')
    }
  }
  return { checked: true, count: tracked.length }
}

function scanDistDirectory(distRelPath, secrets) {
  const distAbsPath = path.join(repoRoot, distRelPath)
  if (!fs.existsSync(distAbsPath)) {
    return { existed: false, scannedFiles: 0 }
  }

  let scannedFiles = 0
  function walk(currentDir) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true })
    for (const entry of entries) {
      const abs = path.join(currentDir, entry.name)
      const rel = path.relative(repoRoot, abs).replace(/\\/g, '/')

      if (entry.isDirectory()) {
        if (entry.name.toLowerCase() === 'data') {
          addViolation(rel, 'Runtime data/ directory must never be copied into dist/')
          continue
        }
        walk(abs)
        continue
      }

      if (
        entry.name === '.env' ||
        entry.name === '.env.local' ||
        entry.name === 'workspace.config.json' ||
        /\.(?:pfx|p12|cer|bak)$/i.test(entry.name)
      ) {
        addViolation(rel, 'Sensitive config/key/backup file must never appear in dist/')
        continue
      }

      const ext = path.extname(entry.name).toLowerCase()
      if (!TEXT_EXTENSIONS.has(ext)) continue
      scannedFiles += 1
      const content = fs.readFileSync(abs, 'utf8')
      for (const secret of secrets) {
        if (content.includes(secret.value)) {
          addViolation(rel, `Build output leaks local secret (${secret.key})`)
        }
      }
    }
  }

  walk(distAbsPath)
  return { existed: true, scannedFiles }
}

const localSecrets = collectLocalSecrets()

// 1. Validate .env.example
const envExamplePath = path.join(repoRoot, '.env.example')
if (!fs.existsSync(envExamplePath)) {
  addViolation('.env.example', 'Missing .env.example at repository root')
} else {
  const raw = fs.readFileSync(envExamplePath, 'utf8')
  checkTemplateText('.env.example', raw, localSecrets)
  const parsed = parseEnvContent(raw)
  for (const key of SENSITIVE_ENV_KEYS) {
    if (!parsed.has(key)) {
      addViolation('.env.example', `Missing key declaration ${key}=`)
    } else if ((parsed.get(key) ?? '').trim() !== '') {
      addViolation('.env.example', `Sensitive key ${key} must be empty in .env.example`)
    }
  }
}

// 2. Validate workspace.config.example.json
const workspaceExamplePath = path.join(repoRoot, 'workspace.config.example.json')
if (!fs.existsSync(workspaceExamplePath)) {
  addViolation('workspace.config.example.json', 'Missing workspace.config.example.json at repository root')
} else {
  const raw = fs.readFileSync(workspaceExamplePath, 'utf8')
  checkTemplateText('workspace.config.example.json', raw, localSecrets)
  try {
    const parsed = JSON.parse(raw)
    if (!parsed.jiraBaseUrl || !parsed.confluenceBaseUrl || !Array.isArray(parsed.repos) || parsed.repos.length === 0) {
      addViolation('workspace.config.example.json', 'Missing required fields (jiraBaseUrl, confluenceBaseUrl, repos)')
    }
  } catch (error) {
    addViolation('workspace.config.example.json', `Invalid JSON: ${error.message}`)
  }
}

// 3. Validate tracked Git files (git ls-files)
const gitStats = checkTrackedGitFiles()

// 4. Scan compiled dist & desktop bundle outputs if present
const serverDistStats = scanDistDirectory('server/dist', localSecrets)
const clientDistStats = scanDistDirectory('client/dist', localSecrets)
const desktopDistStats = scanDistDirectory('desktop/dist', localSecrets)
const desktopResStats = scanDistDirectory('desktop/resources', localSecrets)

if (violations.length > 0) {
  console.error(`[verify-zero-leak] FAILED — ${violations.length} violation(s) detected:`)
  for (const item of violations) {
    console.error(`  - ${item.file}: ${item.reason}`)
  }
  process.exit(1)
}

console.log(
  `[verify-zero-leak] PASS — templates clean` +
    `, git tracked (${gitStats.checked ? `${gitStats.count} files` : 'git unavailable'})` +
    `, server/dist (${serverDistStats.existed ? `${serverDistStats.scannedFiles} files` : 'not built'})` +
    `, client/dist (${clientDistStats.existed ? `${clientDistStats.scannedFiles} files` : 'not built'})` +
    `, desktop/dist (${desktopDistStats.existed ? `${desktopDistStats.scannedFiles} files` : 'not built'})` +
    `, desktop/resources (${desktopResStats.existed ? `${desktopResStats.scannedFiles} files` : 'not built'}).`,
)
process.exit(0)
