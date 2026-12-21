import { Router } from 'express'
import { z } from 'zod'
import { findDuplicateRepoId, repoBaseBranchSchema } from '../config'
import { getSetupStatus, saveSetup, testConfluenceSetup, testJiraSetup, validateSetupRepo } from '../services/setup.service'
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
})

const saveSchema = z.object({
  jiraBaseUrl: z.string().trim().url('Jira Base URL không hợp lệ'),
  jiraPat: z.string().optional(),
  confluenceBaseUrl: z.string().trim().url('Confluence Base URL không hợp lệ'),
  confluencePat: z.string().optional(),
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

setupRouter.post('/validate-repo', async (req, res, next) => {
  try {
    const body = validateRepoSchema.parse(req.body ?? {})
    res.json(await validateSetupRepo(body.path))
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
