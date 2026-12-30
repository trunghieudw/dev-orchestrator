import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { getConfig, reloadConfig } from '../config'
import type { WorkspaceProviderBinding, WorkspaceProviderKind } from '../providers/workspace-provider'
import {
  createDefaultGoogleBridgeConfig,
  createDefaultWorkspaceProviderBinding,
  googleBridgeConfigSchema,
  mergeGoogleBridgeConfig,
  workspaceProvidersFileSchema,
  type GoogleBridgeConfig,
  type GoogleBridgeConfigPatch,
  type WorkspaceProvidersFile,
} from '../utils/google-bridge-config'
import { withFileLock, writeJsonAtomic, writeTextAtomic } from '../utils/json-file'
import { assertSchemaNotNewer } from '../utils/storage-guard'
import { computeWorkspaceRootHash } from '../utils/task-graph'
import { maskSecret } from './setup.service'

export type PublicGoogleBridgeConfigView = Omit<GoogleBridgeConfig, 'oauthClientId'> & {
  oauthClientId: string
  effectiveClientIdConfigured: boolean
  maskedClientId: string | null
  hasClientSecret: boolean
  maskedClientSecret: string | null
}

function googleBridgeFilePath(homeDirOverride?: string): string {
  const homeDir = homeDirOverride ?? getConfig().homeDir
  return path.join(homeDir, 'data', 'google-bridge.json')
}

function workspaceProvidersFilePath(homeDirOverride?: string): string {
  const homeDir = homeDirOverride ?? getConfig().homeDir
  return path.join(homeDir, 'data', 'workspace-providers.json')
}

export function currentWorkspaceRootHash(): string {
  const cfg = getConfig()
  const seed = cfg.aiTasksRoot || cfg.repos.map((r) => r.path).join('|') || cfg.homeDir
  return computeWorkspaceRootHash(seed)
}

export function readGoogleBridgeConfig(homeDirOverride?: string): GoogleBridgeConfig {
  const filePath = googleBridgeFilePath(homeDirOverride)
  if (!fs.existsSync(filePath)) {
    return createDefaultGoogleBridgeConfig()
  }
  const rawText = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '')
  const parsed = JSON.parse(rawText) as unknown
  assertSchemaNotNewer(parsed, 'google-bridge.json')
  return googleBridgeConfigSchema.parse(parsed)
}

export function resolveEffectiveGoogleOAuthCredentials(configOverride?: GoogleBridgeConfig): {
  clientId: string
  clientSecret: string
} {
  const bridge = configOverride ?? readGoogleBridgeConfig()
  const appCfg = getConfig()
  const clientId = (bridge.oauthClientId || appCfg.googleOauthClientId || '').trim()
  const clientSecret = (appCfg.googleOauthClientSecret || '').trim()
  return { clientId, clientSecret }
}

export function toPublicGoogleBridgeConfigView(configOverride?: GoogleBridgeConfig): PublicGoogleBridgeConfigView {
  const bridge = configOverride ?? readGoogleBridgeConfig()
  const creds = resolveEffectiveGoogleOAuthCredentials(bridge)
  return {
    ...bridge,
    oauthClientId: creds.clientId,
    effectiveClientIdConfigured: Boolean(creds.clientId),
    maskedClientId: maskSecret(creds.clientId),
    hasClientSecret: Boolean(creds.clientSecret),
    maskedClientSecret: maskSecret(creds.clientSecret),
  }
}

