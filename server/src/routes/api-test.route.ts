import { Router } from 'express'
import { z } from 'zod'
import { ApiError } from '../utils/http'
import {
  discoverTaskSwaggerEndpoints,
  executeApiRequest,
  exportTaskPostmanCollection,
  fetchEnvironmentToken,
  getTaskApiSuite,
  importCurlIntoSuite,
  importPostmanIntoSuite,
  listApiEnvironments,
  patchEnvironmentVariables,
  saveApiEnvironments,
  saveTaskApiSuite,
  syncTaskToPostmanCloud,
} from '../services/api-test.service'

export const apiTestRouter = Router()

const keyValueSchema = z.object({
  key: z.string().max(200),
  value: z.string().max(8000),
  enabled: z.boolean().default(true),
})

const methodSchema = z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])

const jwtMetaSchema = z.object({
  status: z.enum(['empty', 'opaque', 'valid', 'expiring_soon', 'expired']),
  exp: z.number().optional(),
  iat: z.number().optional(),
  sub: z.string().optional(),
  remainingSeconds: z.number().optional(),
})

const authMetaSchema = z.object({
  tokenRefreshed: z.boolean(),
  refreshRotated: z.boolean(),
  retriedAfter401: z.boolean(),
  jwtMeta: jwtMetaSchema,
})

const lastRunSchema = z
  .object({
    executedAt: z.string(),
    environmentId: z.string(),
    environmentName: z.string(),
    method: methodSchema,
    resolvedUrl: z.string(),
    status: z.number(),
    statusText: z.string(),
    ok: z.boolean(),
    durationMs: z.number(),
    responseHeaders: z.record(z.string()),
    responseBody: z.string(),
    truncated: z.boolean().optional(),
    error: z.string().nullable().optional(),
    requestBodyPreview: z.string().optional(),
    authMeta: authMetaSchema.optional(),
    unresolvedVariables: z.array(z.string()).optional(),
  })
  .nullable()
  .optional()

const caseSchema = z.object({
  id: z.string().min(1).max(120),
  name: z.string().min(1).max(300),
  method: methodSchema,
  url: z.string().max(4000),
  headers: z.array(keyValueSchema).max(60),
  queryParams: z.array(keyValueSchema).max(60),
  body: z.string().max(200000),
  description: z.string().max(4000).optional(),
  source: z.enum(['swagger', 'curl', 'postman', 'manual']),
  swaggerOperationId: z.string().max(200).optional(),
  matchedFromFile: z.string().max(500).optional(),
  lastRun: lastRunSchema,
})

const environmentSchema = z.object({
  id: z.string().min(1).max(60),
  name: z.string().min(1).max(120),
  kind: z.enum(['local', 'staging', 'custom']),
  baseUrl: z.string().max(500),
  swaggerUrl: z.string().max(500),
  loginUrl: z.string().max(500),
  loginMethod: z.enum(['POST', 'GET']),
  loginContentType: z.enum(['application/json', 'application/x-www-form-urlencoded']).default('application/json'),
  loginBodyTemplate: z.string().max(4000).default(''),
  tokenPath: z.string().max(300).default('accessToken, data.accessToken, access_token'),
  accessToken: z.string().max(10000).default(''),
  variables: z.union([z.record(z.string().max(8000)), z.array(keyValueSchema).max(50)]).optional().default({}),
  authMode: z.enum(['refresh_token', 'credentials', 'manual']).optional(),
  refreshToken: z.string().max(10000).optional(),
  refreshBodyTemplate: z.string().max(4000).optional(),
  refreshTokenPath: z.string().max(300).optional(),
  autoRefresh: z.boolean().optional(),
  consoleCopySnippet: z.string().max(4000).optional(),
})

function reject(error: unknown, next: (error: unknown) => void) {
  if (error instanceof ApiError || error instanceof z.ZodError) {
    next(error)
    return
  }
  if (error instanceof Error && /không hợp lệ/.test(error.message)) {
    next(new ApiError(400, error.message))
    return
  }
  next(error)
}

