import fs from 'node:fs'
import path from 'node:path'
import { normalizeRepoRuntime, type RepoPackageManager, type RepoRuntimeConfig, type RepoRuntimeRole } from '../config'

export type DotnetStartupCandidate = {
  projectPath: string
  name: string
  launchProfile?: string
  startCmd: string
  healthUrl?: string
  isWeb: boolean
}

export type RepoRuntimeDetectionResult = {
  exists: boolean
  detected: RepoRuntimeConfig | null
  source: string | null
  message: string | null
  candidates?: DotnetStartupCandidate[]
}

const FRONTEND_DEPS = [
  'react',
  'react-dom',
  'vue',
  '@angular/core',
  'next',
  'nuxt',
  'svelte',
  'vite',
  '@vitejs/plugin-react',
  'solid-js',
]

const BACKEND_DEPS = [
  'express',
  '@nestjs/core',
  'fastify',
  'koa',
  'hapi',
  '@hapi/hapi',
  '@adonisjs/core',
  'typeorm',
  'prisma',
  '@prisma/client',
  'mongoose',
  'sequelize',
  'drizzle-orm',
]

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'bin', 'obj', '.next', 'coverage', 'target'])
const MAX_SCAN_DEPTH = 3

function detectPackageManager(repoDir: string): Exclude<RepoPackageManager, 'dotnet' | 'flutter' | 'gradle' | 'maven'> {
  if (fs.existsSync(path.join(repoDir, 'pnpm-lock.yaml'))) return 'pnpm'
  if (fs.existsSync(path.join(repoDir, 'yarn.lock'))) return 'yarn'
  if (fs.existsSync(path.join(repoDir, 'bun.lockb')) || fs.existsSync(path.join(repoDir, 'bun.lock'))) return 'bun'
  return 'npm'
}

function pmRun(pm: 'pnpm' | 'yarn' | 'bun' | 'npm', script: string): string {
  if (script === 'test') return pm === 'npm' ? 'npm test' : `${pm} test`
  if (script === 'start' && pm === 'npm') return 'npm start'
  if (pm === 'yarn') return `yarn ${script}`
  return `${pm} run ${script}`
}

function isPlaceholderTestScript(cmd: string): boolean {
  return /no test specified/i.test(cmd)
}

function classifyNodeRole(deps: Record<string, unknown>, devDeps: Record<string, unknown>): RepoRuntimeRole {
  const names = new Set([...Object.keys(deps), ...Object.keys(devDeps)])
  const hasFrontend = FRONTEND_DEPS.some((pkg) => names.has(pkg))
  const hasBackend = BACKEND_DEPS.some((pkg) => names.has(pkg))
  if (hasFrontend && hasBackend) return 'fullstack'
  if (hasFrontend) return 'frontend'
  if (hasBackend) return 'backend'
  return 'other'
}

function readTextSafe(filePath: string): string | null {
  try {
    if (!fs.existsSync(filePath)) return null
    return fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '')
  } catch {
    return null
  }
}

/**
 * Strip `//` and block comments plus trailing commas outside JSON strings
 * so `launchSettings.json` and `angular.json` parse safely without breaking `http://` URLs.
 */
export function parseJsoncSafe<T = unknown>(raw: string): T | null {
  let noComments = ''
  let inString = false
  let escaped = false
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!
    const next = raw[i + 1]
    if (inString) {
      noComments += ch
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      noComments += ch
      continue
    }
    if (ch === '/' && next === '/') {
      while (i < raw.length && raw[i] !== '\n') i += 1
      if (i < raw.length) noComments += '\n'
      continue
    }
    if (ch === '/' && next === '*') {
      i += 2
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i += 1
      i += 1
      continue
    }
    noComments += ch
  }

  let cleaned = ''
  inString = false
  escaped = false
  for (let i = 0; i < noComments.length; i += 1) {
    const ch = noComments[i]!
    if (inString) {
      cleaned += ch
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      cleaned += ch
      continue
    }
    if (ch === ',') {
      let j = i + 1
      while (j < noComments.length && /\s/.test(noComments[j]!)) j += 1
      if (noComments[j] === '}' || noComments[j] === ']') {
        continue
      }
    }
    cleaned += ch
  }

  try {
    return JSON.parse(cleaned) as T
  } catch {
    return null
  }
}

function readAndroidApplicationId(gradleFilePaths: readonly string[]): string | undefined {
  for (const filePath of gradleFilePaths) {
    const content = readTextSafe(filePath)
    if (!content) continue
    const match = /\bapplicationId\s*=?\s*["']([^"']+)["']/.exec(content)
    if (match?.[1]?.trim()) return match[1].trim()
  }
  return undefined
}

