import { Router } from 'express'
import { z } from 'zod'
import { findDuplicateRepoId, repoBaseBranchSchema, repoRuntimeSchema } from '../config'
import { detectRepoRuntime } from '../services/repo-runtime.service'
import {
  getSetupStatus,
  saveGitLabSetup,
  saveReposRuntime,
  saveSetup,
  testConfluenceSetup,
  testGitLabSetup,
  testJiraSetup,
  validateSetupRepo,
} from '../services/setup.service'
import { getConfig } from '../config'
import { readRepoRuntimeMap } from '../services/repo-runtime-store'
import { BASE_REF_ERROR, isValidBaseRef } from '../utils/git-ref'

export const setupRouter = Router()

const testConnectionSchema = z.object({
  baseUrl: z.string().trim().url('URL không hợp lệ').optional().or(z.literal('')),
  pat: z.string().optional(),
  allowSelfSignedSsl: z.boolean().optional(),
})

const repoItemSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().trim().min(1),
  path: z.string().trim().min(1),
  matchKeywords: z.array(z.string().trim().min(1)).min(1),
  baseBranch: repoBaseBranchSchema,
  runtime: repoRuntimeSchema.optional(),
})

const saveSchema = z.object({
  jiraBaseUrl: z.string().trim().url('Jira Base URL không hợp lệ'),
  jiraPat: z.string().optional(),
  confluenceBaseUrl: z.string().trim().url('Confluence Base URL không hợp lệ'),
  confluencePat: z.string().optional(),
  gitlabBaseUrl: z
    .string()
    .trim()
    .optional()
    .refine((value) => !value || /^https?:\/\/.+/i.test(value), { message: 'GitLab Base URL không hợp lệ' }),
  gitlabPat: z.string().optional(),
  allowSelfSignedSsl: z.boolean().default(true),
  aiTasksRoot: z.string().trim().optional(),
  defaultBaseBranch: z
    .string()
    .trim()
    .optional()
    .refine((value) => !value || isValidBaseRef(value), { message: BASE_REF_ERROR }),
  repos: z.array(repoItemSchema).min(1).optional(),
}).superRefine((data, ctx) => {
  if (!data.repos) return
  const dup = findDuplicateRepoId(data.repos)
  if (dup) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['repos'],
      message: `Mã Repo ID "${dup}" bị trùng — mỗi Git repo cần một ID duy nhất.`,
    })
  }
})

const validateRepoSchema = z.object({
  path: z.string(),
})

setupRouter.get('/status', async (_req, res, next) => {
  try {
    res.json(await getSetupStatus())
  } catch (error) {
    next(error)
  }
})

setupRouter.post('/test-jira', async (req, res, next) => {
  try {
    const body = testConnectionSchema.parse(req.body ?? {})
    res.json(await testJiraSetup(body))
  } catch (error) {
    next(error)
  }
})

setupRouter.post('/test-confluence', async (req, res, next) => {
  try {
    const body = testConnectionSchema.parse(req.body ?? {})
    res.json(await testConfluenceSetup(body))
  } catch (error) {
    next(error)
  }
})

const saveGitlabSchema = z.object({
  gitlabBaseUrl: z.string().trim().optional(),
  gitlabPat: z.string().optional(),
  clearPat: z.boolean().optional(),
  allowSelfSignedSsl: z.boolean().optional(),
})

setupRouter.post('/gitlab/test', async (req, res, next) => {
  try {
    const body = testConnectionSchema.parse(req.body ?? {})
    res.json(await testGitLabSetup(body))
  } catch (error) {
    next(error)
  }
})

setupRouter.put('/gitlab', async (req, res, next) => {
  try {
    const body = saveGitlabSchema.parse(req.body ?? {})
    res.json(await saveGitLabSetup(body))
  } catch (error) {
    next(error)
  }
})

setupRouter.post('/validate-repo', async (req, res, next) => {
  try {
    const body = validateRepoSchema.parse(req.body ?? {})
    res.json(await validateSetupRepo(body.path))
  } catch (error) {
    next(error)
  }
})

setupRouter.post('/detect-repo-runtime', (req, res, next) => {
  try {
    const body = validateRepoSchema.parse(req.body ?? {})
    res.json(detectRepoRuntime(body.path))
  } catch (error) {
    next(error)
  }
})

const saveReposRuntimeSchema = z.object({
  repos: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(80),
        runtime: repoRuntimeSchema.nullable().optional(),
      }),
    )
    .min(1)
    .max(50),
})

setupRouter.get('/repo-runtimes', (_req, res, next) => {
  try {
    const config = getConfig()
    const runtimes = readRepoRuntimeMap()
    res.json({
      schemaVersion: 1,
      repos: config.repos.map((repo) => ({
        id: repo.id,
        name: repo.name,
        runtime: runtimes[repo.id] ?? null,
      })),
      runtimes,
    })
  } catch (error) {
    next(error)
  }
})

const saveSingleRepoRuntimeSchema = z.object({
  runtime: repoRuntimeSchema.nullable().optional(),
})

setupRouter.put('/repo-runtimes/:repoId', async (req, res, next) => {
  try {
    const repoId = String(req.params.repoId || '').trim()
    if (!repoId || repoId.length > 80) {
      res.status(400).json({ error: 'repoId không hợp lệ', detail: null, status: 400 })
      return
    }
    const body = saveSingleRepoRuntimeSchema.parse(req.body ?? {})
    res.json(await saveReposRuntime([{ id: repoId, runtime: body.runtime ?? null }]))
  } catch (error) {
    next(error)
  }
})

setupRouter.put('/repos-runtime', async (req, res, next) => {
  try {
    const body = saveReposRuntimeSchema.parse(req.body ?? {})
    res.json(await saveReposRuntime(body.repos))
  } catch (error) {
    next(error)
  }
})

setupRouter.post('/save', async (req, res, next) => {
  try {
    const body = saveSchema.parse(req.body ?? {})
    res.json(await saveSetup(body))
  } catch (error) {
    next(error)
  }
})