apiTestRouter.get('/environments', async (_req, res, next) => {
  try {
    res.json(await listApiEnvironments())
  } catch (error) {
    reject(error, next)
  }
})

apiTestRouter.put('/environments', async (req, res, next) => {
  try {
    const body = z.object({ environments: z.array(environmentSchema).min(1).max(20) }).parse(req.body)
    const saved = await saveApiEnvironments(body.environments)
    res.json({ environments: saved })
  } catch (error) {
    reject(error, next)
  }
})

apiTestRouter.patch('/environments/:id/variables', async (req, res, next) => {
  try {
    const body = z
      .object({
        variables: z.record(z.string().max(8000).nullable()),
      })
      .parse(req.body)
    res.json(await patchEnvironmentVariables(req.params.id, body.variables))
  } catch (error) {
    reject(error, next)
  }
})

apiTestRouter.post('/environments/:id/fetch-token', async (req, res, next) => {
  try {
    res.json(await fetchEnvironmentToken(req.params.id))
  } catch (error) {
    reject(error, next)
  }
})

apiTestRouter.get('/tasks/:key', async (req, res, next) => {
  try {
    res.json(await getTaskApiSuite(req.params.key))
  } catch (error) {
    reject(error, next)
  }
})

apiTestRouter.put('/tasks/:key', async (req, res, next) => {
  try {
    const body = z
      .object({
        postmanUrl: z.string().max(1000).optional(),
        cases: z.array(caseSchema).max(200).optional(),
      })
      .parse(req.body ?? {})
    res.json(await saveTaskApiSuite(req.params.key, body))
  } catch (error) {
    reject(error, next)
  }
})

apiTestRouter.post('/tasks/:key/discover', async (req, res, next) => {
  try {
    const body = z
      .object({
        envId: z.string().max(60).optional(),
        swaggerUrl: z.string().max(500).optional(),
        includeAll: z.boolean().optional(),
        search: z.string().max(200).optional(),
        mergeIntoSuite: z.boolean().optional(),
      })
      .parse(req.body ?? {})
    res.json(await discoverTaskSwaggerEndpoints(req.params.key, body))
  } catch (error) {
    reject(error, next)
  }
})

apiTestRouter.post('/tasks/:key/import-curl', async (req, res, next) => {
  try {
    const body = z.object({ curl: z.string().min(1).max(50000) }).parse(req.body)
    res.json(await importCurlIntoSuite(req.params.key, body.curl))
  } catch (error) {
    reject(error, next)
  }
})

apiTestRouter.post('/tasks/:key/import-postman', async (req, res, next) => {
  try {
    const body = z.object({ collection: z.unknown() }).parse(req.body)
    res.json(await importPostmanIntoSuite(req.params.key, body.collection))
  } catch (error) {
    reject(error, next)
  }
})

apiTestRouter.post('/tasks/:key/export-postman', async (req, res, next) => {
  try {
    const body = z
      .object({
        folderKey: z.string().max(40).optional(),
        summary: z.string().max(300).optional(),
      })
      .parse(req.body ?? {})
    res.json(await exportTaskPostmanCollection(req.params.key, body))
  } catch (error) {
    reject(error, next)
  }
})

apiTestRouter.post('/tasks/:key/sync-postman', async (req, res, next) => {
  try {
    const body = z.object({ summary: z.string().max(300).optional() }).parse(req.body ?? {})
    res.json(await syncTaskToPostmanCloud(req.params.key, body))
  } catch (error) {
    reject(error, next)
  }
})

apiTestRouter.post('/execute', async (req, res, next) => {
  try {
    const body = z
      .object({
        taskKey: z.string().max(40).optional(),
        caseId: z.string().max(120).optional(),
        environmentId: z.string().min(1).max(60),
        method: methodSchema,
        url: z.string().min(1).max(4000),
        headers: z.array(keyValueSchema).max(60).default([]),
        queryParams: z.array(keyValueSchema).max(60).default([]),
        body: z.string().max(200000).default(''),
        taskVariables: z.record(z.string().max(8000)).optional(),
      })
      .parse(req.body)
    res.json(await executeApiRequest(body))
  } catch (error) {
    reject(error, next)
  }
})
