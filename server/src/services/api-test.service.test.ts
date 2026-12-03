import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { reloadConfig, resetConfigCacheForTests } from '../config.js'
import {
  buildTaskApiEvidence,
  discoverTaskSwaggerEndpoints,
  executeApiRequest,
  exportTaskPostmanCollection,
  fetchEnvironmentToken,
  listApiEnvironments,
  patchEnvironmentVariables,
  saveApiEnvironments,
  type ApiTestIo,
  type HttpProxyResponse,
} from './api-test.service.js'

const SWAGGER_BODY = JSON.stringify({
  openapi: '3.0.1',
  paths: {
    '/api/app/goods-receipt': {
      post: {
        tags: ['GoodsReceipt'],
        summary: 'Tạo phiếu inventory receipt',
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  code: { type: 'string', example: 'GR-001' },
                },
              },
            },
          },
        },
      },
    },
    '/api/app/other': {
      get: { tags: ['Other'], summary: 'Other endpoint' },
    },
  },
})

describe('api-test.service end-to-end flow (isolated temp workspace)', () => {
  let tmpRoot: string
  let prevHome: string | undefined
  let io: ApiTestIo

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-orch-api-test-'))
    prevHome = process.env.DEV_ORCHESTRATOR_HOME
    process.env.DEV_ORCHESTRATOR_HOME = tmpRoot
    reloadConfig({ homeDir: tmpRoot, migrateLegacy: false })
    io = {
      dataDirOverride: path.join(tmpRoot, 'data'),
      tasksRootOverride: path.join(tmpRoot, 'tasks'),
      getTaskChangedFiles: async () => ['src/Inventory.HttpApi/Controllers/GoodsReceiptController.cs'],
      httpRequest: async (req): Promise<HttpProxyResponse> => {
        if (req.url.endsWith('/swagger.json')) {
          return { status: 200, statusText: 'OK', headers: { 'content-type': 'application/json' }, bodyText: SWAGGER_BODY, durationMs: 12 }
        }
        if (req.url.endsWith('/connect/token')) {
          return {
            status: 200,
            statusText: 'OK',
            headers: { 'content-type': 'application/json' },
            bodyText: JSON.stringify({ access_token: 'mock-jwt-token-987654321' }),
            durationMs: 25,
          }
        }
        assert.equal(req.headers.Authorization, 'Bearer mock-jwt-token-987654321')
        return {
          status: 200,
          statusText: 'OK',
          headers: { 'content-type': 'application/json', 'set-cookie': 'auth=secret-cookie' },
          bodyText: JSON.stringify({ id: 'gr-1', status: 'Created' }),
          durationMs: 42,
        }
      },
    }
  })

  afterEach(async () => {
    if (prevHome === undefined) delete process.env.DEV_ORCHESTRATOR_HOME
    else process.env.DEV_ORCHESTRATOR_HOME = prevHome
    resetConfigCacheForTests()
    await fs.rm(tmpRoot, { recursive: true, force: true })
  })

  it('fetches token, discovers Swagger by git diff, executes proxy request, exports Postman v2.1, and builds QA evidence', async () => {
    const envs = await listApiEnvironments(io)
    assert.ok(envs.environments.length >= 2)

    const tokenResult = await fetchEnvironmentToken('local', io)
    assert.equal(tokenResult.ok, true)
    assert.equal(tokenResult.environment.accessToken, 'mock-jwt-token-987654321')

    const discovered = await discoverTaskSwaggerEndpoints('ERP-3676', { envId: 'local' }, io)
    assert.equal(discovered.discovery.matchedCount, 1)
    assert.equal(discovered.suite.cases.length, 1)
    const testCase = discovered.suite.cases[0]!

    const exec = await executeApiRequest(
      {
        taskKey: 'ERP-3676',
        caseId: testCase.id,
        environmentId: 'local',
        method: testCase.method,
        url: testCase.url,
        headers: testCase.headers,
        queryParams: testCase.queryParams,
        body: testCase.body,
      },
      io,
    )
    assert.equal(exec.run.ok, true)
    assert.equal(exec.run.status, 200)
    assert.equal(exec.run.responseHeaders['set-cookie'], '[redacted]')

    const exported = await exportTaskPostmanCollection('ERP-3676', { summary: 'Goods Receipt' }, io)
    const fileContent = await fs.readFile(exported.path, 'utf8')
    assert.ok(!fileContent.includes('mock-jwt-token-987654321'))
    assert.ok(!fileContent.includes('secret-cookie'))
    assert.ok(fileContent.includes('Bearer {{accessToken}}'))
    assert.ok(fileContent.includes('"code": 200'))

    const evidence = await buildTaskApiEvidence('ERP-3676', true, io)
    assert.ok(evidence)
    assert.equal(evidence.cases.length, 1)
    assert.equal(evidence.exportedCollectionPath, exported.path)
  })
})

function makeTestJwt(expOffsetSeconds: number): string {
  const nowSec = Math.floor(Date.now() / 1000)
  const enc = (v: unknown) => Buffer.from(JSON.stringify(v), 'utf8').toString('base64url')
  return `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc({ sub: 'dev', exp: nowSec + expOffsetSeconds })}.sig`
}

