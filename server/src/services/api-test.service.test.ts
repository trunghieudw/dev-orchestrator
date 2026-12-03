import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import {
  buildTaskApiEvidence,
  discoverTaskSwaggerEndpoints,
  executeApiRequest,
  exportTaskPostmanCollection,
  fetchEnvironmentToken,
  listApiEnvironments,
  type ApiTestIo,
  type HttpProxyResponse,
} from './api-test.service.js'

const SWAGGER_BODY = JSON.stringify({
  openapi: '3.0.1',
  paths: {
    '/api/app/goods-receipt': {
      post: {
        tags: ['GoodsReceipt'],
        summary: 'Tạo phiếu nhập kho',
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
  let io: ApiTestIo

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-orch-api-test-'))
    io = {
      dataDirOverride: path.join(tmpRoot, 'data'),
      tasksRootOverride: path.join(tmpRoot, 'tasks'),
      getTaskChangedFiles: async () => ['src/Warehouse.HttpApi/Controllers/GoodsReceiptController.cs'],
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