function formatEnvLineValue(raw: string): string {
  const clean = raw.replace(/[\r\n]/g, '').trim()
  if (/[\s#"']/.test(clean)) {
    return `"${clean.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
  }
  return clean
}

async function upsertGoogleEnvVars(
  homeDir: string,
  updates: { clientId?: string; clientSecret?: string | null },
): Promise<void> {
  const envPath = path.join(homeDir, '.env')
  let content = ''
  try {
    content = await fsp.readFile(envPath, 'utf8')
  } catch {
    content = ''
  }
  const lines = content ? content.replace(/\r\n/g, '\n').split('\n') : []
  const applyKey = (key: string, val: string | null | undefined) => {
    if (val === undefined) return
    const idx = lines.findIndex((line) => new RegExp(`^\\s*${key}\\s*=`).test(line))
    if (val === null || val.trim() === '') {
      if (idx >= 0) lines.splice(idx, 1)
      delete process.env[key]
      return
    }
    const formatted = `${key}=${formatEnvLineValue(val)}`
    if (idx >= 0) lines[idx] = formatted
    else lines.push(formatted)
    process.env[key] = val.trim()
  }

  applyKey('GOOGLE_OAUTH_CLIENT_ID', updates.clientId)
  applyKey('GOOGLE_OAUTH_CLIENT_SECRET', updates.clientSecret)

  const normalized = lines.join('\n').replace(/\n+$/, '') + '\n'
  await writeTextAtomic(envPath, normalized)
  reloadConfig({ homeDir, overrideEnv: true, migrateLegacy: false })
}

export async function saveGoogleBridgeConfig(
  patch: GoogleBridgeConfigPatch,
  homeDirOverride?: string,
): Promise<PublicGoogleBridgeConfigView> {
  const homeDir = homeDirOverride ?? getConfig().homeDir
  const filePath = googleBridgeFilePath(homeDir)

  const updated = await withFileLock('google-bridge', async () => {
    const current = readGoogleBridgeConfig(homeDir)
    const next = mergeGoogleBridgeConfig(current, patch)
    await writeJsonAtomic(filePath, next)
    return next
  })

  if (
    patch.oauthClientId !== undefined ||
    patch.oauthClientSecret !== undefined ||
    patch.clearOauthClientSecret
  ) {
    await withFileLock('env', async () => {
      await upsertGoogleEnvVars(homeDir, {
        clientId: patch.oauthClientId !== undefined ? patch.oauthClientId : undefined,
        clientSecret: patch.clearOauthClientSecret
          ? null
          : patch.oauthClientSecret !== undefined && patch.oauthClientSecret.trim()
            ? patch.oauthClientSecret.trim()
            : undefined,
      })
    })
  }

  return toPublicGoogleBridgeConfigView(updated)
}

export async function updateGoogleAuthMeta(
  patch: Partial<GoogleBridgeConfig['authMeta']>,
  homeDirOverride?: string,
): Promise<GoogleBridgeConfig> {
  const homeDir = homeDirOverride ?? getConfig().homeDir
  const filePath = googleBridgeFilePath(homeDir)
  return withFileLock('google-bridge', async () => {
    const current = readGoogleBridgeConfig(homeDir)
    const next: GoogleBridgeConfig = {
      ...current,
      authMeta: {
        ...current.authMeta,
        ...patch,
      },
      updatedAt: new Date().toISOString(),
    }
    await writeJsonAtomic(filePath, next)
    return next
  })
}

export function readWorkspaceProvidersFile(homeDirOverride?: string): WorkspaceProvidersFile {
  const filePath = workspaceProvidersFilePath(homeDirOverride)
  if (!fs.existsSync(filePath)) {
    return { schemaVersion: 1, bindings: {} }
  }
  const rawText = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '')
  const parsed = JSON.parse(rawText) as unknown
  assertSchemaNotNewer(parsed, 'workspace-providers.json')
  return workspaceProvidersFileSchema.parse(parsed)
}

export function getCurrentWorkspaceProviderBinding(
  opts?: { homeDirOverride?: string; workspaceRootHash?: string },
): WorkspaceProviderBinding {
  const hash = opts?.workspaceRootHash ?? currentWorkspaceRootHash()
  const file = readWorkspaceProvidersFile(opts?.homeDirOverride)
  return file.bindings[hash] ?? createDefaultWorkspaceProviderBinding(hash)
}

export async function setCurrentWorkspaceProviderBinding(
  provider: WorkspaceProviderKind,
  opts?: { homeDirOverride?: string; workspaceRootHash?: string },
): Promise<WorkspaceProviderBinding> {
  const homeDir = opts?.homeDirOverride ?? getConfig().homeDir
  const hash = opts?.workspaceRootHash ?? currentWorkspaceRootHash()
  const filePath = workspaceProvidersFilePath(homeDir)

  return withFileLock('workspace-providers', async () => {
    const current = readWorkspaceProvidersFile(homeDir)
    const binding: WorkspaceProviderBinding = {
      workspaceRootHash: hash,
      provider,
      updatedAt: new Date().toISOString(),
    }
    const nextFile: WorkspaceProvidersFile = {
      schemaVersion: 1,
      bindings: {
        ...current.bindings,
        [hash]: binding,
      },
    }
    await writeJsonAtomic(filePath, nextFile)
    return binding
  })
}
