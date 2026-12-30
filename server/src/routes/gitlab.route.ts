import { Router } from 'express'
import { getConfig, normalizeIssueKey, type RepoConfig } from '../config'
import {
  findLatestMergeRequest,
  getMergeRequestInspection,
  probeGitLabPat,
  resolveGitLabProjectId,
  resolveGitLabRuntimeConfig,
  createRepositoryTag,
} from '../connectors/gitlab.connector'
import { evaluatePreStagingGate } from '../services/git-guard.service'
import { readWorkflowPolicy } from '../services/workflow-policy.service'
import {
  buildActionDryRunPreview,
  createDualMrsAction,
  createGitLabMrAction,
  replaceStagingMrWithConflictBranchAction,
  revertGitLabMrAction,
  undraftStagingMrAction,
} from '../services/workflow-actions.service'
import { ApiError } from '../utils/http'

export const gitlabRouter = Router()

function findRepoOrThrow(repoIdRaw: unknown): RepoConfig {
  const repoId = typeof repoIdRaw === 'string' ? repoIdRaw.trim() : ''
  if (!repoId) throw new ApiError(400, 'Thiếu repoId')
  const repo = getConfig().repos.find((entry) => entry.id === repoId)
  if (!repo) throw new ApiError(400, `Repo "${repoId}" không tồn tại trong workspace.config.json`)
  return repo
}

gitlabRouter.get('/status', async (_req, res, next) => {
  try {
    const runtime = resolveGitLabRuntimeConfig()
    if (!runtime.configured) {
      res.json({
        configured: false,
        connected: false,
        baseUrl: runtime.baseUrl || null,
        user: null,
        error: null,
      })
      return
    }
    try {
      const user = await probeGitLabPat({
        baseUrl: runtime.baseUrl,
        pat: runtime.pat,
        allowSelfSignedSsl: runtime.allowSelfSignedSsl,
      })
      res.json({
        configured: true,
        connected: true,
        baseUrl: runtime.baseUrl,
        user,
        error: null,
      })
    } catch (error) {
      res.json({
        configured: true,
        connected: false,
        baseUrl: runtime.baseUrl,
        user: null,
        error: error instanceof Error ? error.message : 'Không kết nối được GitLab',
      })
    }
  } catch (error) {
    next(error)
  }
})

gitlabRouter.post('/resolve-project', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as { repoId?: string; repoPath?: string }
    const repo = body.repoId ? findRepoOrThrow(body.repoId) : null
    const targetPath = repo?.path || (typeof body.repoPath === 'string' ? body.repoPath.trim() : '')
    if (!targetPath) throw new ApiError(400, 'Thiếu repoId hoặc repoPath')
    const resolved = await resolveGitLabProjectId(targetPath, { repoId: repo?.id })
    res.json(resolved)
  } catch (error) {
    next(error)
  }
})

gitlabRouter.post('/mr/preview', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const issueKey = normalizeIssueKey(typeof body.issueKey === 'string' ? body.issueKey : '')
    const targetKind = body.targetKind === 'staging' ? 'staging' : 'develop'
    const preview = await buildActionDryRunPreview({
      issueKey,
      actionKind: targetKind === 'staging' ? 'create_stg_mr' : 'create_dev_mr',
      repoId: typeof body.repoId === 'string' ? body.repoId : undefined,
      sourceBranch: typeof body.sourceBranch === 'string' ? body.sourceBranch : undefined,
      targetBranch: typeof body.targetBranch === 'string' ? body.targetBranch : undefined,
      folderKey: typeof body.folderKey === 'string' ? body.folderKey : undefined,
      impactedModulesNote: typeof body.impactNote === 'string' ? body.impactNote : undefined,
    })
    res.json(preview)
  } catch (error) {
    next(error)
  }
})

gitlabRouter.post('/mr', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const issueKey = normalizeIssueKey(typeof body.issueKey === 'string' ? body.issueKey : '')
    const repoId = typeof body.repoId === 'string' ? body.repoId.trim() : ''
    if (!repoId) throw new ApiError(400, 'Thiếu repoId')
    const targetKind = body.targetKind === 'staging' ? 'staging' : 'develop'

    const result = await createGitLabMrAction({
      issueKey,
      repoId,
      targetKind,
      sourceBranch: typeof body.sourceBranch === 'string' ? body.sourceBranch : undefined,
      targetBranch: typeof body.targetBranch === 'string' ? body.targetBranch : undefined,
      isDraft: body.isDraft === true,
      titleOverride: typeof body.titleOverride === 'string' ? body.titleOverride : undefined,
      descriptionOverride: typeof body.descriptionOverride === 'string' ? body.descriptionOverride : undefined,
      pushBranch: body.pushBranch !== false,
      folderKey: typeof body.folderKey === 'string' ? body.folderKey : undefined,
      impactNote: typeof body.impactNote === 'string' ? body.impactNote : undefined,
    })
    res.json(result)
  } catch (error) {
    next(error)
  }
})

