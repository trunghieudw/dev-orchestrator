import fs from 'node:fs'
import path from 'node:path'
import { getConfig, normalizeRepoRuntime, repoRuntimeSchema, type RepoRuntimeConfig } from '../config'
import { withFileLock, writeJsonAtomic } from '../utils/json-file'
import { assertSchemaNotNewer, SUPPORTED_SCHEMA_VERSION } from '../utils/storage-guard'

export type RepoRuntimeStoreFile = {
  schemaVersion: 1
  updatedAt: string
  repos: Record<string, RepoRuntimeConfig>
}

let runtimeFileOverride: string | null = null

export function setRepoRuntimeFileForTests(filePath: string | null): void {
  runtimeFileOverride = filePath
}

export function resolveRepoRuntimePath(explicitFilePath?: string): string {
  if (explicitFilePath) return path.resolve(explicitFilePath)
  if (runtimeFileOverride) return path.resolve(runtimeFileOverride)
  return path.join(getConfig().dataDir, 'repo-runtime.json')
}

export function readRepoRuntimeMap(explicitFilePath?: string): Record<string, RepoRuntimeConfig> {
  const filePath = resolveRepoRuntimePath(explicitFilePath)
  if (!fs.existsSync(filePath)) return {}
  const rawText = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '')
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText) as unknown
  } catch {
    return {}
  }
  // Never swallow SchemaVersionTooNewError — propagate so Storage Guard blocks unsafe downgrades/writes.
  assertSchemaNotNewer(parsed, 'repo-runtime.json')
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const rawRepos = (parsed as { repos?: unknown }).repos
  if (!rawRepos || typeof rawRepos !== 'object' || Array.isArray(rawRepos)) return {}
  const out: Record<string, RepoRuntimeConfig> = {}
  for (const [repoId, entry] of Object.entries(rawRepos as Record<string, unknown>)) {
    const cleanId = repoId.trim()
    if (!cleanId) continue
    const validated = repoRuntimeSchema.safeParse(entry)
    if (!validated.success) continue
    const cleaned = normalizeRepoRuntime(validated.data)
    if (cleaned) out[cleanId] = cleaned
  }
  return out
}

export function getRepoRuntime(repoId: string, explicitFilePath?: string): RepoRuntimeConfig | undefined {
  const cleanId = repoId.trim()
  if (!cleanId) return undefined
  const map = readRepoRuntimeMap(explicitFilePath)
  return map[cleanId]
}

export function attachRepoRuntimes<T extends { id: string }>(
  repos: readonly T[],
  explicitFilePath?: string,
): Array<T & { runtime?: RepoRuntimeConfig }> {
  const map = readRepoRuntimeMap(explicitFilePath)
  return repos.map((repo) => {
    const rt = map[repo.id]
    return rt ? { ...repo, runtime: rt } : { ...repo }
  })
}

export async function saveRepoRuntimeUpdates(
  updates: ReadonlyArray<{ id: string; runtime?: RepoRuntimeConfig | null }>,
  options?: { pruneToIds?: ReadonlyArray<string>; filePathOverride?: string },
): Promise<Record<string, RepoRuntimeConfig>> {
  const filePath = resolveRepoRuntimePath(options?.filePathOverride)
  return withFileLock('repo-runtime', async () => {
    const current = readRepoRuntimeMap(filePath)
    const next: Record<string, RepoRuntimeConfig> = { ...current }

    for (const item of updates) {
      const id = item.id.trim()
      if (!id) continue
      if (item.runtime == null) {
        delete next[id]
        continue
      }
      // Validate strictly BEFORE normalizing so out-of-range values fail loudly.
      const validated = repoRuntimeSchema.parse(item.runtime)
      const cleaned = normalizeRepoRuntime(validated)
      if (cleaned) next[id] = cleaned
      else delete next[id]
    }

    if (options?.pruneToIds) {
      const allowed = new Set(options.pruneToIds.map((id) => id.trim()).filter(Boolean))
      for (const existingId of Object.keys(next)) {
        if (!allowed.has(existingId)) delete next[existingId]
      }
    }

    const payload: RepoRuntimeStoreFile = {
      schemaVersion: SUPPORTED_SCHEMA_VERSION as 1,
      updatedAt: new Date().toISOString(),
      repos: next,
    }
    await writeJsonAtomic(filePath, payload)
    return next
  })
}
