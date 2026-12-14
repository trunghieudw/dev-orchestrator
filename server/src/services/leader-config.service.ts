import fs from 'node:fs/promises'
import path from 'node:path'
import {
  WORKSPACE_SCHEMA_VERSION,
  getConfig,
  leaderModeConfigSchema,
  migrateWorkspaceConfig,
  reloadConfig,
  workspaceSchema,
  type LeaderModeConfig,
} from '../config'
import { withFileLock, writeJsonAtomic } from '../utils/json-file'
import { extractProjectKeyFromIssueKey, normalizeProjectKey } from '../utils/leader-permissions'
import { readDailyConfig } from './daily-config.service'

export async function readLeaderConfig(): Promise<LeaderModeConfig> {
  return getConfig().leaderMode
}

/**
 * Resolves the active Jira Project Key for Leader Mode:
 * 1) Explicit override (query param / configured `leaderMode.projectKey`)
 * 2) Inferred from `daily-logwork.config.json` (`fallbackTaskKey` or first `fixedTasks`)
 */
export async function resolveEffectiveProjectKey(explicit?: string | null): Promise<string> {
  const cleanExplicit = normalizeProjectKey(explicit)
  if (cleanExplicit) return cleanExplicit

  const configured = normalizeProjectKey(getConfig().leaderMode.projectKey)
  if (configured) return configured

  try {
    const daily = await readDailyConfig()
    const fromFallback = extractProjectKeyFromIssueKey(daily.fallbackTaskKey)
    if (fromFallback) return fromFallback
    for (const task of daily.fixedTasks) {
      const fromFixed = extractProjectKeyFromIssueKey(task.issueKey)
      if (fromFixed) return fromFixed
    }
  } catch {
    // Ignore daily config read error when inferring projectKey fallback.
  }
  return ''
}

export async function updateLeaderConfig(patch: unknown): Promise<LeaderModeConfig> {
  return withFileLock('workspace-config', async () => {
    const currentConfig = getConfig()
    const workspacePath = path.join(currentConfig.homeDir, 'workspace.config.json')
    const rawText = (await fs.readFile(workspacePath, 'utf8')).replace(/^\uFEFF/, '')
    const parsedRaw = JSON.parse(rawText) as unknown
    const { config: currentWorkspace } = migrateWorkspaceConfig(parsedRaw)

    const patchObj = patch && typeof patch === 'object' && !Array.isArray(patch) ? (patch as Record<string, unknown>) : {}
    const mergedLeader = {
      ...currentWorkspace.leaderMode,
      ...patchObj,
      thresholds: {
        ...currentWorkspace.leaderMode.thresholds,
        ...(patchObj.thresholds && typeof patchObj.thresholds === 'object' && !Array.isArray(patchObj.thresholds)
          ? (patchObj.thresholds as Record<string, unknown>)
          : {}),
      },
    }

    const validatedLeader = leaderModeConfigSchema.parse(mergedLeader)
    const nextWorkspace = workspaceSchema.parse({
      ...currentWorkspace,
      schemaVersion: WORKSPACE_SCHEMA_VERSION,
      leaderMode: validatedLeader,
    })

    await writeJsonAtomic(workspacePath, nextWorkspace)
    const reloaded = reloadConfig({ homeDir: currentConfig.homeDir, migrateLegacy: false })
    return reloaded.leaderMode
  })
}