gitlabRouter.post('/mr/dual', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const issueKey = normalizeIssueKey(typeof body.issueKey === 'string' ? body.issueKey : '')
    const repoId = typeof body.repoId === 'string' ? body.repoId.trim() : ''
    if (!repoId) throw new ApiError(400, 'Thiếu repoId')
    const result = await createDualMrsAction({
      issueKey,
      repoId,
      sourceBranch: typeof body.sourceBranch === 'string' ? body.sourceBranch : undefined,
      devBranch: typeof body.devBranch === 'string' ? body.devBranch : undefined,
      baseRef: typeof body.baseRef === 'string' ? body.baseRef : undefined,
      commitShas: Array.isArray(body.commitShas) ? body.commitShas.map((s) => String(s)) : undefined,
      syncDevBranch: body.syncDevBranch !== false,
      pushBranches: body.pushBranches !== false,
      commentOnJira: body.commentOnJira !== false,
      repoRole: typeof body.repoRole === 'string' ? body.repoRole : undefined,
      dependsOnIssueKey: typeof body.dependsOnIssueKey === 'string' ? body.dependsOnIssueKey : null,
      folderKey: typeof body.folderKey === 'string' ? body.folderKey : undefined,
      impactNote: typeof body.impactNote === 'string' ? body.impactNote : undefined,
    })
    res.json(result)
  } catch (error) {
    next(error)
  }
})

gitlabRouter.post('/mr/undraft', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const issueKey = normalizeIssueKey(typeof body.issueKey === 'string' ? body.issueKey : '')
    const repoId = typeof body.repoId === 'string' ? body.repoId.trim() : ''
    const mrIid = Number(body.mrIid)
    if (!repoId || !Number.isInteger(mrIid) || mrIid <= 0) {
      throw new ApiError(400, 'Thiếu repoId hoặc mrIid hợp lệ')
    }
    const result = await undraftStagingMrAction({
      issueKey,
      repoId,
      mrIid,
      sourceBranch: typeof body.sourceBranch === 'string' ? body.sourceBranch : undefined,
      currentTitle: typeof body.currentTitle === 'string' ? body.currentTitle : undefined,
      repoStack: typeof body.repoStack === 'string' ? body.repoStack : undefined,
    })
    res.json(result)
  } catch (error) {
    next(error)
  }
})

gitlabRouter.post('/mr/replace-staging', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>
    const issueKey = normalizeIssueKey(typeof body.issueKey === 'string' ? body.issueKey : '')
    const repoId = typeof body.repoId === 'string' ? body.repoId.trim() : ''
    const stagingConflictBranch =
      typeof body.stagingConflictBranch === 'string' ? body.stagingConflictBranch.trim() : ''
    if (!repoId || !stagingConflictBranch) {
      throw new ApiError(400, 'Thiếu repoId hoặc stagingConflictBranch')
    }
    const result = await replaceStagingMrWithConflictBranchAction({
      issueKey,
      repoId,
      stagingConflictBranch,
      oldMrIid: typeof body.oldMrIid === 'number' ? body.oldMrIid : undefined,
      pushBranch: body.pushBranch !== false,
      commentOnJira: body.commentOnJira !== false,
      repoRole: typeof body.repoRole === 'string' ? body.repoRole : undefined,
      folderKey: typeof body.folderKey === 'string' ? body.folderKey : undefined,
    })
    res.json(result)
  } catch (error) {
    next(error)
  }
})

gitlabRouter.get('/mr-status', async (req, res, next) => {
  try {
    const repo = findRepoOrThrow(req.query.repoId)
    const sourceBranch = typeof req.query.sourceBranch === 'string' ? req.query.sourceBranch.trim() : ''
    const targetBranch = typeof req.query.targetBranch === 'string' ? req.query.targetBranch.trim() : ''
    if (!sourceBranch || !targetBranch) {
      throw new ApiError(400, 'Thiếu sourceBranch hoặc targetBranch')
    }
    const project = await resolveGitLabProjectId(repo.path, { repoId: repo.id })
    const mr = await findLatestMergeRequest(project.projectId, sourceBranch, targetBranch)
    if (!mr) {
      res.json({ found: false, projectId: project.projectId, mr: null })
      return
    }
    const inspection = await getMergeRequestInspection(project.projectId, mr.iid)
    res.json({ found: true, projectId: project.projectId, mr: inspection })
  } catch (error) {
    next(error)
  }
})

gitlabRouter.post('/mr/revert', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as { repoId?: string; mrIid?: number; targetBranch?: string }
    const repo = findRepoOrThrow(body.repoId)
    const mrIid = Number(body.mrIid)
    if (!Number.isInteger(mrIid) || mrIid <= 0) {
      throw new ApiError(400, 'mrIid không hợp lệ')
    }
    const reverted = await revertGitLabMrAction({
      repoId: repo.id,
      mrIid,
      targetBranch: body.targetBranch,
    })
    res.json({ ok: true, ...reverted })
  } catch (error) {
    next(error)
  }
})

gitlabRouter.post('/tag', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as { repoId?: string; tagName?: string; ref?: string; message?: string }
    const repo = findRepoOrThrow(body.repoId)
    const tagName = (body.tagName ?? '').trim()
    if (!tagName) throw new ApiError(400, 'Thiếu tagName')
    const policy = readWorkflowPolicy()
    const project = await resolveGitLabProjectId(repo.path, { repoId: repo.id })
    const result = await createRepositoryTag(project.projectId, {
      tagName,
      ref: body.ref?.trim() || policy.branches.staging,
      message: body.message,
    })
    res.json({ ok: true, repoId: repo.id, projectId: project.projectId, tag: result })
  } catch (error) {
    next(error)
  }
})

gitlabRouter.post('/pre-staging-gate', async (req, res, next) => {
  try {
    const body = (req.body ?? {}) as { repoId?: string; branchName?: string; expectedIssueKey?: string }
    const repo = findRepoOrThrow(body.repoId)
    const gate = await evaluatePreStagingGate(repo.path, {
      branchName: body.branchName,
      expectedIssueKey: body.expectedIssueKey,
    })
    res.json({ repoId: repo.id, ...gate })
  } catch (error) {
    next(error)
  }
})
