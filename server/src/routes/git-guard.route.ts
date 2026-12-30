import { Router } from 'express'
import { getConfig, type RepoConfig } from '../config'
import {
  abortGitOperation,
  auditStagingCommits,
  createConflictBranch,
  createGuardedBranch,
  createStagingConflictBranch,
  evaluatePreUndraftAudit,
  inspectStagingDevelopDependency,
  rebuildCleanBranchV2,
  scanRepoTags,
  syncCherryPickDevBranch,
} from '../services/git-guard.service'
import { ApiError } from '../utils/http'

export const gitGuardRouter = Router()

function findRepoOrThrow(repoIdRaw: unknown): RepoConfig {
  const repoId = typeof repoIdRaw === 'string' ? repoIdRaw.trim() : ''
  if (!repoId) throw new ApiError(400, 'Thiếu repoId')
  const repo = getConfig().repos.find((entry) => entry.id === repoId)
  if (!repo) throw new ApiError(400, `Repo "${repoId}" không tồn tại trong workspace.config.json`)
  return repo
}

gitGuardRouter.get('/tags', async (req, res, next) => {
  try {
    const repoId = typeof req.query.repoId === 'string' ? req.query.repoId.trim() : ''
    const fetch = req.query.fetch === '1' || req.query.fetch === 'true'
    if (repoId) {
      const repo = findRepoOrThrow(repoId)
      const tags = await scanRepoTags(repo.path, { fetch })
      res.json({ repoId: repo.id, ...tags })
      return
    }
    const items = await Promise.all(
      getConfig().repos.map(async (repo) => ({
        repoId: repo.id,
        repoName: repo.name,
        ...(await scanRepoTags(repo.path, { fetch })),
      })),
    )
    res.json({ repos: items })
  } catch (error) {
    next(error)
  }
})

gitGuardRouter.post('/create-branch', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const repo = findRepoOrThrow(body.repoId)
    const branchName = typeof body.branchName === 'string' ? body.branchName.trim() : ''
    if (!branchName) throw new ApiError(400, 'Thiếu branchName')
    const result = await createGuardedBranch({
      repoPath: repo.path,
      branchName,
      isHotfix: body.isHotfix === true,
      explicitBaseRef: typeof body.baseBranch === 'string' ? body.baseBranch : undefined,
      fetch: body.fetch !== false,
      allowExisting: body.allowExisting !== false,
    })
    res.json({ repoId: repo.id, ...result })
  } catch (error) {
    next(error)
  }
})

gitGuardRouter.post('/conflict-branch', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const repo = findRepoOrThrow(body.repoId)
    const result = await createConflictBranch({
      repoPath: repo.path,
      sourceBranch: typeof body.sourceBranch === 'string' ? body.sourceBranch : undefined,
      targetBranch: typeof body.targetBranch === 'string' ? body.targetBranch : undefined,
      conflictSuffix: typeof body.conflictSuffix === 'string' ? body.conflictSuffix : undefined,
      fetch: body.fetch !== false,
    })
    res.json({ repoId: repo.id, ...result })
  } catch (error) {
    next(error)
  }
})

gitGuardRouter.post('/rebuild-v2', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const repo = findRepoOrThrow(body.repoId)
    const result = await rebuildCleanBranchV2({
      repoPath: repo.path,
      sourceBranch: typeof body.sourceBranch === 'string' ? body.sourceBranch : undefined,
      baseRef: typeof body.baseRef === 'string' ? body.baseRef : undefined,
      commitShas: Array.isArray(body.commitShas) ? body.commitShas.map((x) => String(x)) : undefined,
      rebuildSuffix: typeof body.rebuildSuffix === 'string' ? body.rebuildSuffix : undefined,
      fetch: body.fetch !== false,
    })
    res.json({ repoId: repo.id, ...result })
  } catch (error) {
    next(error)
  }
})

gitGuardRouter.post('/abort', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const repo = findRepoOrThrow(body.repoId)
    const result = await abortGitOperation(repo.path)
    res.json({ repoId: repo.id, ...result })
  } catch (error) {
    next(error)
  }
})

gitGuardRouter.post('/audit-staging', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const repo = findRepoOrThrow(body.repoId)
    const result = await auditStagingCommits(repo.path, {
      branchName: typeof body.branchName === 'string' ? body.branchName : undefined,
      expectedIssueKey: typeof body.expectedIssueKey === 'string' ? body.expectedIssueKey : undefined,
    })
    res.json({ repoId: repo.id, ...result })
  } catch (error) {
    next(error)
  }
})

gitGuardRouter.post('/check-dependency', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const repo = findRepoOrThrow(body.repoId)
    const files = Array.isArray(body.files) ? body.files.map((f) => String(f)).filter(Boolean) : undefined
    const result = await inspectStagingDevelopDependency(repo.path, {
      files,
      fetch: body.fetch !== false,
    })
    res.json({ repoId: repo.id, ...result })
  } catch (error) {
    next(error)
  }
})

gitGuardRouter.post('/sync-dev', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const repo = findRepoOrThrow(body.repoId)
    const result = await syncCherryPickDevBranch({
      repoPath: repo.path,
      sourceBranch: typeof body.sourceBranch === 'string' ? body.sourceBranch : undefined,
      baseRef: typeof body.baseRef === 'string' ? body.baseRef : undefined,
      commitShas: Array.isArray(body.commitShas) ? body.commitShas.map((s) => String(s)) : undefined,
      devSuffix: typeof body.devSuffix === 'string' ? body.devSuffix : undefined,
      fetch: body.fetch !== false,
    })
    res.json({ repoId: repo.id, ...result })
  } catch (error) {
    next(error)
  }
})

gitGuardRouter.post('/staging-conflict-branch', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const repo = findRepoOrThrow(body.repoId)
    const result = await createStagingConflictBranch({
      repoPath: repo.path,
      sourceBranch: typeof body.sourceBranch === 'string' ? body.sourceBranch : undefined,
      stagingSuffix: typeof body.stagingSuffix === 'string' ? body.stagingSuffix : undefined,
      fetch: body.fetch !== false,
    })
    res.json({ repoId: repo.id, ...result })
  } catch (error) {
    next(error)
  }
})

gitGuardRouter.post('/pre-undraft-audit', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const repo = findRepoOrThrow(body.repoId)
    const result = await evaluatePreUndraftAudit(repo.path, {
      branchName: typeof body.branchName === 'string' ? body.branchName : undefined,
      expectedIssueKey: typeof body.expectedIssueKey === 'string' ? body.expectedIssueKey : undefined,
      repoStack: typeof body.repoStack === 'string' ? body.repoStack : undefined,
      fetch: body.fetch === true,
    })
    res.json({ repoId: repo.id, ...result })
  } catch (error) {
    next(error)
  }
})