function readExpoAndroidPackage(repoDir: string): string | undefined {
  const appJsonRaw = readTextSafe(path.join(repoDir, 'app.json'))
  if (!appJsonRaw) return undefined
  const parsed = parseJsoncSafe<{
    expo?: { android?: { package?: unknown } }
    android?: { package?: unknown }
  }>(appJsonRaw)
  const candidate =
    typeof parsed?.expo?.android?.package === 'string'
      ? parsed.expo.android.package
      : typeof parsed?.android?.package === 'string'
        ? parsed.android.package
        : ''
  return candidate.trim() || undefined
}

function detectFromFlutter(repoDir: string): RepoRuntimeDetectionResult | null {
  const pubspecPath = path.join(repoDir, 'pubspec.yaml')
  const pubspec = readTextSafe(pubspecPath)
  if (!pubspec) return null
  if (!/sdk\s*:\s*["']?flutter["']?/i.test(pubspec)) return null

  const appId = readAndroidApplicationId([
    path.join(repoDir, 'android', 'app', 'build.gradle.kts'),
    path.join(repoDir, 'android', 'app', 'build.gradle'),
  ])
  const hasIntegrationTest = fs.existsSync(path.join(repoDir, 'integration_test'))
  const hasTestDir = fs.existsSync(path.join(repoDir, 'test'))
  const detected = normalizeRepoRuntime({
    role: 'mobile',
    stack: 'flutter',
    packageManager: 'flutter',
    hasUnitTests: hasTestDir ? true : undefined,
    buildCmd: 'flutter analyze',
    testCmd: 'flutter test',
    startCmd: 'flutter run',
    readyTimeoutSec: 90,
    mobile: {
      platform: 'android',
      appId,
      uiTestTool: hasIntegrationTest ? 'integration_test' : 'maestro',
    },
  })
  return {
    exists: true,
    detected: detected ?? null,
    source: 'pubspec.yaml',
    message: `Đã nhận diện dự án Flutter (mobile${appId ? ` · ${appId}` : ''}) từ pubspec.yaml. Vui lòng kiểm tra AVD Name và lệnh start.`,
  }
}

function readProxyTargetHint(repoDir: string, proxyConfigRelPath?: string): string | undefined {
  if (!proxyConfigRelPath) return undefined
  const resolved = path.resolve(repoDir, proxyConfigRelPath)
  const rootPrefix = repoDir.endsWith(path.sep) ? repoDir : `${repoDir}${path.sep}`
  if (!resolved.toLowerCase().startsWith(rootPrefix.toLowerCase())) return undefined
  const raw = readTextSafe(resolved)
  if (!raw) return undefined
  const parsed = parseJsoncSafe<Record<string, unknown> | Array<Record<string, unknown>>>(raw)
  if (!parsed) return undefined
  const targets = new Set<string>()
  const inspectEntry = (entry: unknown) => {
    if (!entry || typeof entry !== 'object') return
    const target = (entry as { target?: unknown }).target
    if (typeof target === 'string' && /^https?:\/\//i.test(target.trim())) {
      targets.add(target.trim())
    }
  }
  if (Array.isArray(parsed)) {
    for (const item of parsed) inspectEntry(item)
  } else {
    for (const val of Object.values(parsed)) inspectEntry(val)
  }
  const list = [...targets].slice(0, 3)
  return list.length > 0 ? `Proxy (${proxyConfigRelPath}): ${list.join(', ')}` : `Có proxy config: ${proxyConfigRelPath}`
}

function pickAngularConfig(repoDir: string): { port: number; ssl: boolean; proxyConfigPath?: string } {
  let port = 4200
  let ssl = false
  let proxyConfigPath: string | undefined

  const angularRaw = readTextSafe(path.join(repoDir, 'angular.json'))
  if (angularRaw) {
    const parsed = parseJsoncSafe<{
      defaultProject?: string
      projects?: Record<
        string,
        {
          projectType?: string
          architect?: {
            serve?: {
              options?: { port?: unknown; ssl?: unknown; proxyConfig?: unknown }
              configurations?: Record<string, { port?: unknown; ssl?: unknown; proxyConfig?: unknown }>
            }
          }
          targets?: {
            serve?: {
              options?: { port?: unknown; ssl?: unknown; proxyConfig?: unknown }
              configurations?: Record<string, { port?: unknown; ssl?: unknown; proxyConfig?: unknown }>
            }
          }
        }
      >
    }>(angularRaw)
    const projects = parsed?.projects && typeof parsed.projects === 'object' ? parsed.projects : {}
    const projectKeys = Object.keys(projects)
    const preferredKey =
      (parsed?.defaultProject && projects[parsed.defaultProject] ? parsed.defaultProject : undefined) ??
      projectKeys.find((k) => projects[k]?.projectType === 'application') ??
      projectKeys[0]
    const serve = preferredKey ? (projects[preferredKey]?.architect?.serve ?? projects[preferredKey]?.targets?.serve) : undefined
    const opts = serve?.options
    const devOpts = serve?.configurations?.development ?? serve?.configurations?.local
    const rawPort = devOpts?.port ?? opts?.port
    if (typeof rawPort === 'number' && Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535) {
      port = rawPort
    }
    if (typeof devOpts?.ssl === 'boolean') ssl = devOpts.ssl
    else if (typeof opts?.ssl === 'boolean') ssl = opts.ssl
    const rawProxy = typeof devOpts?.proxyConfig === 'string' ? devOpts.proxyConfig : opts?.proxyConfig
    if (typeof rawProxy === 'string' && rawProxy.trim()) {
      proxyConfigPath = rawProxy.trim().replace(/\\/g, '/')
    }
  }

  if (!proxyConfigPath) {
    for (const candidate of ['proxy.conf.json', 'proxy.conf.js', 'src/proxy.conf.json']) {
      if (fs.existsSync(path.join(repoDir, candidate))) {
        proxyConfigPath = candidate
        break
      }
    }
  }
  return { port, ssl, proxyConfigPath }
}

function readViteConfigInfo(repoDir: string): { port: number; hasProxy: boolean; proxyConfigPath?: string } {
  const candidates = ['vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vite.config.mjs']
  for (const name of candidates) {
    const content = readTextSafe(path.join(repoDir, name))
    if (!content) continue
    const portMatch = /\bport\s*:\s*(\d{2,5})\b/.exec(content)
    const portNum = portMatch ? Number(portMatch[1]) : 5173
    const validPort = Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535 ? portNum : 5173
    const hasProxy = /\bproxy\s*:\s*\{/.test(content)
    return { port: validPort, hasProxy, proxyConfigPath: hasProxy ? name : undefined }
  }
  return { port: 5173, hasProxy: false }
}

/** Chỉ đọc duy nhất giá trị số `PORT=` từ `.env` / `.env.development` — tuyệt đối không đọc biến bí mật khác. */
function readCraPortOnly(repoDir: string): number {
  for (const filename of ['.env.development', '.env']) {
    const content = readTextSafe(path.join(repoDir, filename))
    if (!content) continue
    const match = /^[ \t]*PORT[ \t]*=[ \t]*['"]?(\d{2,5})['"]?[ \t]*$/m.exec(content)
    if (!match?.[1]) continue
    const parsed = Number(match[1])
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) return parsed
  }
  return 3000
}

function detectFromPackageJson(repoDir: string): RepoRuntimeDetectionResult | null {
  const pkgPath = path.join(repoDir, 'package.json')
  const hasAngularJson = fs.existsSync(path.join(repoDir, 'angular.json'))
  if (!fs.existsSync(pkgPath) && !hasAngularJson) return null

  try {
    const raw = fs.existsSync(pkgPath) ? fs.readFileSync(pkgPath, 'utf8').replace(/^\uFEFF/, '') : '{}'
    const parsed = JSON.parse(raw) as {
      scripts?: Record<string, unknown>
      dependencies?: Record<string, unknown>
      devDependencies?: Record<string, unknown>
      workspaces?: unknown
    }
    const scripts = parsed.scripts && typeof parsed.scripts === 'object' ? parsed.scripts : {}
    const deps = parsed.dependencies && typeof parsed.dependencies === 'object' ? parsed.dependencies : {}
    const devDeps = parsed.devDependencies && typeof parsed.devDependencies === 'object' ? parsed.devDependencies : {}
    const pm = detectPackageManager(repoDir)
    const depNames = new Set([...Object.keys(deps), ...Object.keys(devDeps)])
    const testScript = typeof scripts.test === 'string' ? scripts.test.trim() : ''
    const hasRealTestScript = Boolean(testScript && !isPlaceholderTestScript(testScript))

    // 1. Expo / React Native (Mobile)
    const isExpo = depNames.has('expo')
    const isReactNative = depNames.has('react-native')
    if (isExpo || isReactNative) {
      const appId =
        readExpoAndroidPackage(repoDir) ??
        readAndroidApplicationId([
          path.join(repoDir, 'android', 'app', 'build.gradle.kts'),
          path.join(repoDir, 'android', 'app', 'build.gradle'),
        ])
      const buildCmd =
        typeof scripts.build === 'string' && scripts.build.trim() ? pmRun(pm, 'build') : 'npx tsc --noEmit'
      const testCmd = hasRealTestScript ? pmRun(pm, 'test') : 'npx jest --watchAll=false'
      const stack = isExpo ? 'expo' : 'react-native'
      const startCmd = isExpo ? 'npx expo run:android' : 'npx react-native run-android'
      const detected = normalizeRepoRuntime({
        role: 'mobile',
        stack,
        packageManager: pm,
        hasUnitTests: hasRealTestScript || depNames.has('jest') || undefined,
        buildCmd,
        testCmd,
        startCmd,
        readyTimeoutSec: 90,
        mobile: {
          platform: 'android',
          appId,
          uiTestTool: 'maestro',
        },
      })
      return {
        exists: true,
        detected: detected ?? null,
        source: 'package.json',
        message: `Đã nhận diện dự án ${isExpo ? 'Expo' : 'React Native'} (mobile${appId ? ` · ${appId}` : ''}) từ package.json. Vui lòng kiểm tra AVD Name và lệnh start.`,
      }
    }

    // 2. Angular
    if (hasAngularJson || depNames.has('@angular/core')) {
      const ngCfg = pickAngularConfig(repoDir)
      const usesJest = depNames.has('jest') || /\bjest\b/i.test(testScript)
      const usesVitest = depNames.has('vitest') || /\bvitest\b/i.test(testScript)
      const hasKarma =
        depNames.has('karma') ||
        fs.existsSync(path.join(repoDir, 'karma.conf.js')) ||
        fs.existsSync(path.join(repoDir, 'karma.conf.cjs')) ||
        /\bng\s+test\b/i.test(testScript)
      const testCmd = usesJest
        ? 'npx jest --ci'
        : usesVitest
          ? 'npx vitest run'
          : 'npx ng test --watch=false --browsers=ChromeHeadless'
      const buildCmd = typeof scripts.build === 'string' && scripts.build.trim() ? pmRun(pm, 'build') : 'npx ng build'
      const proxyHint = readProxyTargetHint(repoDir, ngCfg.proxyConfigPath)
      const detected = normalizeRepoRuntime({
        role: 'frontend',
        stack: 'angular',
        packageManager: pm,
        proxyConfigPath: ngCfg.proxyConfigPath,
        hasUnitTests: usesJest || usesVitest || hasKarma || hasRealTestScript,
        buildCmd,
        testCmd,
        startCmd: `npx ng serve --port ${ngCfg.port} --open=false`,
        healthUrl: `${ngCfg.ssl ? 'https' : 'http'}://localhost:${ngCfg.port}`,
        readyTimeoutSec: 60,
        notes: proxyHint,
      })
      const src = hasAngularJson ? 'angular.json' : 'package.json'
      return {
        exists: true,
        detected: detected ?? null,
        source: src,
        message: `Đã nhận diện dự án Angular (${pm} · port ${ngCfg.port}${ngCfg.proxyConfigPath ? ` · ${ngCfg.proxyConfigPath}` : ''}) từ ${src}. Test đã ép non-watch.`,
      }
    }

    // 3. Next.js
    if (depNames.has('next')) {
      const role = classifyNodeRole(deps, devDeps) === 'fullstack' ? 'fullstack' : 'frontend'
      const usesVitest = depNames.has('vitest') || /\bvitest\b/i.test(testScript)
      const usesJest = depNames.has('jest') || /\bjest\b/i.test(testScript)
      const testCmd = usesVitest
        ? 'npx vitest run'
        : usesJest
          ? 'npx jest --watchAll=false'
          : hasRealTestScript
            ? pmRun(pm, 'test')
            : undefined
      const detected = normalizeRepoRuntime({
        role,
        stack: 'nextjs',
        packageManager: pm,
        hasUnitTests: Boolean(testCmd),
        buildCmd: typeof scripts.build === 'string' && scripts.build.trim() ? pmRun(pm, 'build') : 'npx next build',
        testCmd,
        startCmd: typeof scripts.dev === 'string' && scripts.dev.trim() ? pmRun(pm, 'dev') : 'npx next dev',
        healthUrl: 'http://localhost:3000',
        readyTimeoutSec: 45,
      })
      return {
        exists: true,
        detected: detected ?? null,
        source: 'package.json',
        message: `Đã nhận diện dự án Next.js (${pm} · ${role}) từ package.json.`,
      }
    }

    // 4. React CRA (react-scripts)
    if (depNames.has('react-scripts')) {
      const port = readCraPortOnly(repoDir)
      const detected = normalizeRepoRuntime({
        role: 'frontend',
        stack: 'react-cra',
        packageManager: pm,
        hasUnitTests: true,
        buildCmd: typeof scripts.build === 'string' && scripts.build.trim() ? pmRun(pm, 'build') : `${pm} run build`,
        testCmd: `${pm} test -- --watchAll=false`,
        startCmd: pmRun(pm, 'start'),
        healthUrl: `http://localhost:${port}`,
        readyTimeoutSec: 45,
        notes: 'Trên PowerShell đặt $env:BROWSER="none" trước khi start để tránh tự mở tab trình duyệt.',
      })
      return {
        exists: true,
        detected: detected ?? null,
        source: 'package.json',
        message: `Đã nhận diện dự án React CRA (${pm} · port ${port}) từ package.json. Chỉ đọc biến PORT= từ .env.`,
      }
    }

    // 5. Vite (React/Vue/etc.)
    const hasViteConfig =
      depNames.has('vite') ||
      ['vite.config.ts', 'vite.config.mts', 'vite.config.js', 'vite.config.mjs'].some((f) =>
        fs.existsSync(path.join(repoDir, f)),
      )
    if (hasViteConfig) {
      const viteInfo = readViteConfigInfo(repoDir)
      const role = classifyNodeRole(deps, devDeps)
      const usesVitest = depNames.has('vitest') || /\bvitest\b/i.test(testScript)
      const usesJest = depNames.has('jest') || /\bjest\b/i.test(testScript)
      const testCmd = usesVitest
        ? 'npx vitest run'
        : usesJest
          ? 'npx jest --watchAll=false'
          : hasRealTestScript
            ? pmRun(pm, 'test')
            : undefined
      const detected = normalizeRepoRuntime({
        role: role === 'other' ? 'frontend' : role,
        stack: 'react-vite',
        packageManager: pm,
        proxyConfigPath: viteInfo.proxyConfigPath,
        hasUnitTests: Boolean(testCmd),
        buildCmd: typeof scripts.build === 'string' && scripts.build.trim() ? pmRun(pm, 'build') : `${pm} run build`,
        testCmd,
        startCmd: typeof scripts.dev === 'string' && scripts.dev.trim() ? pmRun(pm, 'dev') : `${pm} run dev`,
        healthUrl: `http://localhost:${viteInfo.port}`,
        readyTimeoutSec: 30,
        notes: viteInfo.hasProxy ? `Có cấu hình proxy trong ${viteInfo.proxyConfigPath} — kiểm tra khớp cổng Backend.` : undefined,
      })
      return {
        exists: true,
        detected: detected ?? null,
        source: viteInfo.proxyConfigPath ?? 'package.json',
        message: `Đã nhận diện dự án React Vite (${pm} · port ${viteInfo.port}) từ package.json.`,
      }
    }

    // 6. Generic Node / Express / NestJS / Fullstack
    const buildCmd = typeof scripts.build === 'string' && scripts.build.trim() ? pmRun(pm, 'build') : undefined
    const testCmd = hasRealTestScript ? pmRun(pm, 'test') : undefined
    const startCmd =
      typeof scripts.dev === 'string' && scripts.dev.trim()
        ? pmRun(pm, 'dev')
        : typeof scripts.start === 'string' && scripts.start.trim()
          ? pmRun(pm, 'start')
          : typeof scripts.serve === 'string' && scripts.serve.trim()
            ? pmRun(pm, 'serve')
            : undefined

    let role = classifyNodeRole(deps, devDeps)
    if (role === 'other' && Array.isArray(parsed.workspaces)) {
      const lower = parsed.workspaces.map((item) => String(item).toLowerCase())
      if (lower.some((w) => w.includes('server') || w.includes('api')) && lower.some((w) => w.includes('client') || w.includes('web'))) {
        role = 'fullstack'
      }
    }

    const detected = normalizeRepoRuntime({
      role,
      stack: 'node',
      packageManager: pm,
      hasUnitTests: Boolean(testCmd),
      buildCmd,
      testCmd,
      startCmd,
      readyTimeoutSec: 30,
    })
    return {
      exists: true,
      detected: detected ?? null,
      source: 'package.json',
      message: detected
        ? `Đã nhận diện từ package.json (${pm}${role !== 'other' ? ` · ${role}` : ''}). Vui lòng kiểm tra lại cổng healthUrl trước khi lưu.`
        : 'Đọc được package.json nhưng chưa có script build/test/dev.',
    }
  } catch (error) {
    return {
      exists: true,
      detected: null,
      source: 'package.json',
      message: error instanceof Error ? `Không parse được package.json: ${error.message}` : 'Không parse được package.json',
    }
  }
}

function findDotnetFiles(repoDir: string): { slnFiles: string[]; csprojFiles: string[] } {
  const slnFiles: string[] = []
  const csprojFiles: string[] = []

  const scanDir = (dir: string, relPrefix: string, depth: number) => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name
      if (entry.isFile()) {
        if (/\.sln$/i.test(entry.name)) slnFiles.push(rel)
        else if (/\.csproj$/i.test(entry.name)) csprojFiles.push(rel)
      } else if (entry.isDirectory() && depth < MAX_SCAN_DEPTH && !SKIP_DIRS.has(entry.name)) {
        scanDir(path.join(dir, entry.name), rel, depth + 1)
      }
    }
  }

  scanDir(repoDir, '', 0)
  slnFiles.sort((a, b) => a.localeCompare(b))
  csprojFiles.sort((a, b) => a.localeCompare(b))
  return { slnFiles, csprojFiles }
}

function readLaunchSettingsForProject(
  repoDir: string,
  relCsproj: string,
  csprojContent: string,
): { launchProfile?: string; healthUrl?: string; hasLaunchSettings: boolean } {
  const projectDir = path.dirname(path.join(repoDir, relCsproj))
  const launchPath = path.join(projectDir, 'Properties', 'launchSettings.json')
  const raw = readTextSafe(launchPath)
  const hasSwaggerPkg = /Swashbuckle|NSwag/i.test(csprojContent)
  if (!raw) {
    return { hasLaunchSettings: false }
  }
  const parsed = parseJsoncSafe<{
    profiles?: Record<string, { commandName?: unknown; applicationUrl?: unknown; launchUrl?: unknown }>
  }>(raw)
  const profiles = parsed?.profiles && typeof parsed.profiles === 'object' ? parsed.profiles : {}
  for (const [profileName, cfg] of Object.entries(profiles)) {
    if (!cfg || typeof cfg !== 'object') continue
    if (cfg.commandName !== 'Project') continue
    const appUrls = typeof cfg.applicationUrl === 'string'
      ? cfg.applicationUrl
          .split(';')
          .map((u) => u.trim())
          .filter((u) => /^https?:\/\//i.test(u))
      : []
    const chosenUrl = appUrls.find((u) => /^http:\/\//i.test(u)) ?? appUrls[0]
    let healthUrl: string | undefined
    if (chosenUrl) {
      try {
        const origin = new URL(chosenUrl).origin
        const launchUrl = typeof cfg.launchUrl === 'string' ? cfg.launchUrl.trim() : ''
        const hasSwagger = hasSwaggerPkg || /swagger/i.test(launchUrl)
        healthUrl = hasSwagger ? `${origin}/swagger/index.html` : origin
      } catch {
        healthUrl = undefined
      }
    }
    return { launchProfile: profileName, healthUrl, hasLaunchSettings: true }
  }
  return { hasLaunchSettings: true }
}

function isDotnetTestProject(content: string): boolean {
  return /Microsoft\.NET\.Test\.Sdk|xunit|NUnit|MSTest\.TestFramework|MSTest\.TestAdapter/i.test(content)
}

function isDotnetWebProject(content: string, hasLaunchSettings: boolean): boolean {
  return /Microsoft\.NET\.Sdk\.Web/i.test(content) || (hasLaunchSettings && /<OutputType>\s*Exe\s*<\/OutputType>/i.test(content))
}

function dotnetCandidateScore(relPath: string, isWeb: boolean): number {
  let score = isWeb ? 100 : 0
  const name = path.basename(relPath, '.csproj')
  if (/(?:^|[._-])(webapi|api)(?:$|[._-])/i.test(name)) score += 40
  else if (/(?:^|[._-])(host|web|server)(?:$|[._-])/i.test(name)) score += 25
  else if (/api|webapi|host|web/i.test(name)) score += 15
  return score
}

function detectFromDotnet(repoDir: string): RepoRuntimeDetectionResult | null {
  const { slnFiles, csprojFiles } = findDotnetFiles(repoDir)
  if (slnFiles.length === 0 && csprojFiles.length === 0) return null

  const csprojInfos = csprojFiles.map((rel) => ({
    rel,
    content: readTextSafe(path.join(repoDir, rel)) ?? '',
  }))

  const testProjects = csprojInfos.filter((item) => isDotnetTestProject(item.content))
  const hasUnitTests = testProjects.length > 0

  // .NET MAUI check first
  for (const item of csprojInfos) {
    if (/<UseMaui>\s*true\s*<\/UseMaui>/i.test(item.content)) {
      const tfmMatch = /\b(net\d+(?:\.\d+)?-android)\b/i.exec(item.content)
      const androidTfm = tfmMatch?.[1] ?? 'net8.0-android'
      const appIdMatch = /<ApplicationId>\s*([^<]+?)\s*<\/ApplicationId>/i.exec(item.content)
      const appId = appIdMatch?.[1]?.trim() || undefined
      const detected = normalizeRepoRuntime({
        role: 'mobile',
        stack: 'dotnet-maui',
        packageManager: 'dotnet',
        startupProjectPath: item.rel,
        hasUnitTests,
        buildCmd: `dotnet build -f ${androidTfm}`,
        testCmd: hasUnitTests ? 'dotnet test --verbosity minimal' : undefined,
        startCmd: `dotnet build -t:Run -f ${androidTfm}`,
        readyTimeoutSec: 120,
        mobile: {
          platform: 'android',
          appId,
          uiTestTool: 'maestro',
        },
      })
      return {
        exists: true,
        detected: detected ?? null,
        source: item.rel,
        message: `Đã nhận diện dự án .NET MAUI (${androidTfm}${appId ? ` · ${appId}` : ''}) từ ${item.rel}.`,
      }
    }
  }

  const candidateRows: Array<{ score: number; candidate: DotnetStartupCandidate }> = []
  for (const item of csprojInfos) {
    if (isDotnetTestProject(item.content)) continue
    const launch = readLaunchSettingsForProject(repoDir, item.rel, item.content)
    const isWeb = isDotnetWebProject(item.content, launch.hasLaunchSettings)
    const startParts = [`dotnet run --project "${item.rel}"`]
    if (launch.launchProfile) startParts.push(`--launch-profile "${launch.launchProfile}"`)
    startParts.push('--no-launch-browser')
    candidateRows.push({
      score: dotnetCandidateScore(item.rel, isWeb),
      candidate: {
        projectPath: item.rel,
        name: path.basename(item.rel, '.csproj'),
        launchProfile: launch.launchProfile,
        startCmd: startParts.join(' '),
        healthUrl: launch.healthUrl,
        isWeb,
      },
    })
  }

  candidateRows.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    if (a.candidate.projectPath.length !== b.candidate.projectPath.length) {
      return a.candidate.projectPath.length - b.candidate.projectPath.length
    }
    return a.candidate.projectPath.localeCompare(b.candidate.projectPath)
  })

  const webCandidates = candidateRows.filter((row) => row.candidate.isWeb).map((row) => row.candidate)
  const candidates = webCandidates.length > 0 ? webCandidates : candidateRows.map((row) => row.candidate)
  const primary = candidates[0]
  const buildTarget = slnFiles[0] ?? primary?.projectPath ?? csprojFiles[0]
  const buildCmd = buildTarget ? `dotnet build "${buildTarget}"` : 'dotnet build'
  const testTarget = slnFiles[0] ?? testProjects[0]?.rel
  const testCmd = hasUnitTests && testTarget ? `dotnet test "${testTarget}" --verbosity minimal` : undefined
  const startCmd = primary ? primary.startCmd : 'dotnet run --no-launch-browser'
  const source = slnFiles[0] ?? primary?.projectPath ?? csprojFiles[0] ?? '*.csproj'

  const noteParts: string[] = []
  if (!hasUnitTests) noteParts.push('Không phát hiện unit test project (.csproj) — để trống testCmd.')
  if (primary?.healthUrl?.startsWith('https://')) {
    noteParts.push('URL HTTPS localhost: bỏ qua lỗi tự ký SSL khi healthcheck.')
  }

  const detected = normalizeRepoRuntime({
    role: 'backend',
    stack: 'dotnet',
    packageManager: 'dotnet',
    startupProjectPath: primary?.projectPath,
    launchProfile: primary?.launchProfile,
    hasUnitTests,
    buildCmd,
    testCmd,
    startCmd,
    healthUrl: primary?.healthUrl,
    readyTimeoutSec: 45,
    notes: noteParts.length > 0 ? noteParts.join(' ') : undefined,
  })

  return {
    exists: true,
    detected: detected ?? null,
    source,
    candidates: candidates.length > 1 ? candidates : candidates.length === 1 ? candidates : undefined,
    message:
      candidates.length > 1
        ? `Đã nhận diện .NET (${candidates.length} startup project) từ ${source}. Chọn đúng startup .csproj ở dropdown bên dưới.`
        : `Đã nhận diện dự án .NET từ ${source}${primary?.launchProfile ? ` · profile "${primary.launchProfile}"` : ''}${hasUnitTests ? '' : ' · chưa có unit test project'}.`,
  }
}

function detectFromAndroidNative(repoDir: string): RepoRuntimeDetectionResult | null {
  const hasGradlewBat = fs.existsSync(path.join(repoDir, 'gradlew.bat'))
  const hasGradlew = fs.existsSync(path.join(repoDir, 'gradlew'))
  const appGradleKts = path.join(repoDir, 'app', 'build.gradle.kts')
  const appGradle = path.join(repoDir, 'app', 'build.gradle')
  const hasAppGradle = fs.existsSync(appGradleKts) || fs.existsSync(appGradle)
  if (!(hasGradlewBat || hasGradlew) || !hasAppGradle) return null

  const appId = readAndroidApplicationId([appGradleKts, appGradle])
  const gw = hasGradlewBat ? '.\\gradlew.bat' : './gradlew'
  const detected = normalizeRepoRuntime({
    role: 'mobile',
    stack: 'android-native',
    packageManager: 'gradle',
    hasUnitTests: true,
    buildCmd: `${gw} assembleDebug`,
    testCmd: `${gw} testDebugUnitTest`,
    startCmd: appId ? `${gw} installDebug && adb shell monkey -p ${appId} 1` : `${gw} installDebug`,
    readyTimeoutSec: 90,
    mobile: {
      platform: 'android',
      appId,
      uiTestTool: 'maestro',
    },
  })
  const source = fs.existsSync(appGradleKts) ? 'app/build.gradle.kts' : 'app/build.gradle'
  return {
    exists: true,
    detected: detected ?? null,
    source,
    message: `Đã nhận diện dự án Android Native (${appId ?? 'chưa rõ applicationId'}) từ ${source}.`,
  }
}

function detectFromMaven(repoDir: string): RepoRuntimeDetectionResult | null {
  const pomPath = path.join(repoDir, 'pom.xml')
  if (!fs.existsSync(pomPath)) return null
  const content = readTextSafe(pomPath) ?? ''
  const isSpringBoot = /spring-boot/i.test(content)
  const hasWrapper = fs.existsSync(path.join(repoDir, 'mvnw.cmd')) || fs.existsSync(path.join(repoDir, 'mvnw'))
  const mvn = fs.existsSync(path.join(repoDir, 'mvnw.cmd')) ? '.\\mvnw.cmd' : hasWrapper ? './mvnw' : 'mvn'
  const detected = normalizeRepoRuntime({
    role: 'backend',
    stack: 'maven',
    packageManager: 'maven',
    hasUnitTests: fs.existsSync(path.join(repoDir, 'src', 'test')),
    buildCmd: `${mvn} -q test-compile`,
    testCmd: `${mvn} test`,
    startCmd: isSpringBoot ? `${mvn} spring-boot:run` : undefined,
    readyTimeoutSec: 60,
  })
  return {
    exists: true,
    detected: detected ?? null,
    source: 'pom.xml',
    message: `Đã nhận diện dự án Maven${isSpringBoot ? ' (Spring Boot)' : ''} từ pom.xml.`,
  }
}

function detectFromGradle(repoDir: string): RepoRuntimeDetectionResult | null {
  const gradleFile = fs.existsSync(path.join(repoDir, 'build.gradle.kts'))
    ? 'build.gradle.kts'
    : fs.existsSync(path.join(repoDir, 'build.gradle'))
      ? 'build.gradle'
      : null
  if (!gradleFile) return null
  const content = readTextSafe(path.join(repoDir, gradleFile)) ?? ''
  const isSpringBoot = /org\.springframework\.boot|spring-boot/i.test(content)
  const gradle = fs.existsSync(path.join(repoDir, 'gradlew.bat'))
    ? '.\\gradlew.bat'
    : fs.existsSync(path.join(repoDir, 'gradlew'))
      ? './gradlew'
      : 'gradle'
  const detected = normalizeRepoRuntime({
    role: 'backend',
    stack: 'gradle',
    packageManager: 'gradle',
    hasUnitTests: fs.existsSync(path.join(repoDir, 'src', 'test')),
    buildCmd: `${gradle} build -x test`,
    testCmd: `${gradle} test`,
    startCmd: isSpringBoot ? `${gradle} bootRun` : undefined,
    readyTimeoutSec: 60,
  })
  return {
    exists: true,
    detected: detected ?? null,
    source: gradleFile,
    message: `Đã nhận diện dự án Gradle${isSpringBoot ? ' (Spring Boot)' : ''} từ ${gradleFile}.`,
  }
}

/**
 * Tự nhận diện lệnh build/test/start và vai trò BE/FE/Mobile chỉ bằng thao tác đọc manifest (không chạy shell).
 */
export function detectRepoRuntime(repoPath: string): RepoRuntimeDetectionResult {
  const trimmed = repoPath.trim()
  if (!trimmed) {
    return { exists: false, detected: null, source: null, message: 'Vui lòng nhập đường dẫn repo trước khi tự nhận diện.' }
  }
  const resolved = path.resolve(trimmed)
  let stat: fs.Stats
  try {
    stat = fs.statSync(resolved)
  } catch {
    return { exists: false, detected: null, source: null, message: 'Đường dẫn repo không tồn tại trên máy.' }
  }
  if (!stat.isDirectory()) {
    return { exists: false, detected: null, source: null, message: 'Đường dẫn đã nhập không phải thư mục.' }
  }

  return (
    detectFromFlutter(resolved) ??
    detectFromPackageJson(resolved) ??
    detectFromDotnet(resolved) ??
    detectFromAndroidNative(resolved) ??
    detectFromMaven(resolved) ??
    detectFromGradle(resolved) ?? {
      exists: true,
      detected: null,
      source: null,
      message: 'Không tìm thấy pubspec.yaml, angular.json, package.json, *.csproj, *.sln, pom.xml hoặc build.gradle — hãy nhập tay.',
    }
  )
}