describe('SSO / JWT refresh rotation, proactive/reactive auto-refresh & concurrent lock', () => {
  let tmpRoot: string
  let prevHome: string | undefined

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-orch-sso-'))
    prevHome = process.env.DEV_ORCHESTRATOR_HOME
    process.env.DEV_ORCHESTRATOR_HOME = tmpRoot
    reloadConfig({ homeDir: tmpRoot, migrateLegacy: false })
    await fs.mkdir(path.join(tmpRoot, 'data'), { recursive: true })
  })

  afterEach(async () => {
    if (prevHome === undefined) delete process.env.DEV_ORCHESTRATOR_HOME
    else process.env.DEV_ORCHESTRATOR_HOME = prevHome
    resetConfigCacheForTests()
    await fs.rm(tmpRoot, { recursive: true, force: true })
  })

  it('supports backward-compatible legacy api-environments.json and patchEnvironmentVariables', async () => {
    await fs.writeFile(
      path.join(tmpRoot, 'data', 'api-environments.json'),
      JSON.stringify({
        schemaVersion: 1,
        environments: [
          {
            id: 'legacy-env',
            name: 'Legacy',
            kind: 'staging',
            baseUrl: 'https://staging.example.com',
            swaggerUrl: '',
            loginUrl: 'https://staging.example.com/connect/token',
            loginMethod: 'POST',
            loginContentType: 'application/json',
            loginBodyTemplate: '{}',
            tokenPath: 'access_token',
            accessToken: '',
            variables: [{ key: 'warehouseId', value: 'WH-01', enabled: true }],
          },
        ],
      }),
      'utf8',
    )

    const io: ApiTestIo = { dataDirOverride: path.join(tmpRoot, 'data') }
    const listed = await listApiEnvironments(io)
    assert.equal(listed.environments[0]?.authMode, 'credentials')
    assert.deepEqual(listed.environments[0]?.variables, { warehouseId: 'WH-01' })

    const patched = await patchEnvironmentVariables('legacy-env', { subWarehouseId: 'SUB-99' }, io)
    assert.deepEqual(patched.environment.variables, { warehouseId: 'WH-01', subWarehouseId: 'SUB-99' })
  })

  it('rotates both accessToken & refreshToken on fetchEnvironmentToken in refresh_token mode', async () => {
    const newAccess = makeTestJwt(900)
    const io: ApiTestIo = {
      dataDirOverride: path.join(tmpRoot, 'data'),
      httpRequest: async (req) => {
        assert.equal(req.url, 'https://sso.example.com/api/auth/refresh')
        assert.equal(req.data, JSON.stringify({ refreshToken: 'rt-initial-1' }))
        return {
          status: 200,
          statusText: 'OK',
          headers: { 'content-type': 'application/json' },
          bodyText: JSON.stringify({ data: { accessToken: newAccess, refreshToken: 'rt-rotated-2' } }),
          durationMs: 30,
        }
      },
    }

    await saveApiEnvironments(
      [
        {
          id: 'sso',
          name: 'Staging SSO',
          kind: 'staging',
          baseUrl: 'https://api.example.com',
          swaggerUrl: '',
          loginUrl: 'https://sso.example.com/api/auth/refresh',
          loginMethod: 'POST',
          loginContentType: 'application/json',
          loginBodyTemplate: '',
          tokenPath: 'accessToken, data.accessToken',
          refreshTokenPath: 'refreshToken, data.refreshToken',
          accessToken: makeTestJwt(-60),
          refreshToken: 'rt-initial-1',
          refreshBodyTemplate: '{"refreshToken":"{{refreshToken}}"}',
          authMode: 'refresh_token',
          autoRefresh: true,
          variables: {},
        },
      ],
      io,
    )

    const result = await fetchEnvironmentToken('sso', io)
    assert.equal(result.rotated, true)
    assert.equal(result.environment.accessToken, newAccess)
    assert.equal(result.environment.refreshToken, 'rt-rotated-2')

    const reloaded = await listApiEnvironments(io)
    assert.equal(reloaded.environments[0]?.accessToken, newAccess)
    assert.equal(reloaded.environments[0]?.refreshToken, 'rt-rotated-2')
  })

  it('proactively refreshes expired JWT before calling endpoint and deduplicates concurrent refreshes', async () => {
    const freshJwt = makeTestJwt(900)
    let refreshCalls = 0
    let targetCalls = 0

    const io: ApiTestIo = {
      dataDirOverride: path.join(tmpRoot, 'data'),
      httpRequest: async (req) => {
        if (req.url.endsWith('/refresh')) {
          refreshCalls += 1
          await new Promise((r) => setTimeout(r, 25))
          return {
            status: 200,
            statusText: 'OK',
            headers: {},
            bodyText: JSON.stringify({ accessToken: freshJwt, refreshToken: 'rt-next' }),
            durationMs: 20,
          }
        }
        targetCalls += 1
        assert.equal(req.headers.Authorization, `Bearer ${freshJwt}`)
        return {
          status: 200,
          statusText: 'OK',
          headers: {},
          bodyText: JSON.stringify({ ok: true }),
          durationMs: 12,
        }
      },
    }

    await saveApiEnvironments(
      [
        {
          id: 'sso',
          name: 'SSO',
          kind: 'staging',
          baseUrl: 'https://api.example.com',
          swaggerUrl: '',
          loginUrl: 'https://api.example.com/refresh',
          loginMethod: 'POST',
          loginContentType: 'application/json',
          loginBodyTemplate: '',
          tokenPath: 'accessToken',
          refreshTokenPath: 'refreshToken',
          accessToken: makeTestJwt(-120),
          refreshToken: 'rt-old',
          refreshBodyTemplate: '{"refreshToken":"{{refreshToken}}"}',
          authMode: 'refresh_token',
          autoRefresh: true,
          variables: { subWarehouseId: 'SUB-1' },
        },
      ],
      io,
    )

    const [res1, res2] = await Promise.all([
      executeApiRequest(
        {
          environmentId: 'sso',
          method: 'GET',
          url: '{{baseUrl}}/api/items/{{subWarehouseId}}',
          headers: [{ key: 'Authorization', value: 'Bearer {{accessToken}}', enabled: true }],
          queryParams: [],
          body: '',
        },
        io,
      ),
      executeApiRequest(
        {
          environmentId: 'sso',
          method: 'GET',
          url: '{{baseUrl}}/api/items/{{subWarehouseId}}',
          headers: [{ key: 'Authorization', value: 'Bearer {{accessToken}}', enabled: true }],
          queryParams: [],
          body: '',
        },
        io,
      ),
    ])

    assert.equal(refreshCalls, 1)
    assert.equal(targetCalls, 2)
    assert.equal(res1.run.status, 200)
    assert.equal(res2.run.status, 200)
    assert.equal(res1.authMeta.tokenRefreshed, true)
    assert.equal(res1.authMeta.retriedAfter401, false)
  })

  it('reactively refreshes once on 401 and stops cleanly without infinite loop if retry still returns 401', async () => {
    const validOldJwt = makeTestJwt(900)
    const renewedJwt = makeTestJwt(1200)
    let targetMode: 'recover' | 'always401' = 'recover'
    let refreshCount = 0
    let targetCount = 0

    const io: ApiTestIo = {
      dataDirOverride: path.join(tmpRoot, 'data'),
      httpRequest: async (req) => {
        if (req.url.endsWith('/refresh')) {
          refreshCount += 1
          return {
            status: 200,
            statusText: 'OK',
            headers: {},
            bodyText: JSON.stringify({ accessToken: renewedJwt, refreshToken: 'rt-new' }),
            durationMs: 15,
          }
        }
        targetCount += 1
        if (targetMode === 'recover' && req.headers.Authorization === `Bearer ${renewedJwt}`) {
          return { status: 200, statusText: 'OK', headers: {}, bodyText: '{"recovered":true}', durationMs: 10 }
        }
        return { status: 401, statusText: 'Unauthorized', headers: {}, bodyText: '{"error":"unauthorized"}', durationMs: 10 }
      },
    }

    await saveApiEnvironments(
      [
        {
          id: 'sso',
          name: 'SSO',
          kind: 'staging',
          baseUrl: 'https://api.example.com',
          swaggerUrl: '',
          loginUrl: 'https://api.example.com/refresh',
          loginMethod: 'POST',
          loginContentType: 'application/json',
          loginBodyTemplate: '',
          tokenPath: 'accessToken',
          refreshTokenPath: 'refreshToken',
          accessToken: validOldJwt,
          refreshToken: 'rt-1',
          refreshBodyTemplate: '{"refreshToken":"{{refreshToken}}"}',
          authMode: 'refresh_token',
          autoRefresh: true,
          variables: {},
        },
      ],
      io,
    )

    const okRetry = await executeApiRequest(
      {
        environmentId: 'sso',
        method: 'GET',
        url: '{{baseUrl}}/api/orders',
        headers: [{ key: 'Authorization', value: 'Bearer {{accessToken}}', enabled: true }],
        queryParams: [],
        body: '',
      },
      io,
    )
    assert.equal(refreshCount, 1)
    assert.equal(targetCount, 2)
    assert.equal(okRetry.run.status, 200)
    assert.equal(okRetry.authMeta.tokenRefreshed, true)
    assert.equal(okRetry.authMeta.retriedAfter401, true)
    assert.equal(okRetry.authMeta.refreshRotated, true)

    refreshCount = 0
    targetCount = 0
    targetMode = 'always401'

    const failRetry = await executeApiRequest(
      {
        environmentId: 'sso',
        method: 'GET',
        url: '{{baseUrl}}/api/orders',
        headers: [{ key: 'Authorization', value: 'Bearer {{accessToken}}', enabled: true }],
        queryParams: [],
        body: '',
      },
      io,
    )
    assert.equal(refreshCount, 1)
    assert.equal(targetCount, 2)
    assert.equal(failRetry.run.status, 401)
    assert.equal(failRetry.authMeta.retriedAfter401, true)
  })
})
