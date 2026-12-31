import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const repoRoot = path.resolve(__dirname, '..')

const resourcesRoot = path.join(repoRoot, 'desktop', 'resources')
const serverOutDir = path.join(resourcesRoot, 'server')
const mcpOutDir = path.join(resourcesRoot, 'mcp')
const clientOutDir = path.join(resourcesRoot, 'client-dist')

const clientDistSrc = path.join(repoRoot, 'client', 'dist')
if (!fs.existsSync(path.join(clientDistSrc, 'index.html'))) {
  throw new Error('Missing client/dist/index.html. Run `npm run build` first.')
}

const buildInfoSrc = path.join(repoRoot, 'server', 'dist', 'build-info.json')
if (!fs.existsSync(buildInfoSrc)) {
  throw new Error('Missing server/dist/build-info.json. Run `npm run build` first.')
}

fs.rmSync(resourcesRoot, { recursive: true, force: true })
fs.mkdirSync(serverOutDir, { recursive: true })
fs.mkdirSync(mcpOutDir, { recursive: true })
fs.mkdirSync(clientOutDir, { recursive: true })

await esbuild.build({
  entryPoints: [path.join(repoRoot, 'server', 'src', 'index.ts')],
  outfile: path.join(serverOutDir, 'index.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  logLevel: 'info',
})

await esbuild.build({
  entryPoints: [path.join(repoRoot, 'server', 'src', 'mcp', 'stdio-server.ts')],
  outfile: path.join(mcpOutDir, 'mcp-server.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  logLevel: 'info',
})

fs.cpSync(clientDistSrc, clientOutDir, { recursive: true })
fs.copyFileSync(buildInfoSrc, path.join(serverOutDir, 'build-info.json'))

const versionFloorSrc = fs.existsSync(path.join(repoRoot, 'server', 'dist', 'desktop-version-floor.json'))
  ? path.join(repoRoot, 'server', 'dist', 'desktop-version-floor.json')
  : path.join(repoRoot, 'desktop-version-floor.json')
if (fs.existsSync(versionFloorSrc)) {
  fs.copyFileSync(versionFloorSrc, path.join(serverOutDir, 'desktop-version-floor.json'))
}

const workspaceExampleSrc = path.join(repoRoot, 'workspace.config.example.json')
if (fs.existsSync(workspaceExampleSrc)) {
  fs.copyFileSync(workspaceExampleSrc, path.join(serverOutDir, 'workspace.config.example.json'))
}

const envExampleSrc = path.join(repoRoot, '.env.example')
if (fs.existsSync(envExampleSrc)) {
  fs.copyFileSync(envExampleSrc, path.join(serverOutDir, '.env.example'))
}

console.log('[prepare-desktop-server] Bundled desktop/resources/server/index.cjs and copied client-dist cleanly.')
