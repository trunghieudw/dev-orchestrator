import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildCurlCommand,
  exportPostmanCollectionV21,
  extractBeRouteHints,
  extractJsonPath,
  formatApiTestQaSection,
  importPostmanCollectionV21,
  parseCurlCommand,
  parseSwaggerAndMatchDiff,
  sanitizeJsonPayload,
  type ApiEnvironment,
  type ApiTestCase,
} from './api-test.js'

const SAMPLE_SWAGGER_3 = {
  openapi: '3.0.1',
  paths: {
    '/api/app/order-supply': {
      post: {
        tags: ['OrderSupply'],
        summary: 'Tạo phiếu cấp phát',
        operationId: 'OrderSupply_Create',
        requestBody: {
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/CreateOrderSupplyDto' },
            },
          },
        },
      },
      get: {
        tags: ['OrderSupply'],
        parameters: [{ name: 'keyword', in: 'query', required: true, schema: { type: 'string' } }],
      },
    },
    '/api/app/unrelated-report': {
      get: {
        tags: ['UnrelatedReport'],
        summary: 'Báo cáo khác',
      },
    },
  },
  components: {
    schemas: {
      CreateOrderSupplyDto: {
        type: 'object',
        properties: {
          warehouseId: { type: 'string', format: 'uuid' },
          quantity: { type: 'integer' },
          isUrgent: { type: 'boolean' },
        },
      },
    },
  },
}

describe('extractBeRouteHints & parseSwaggerAndMatchDiff', () => {
  it('filters Swagger operations to match changed BE controllers/services and generates sample JSON body', () => {
    const changedFiles = [
      'src/SampleApp.HttpApi/Controllers/OrderSupplyController.cs',
      'src/SampleApp.Application/OrderSupplies/OrderSupplyAppService.cs',
    ]
    const hints = extractBeRouteHints(changedFiles)
    assert.ok(hints.some((item) => item.hint === 'order-supply'))

    const result = parseSwaggerAndMatchDiff(SAMPLE_SWAGGER_3, changedFiles)
    assert.equal(result.totalOperations, 3)
    assert.equal(result.matchedCount, 2)
    assert.equal(result.cases.length, 2)

    const postCase = result.cases.find((item) => item.method === 'POST')!
    assert.equal(postCase.url, '{{baseUrl}}/api/app/order-supply')
    assert.ok(postCase.headers.some((h) => h.key === 'Authorization' && h.value === 'Bearer {{accessToken}}'))
    const parsedBody = JSON.parse(postCase.body)
    assert.equal(parsedBody.warehouseId, '00000000-0000-0000-0000-000000000000')
    assert.equal(parsedBody.quantity, 0)
    assert.equal(parsedBody.isUrgent, false)

    const getCase = result.cases.find((item) => item.method === 'GET')!
    assert.equal(getCase.queryParams[0]?.key, 'keyword')
    assert.equal(getCase.queryParams[0]?.enabled, true)
  })
})

describe('parseCurlCommand & buildCurlCommand', () => {
  it('parses cURL and strips hardcoded Bearer token into {{accessToken}}', () => {
    const raw = `curl -X POST "https://localhost:44300/api/app/goods-receipt?draft=true" \\
      -H "Authorization: Bearer super-secret-jwt-123" \\
      -H "Content-Type: application/json" \\
      -d '{"code":"GR-01","qty":5}'`

    const parsed = parseCurlCommand(raw, ['https://localhost:44300'])
    assert.ok(parsed)
    assert.equal(parsed.method, 'POST')
    assert.equal(parsed.url, '{{baseUrl}}/api/app/goods-receipt')
    assert.equal(parsed.queryParams[0]?.key, 'draft')
    assert.equal(parsed.queryParams[0]?.value, 'true')
    const authHeader = parsed.headers.find((h) => h.key === 'Authorization')
    assert.equal(authHeader?.value, 'Bearer {{accessToken}}')
    assert.ok(parsed.body.includes('"code": "GR-01"'))

    const env: ApiEnvironment = {
      id: 'local',
      name: 'Local',
      kind: 'local',
      baseUrl: 'https://localhost:44300',
      swaggerUrl: '',
      loginUrl: '',
      loginMethod: 'POST',
      loginContentType: 'application/json',
      loginBodyTemplate: '',
      tokenPath: 'access_token',
      accessToken: 'real-live-token-xyz',
      variables: [],
    }
    const curlOut = buildCurlCommand(parsed, env, { maskToken: true })
    assert.ok(curlOut.includes('https://localhost:44300/api/app/goods-receipt?draft=true'))
    assert.ok(curlOut.includes('Bearer {{accessToken}}'))
    assert.ok(!curlOut.includes('real-live-token-xyz'))
  })
})

describe('exportPostmanCollectionV21 & importPostmanCollectionV21', () => {
  it('exports valid v2.1 collection with saved response examples and zero leaked tokens, then re-imports cleanly', () => {
    const sampleCase: ApiTestCase = {
      id: 'c1',
      name: 'Create Supply',
      method: 'POST',
      url: 'https://localhost:44300/api/app/order-supply',
      headers: [
        { key: 'Authorization', value: 'Bearer real-secret-token', enabled: true },
        { key: 'Content-Type', value: 'application/json', enabled: true },
      ],
      queryParams: [{ key: 'dryRun', value: 'false', enabled: true }],
      body: JSON.stringify({ code: 'SP-01', password: 'my-secret-password' }),
      source: 'swagger',
      lastRun: {
        executedAt: '2026-12-03T10:00:00.000Z',
        environmentId: 'local',
        environmentName: 'Local',
        method: 'POST',
        resolvedUrl: 'https://localhost:44300/api/app/order-supply?dryRun=false',
        status: 200,
        statusText: 'OK',
        ok: true,
        durationMs: 115,
        responseHeaders: { 'content-type': 'application/json', 'set-cookie': 'session=secret' },
        responseBody: JSON.stringify({ id: 'abc', access_token: 'leaked-token' }),
      },
    }

    const exported = exportPostmanCollectionV21({
      taskKey: 'ERP-3676',
      summary: 'Test API',
      cases: [sampleCase],
      baseUrls: ['https://localhost:44300'],
    })

    const rawText = JSON.stringify(exported)
    assert.equal(exported.info.schema, 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json')
    assert.ok(!rawText.includes('real-secret-token'))
    assert.ok(!rawText.includes('my-secret-password'))
    assert.ok(!rawText.includes('leaked-token'))
    assert.ok(!rawText.includes('session=secret'))
    assert.ok(rawText.includes('Bearer {{accessToken}}'))
    assert.ok(rawText.includes('{{baseUrl}}'))

    const firstItem = exported.item[0] as { response: Array<{ code: number; body: string }> }
    assert.equal(firstItem.response.length, 1)
    assert.equal(firstItem.response[0]?.code, 200)

    const reimported = importPostmanCollectionV21(exported)
    assert.equal(reimported.length, 1)
    assert.equal(reimported[0]?.method, 'POST')
    assert.equal(reimported[0]?.url, '{{baseUrl}}/api/app/order-supply')
    assert.equal(reimported[0]?.queryParams[0]?.key, 'dryRun')
  })
})

describe('extractJsonPath, sanitizeJsonPayload & formatApiTestQaSection', () => {
  it('extracts nested token paths and redacts sensitive fields in QA handoff snippets', () => {
    assert.equal(extractJsonPath({ data: { accessToken: 'tok-123' } }, 'data.accessToken'), 'tok-123')
    assert.equal(extractJsonPath({ access_token: 'abp-jwt' }, ''), 'abp-jwt')

    const redacted = sanitizeJsonPayload(JSON.stringify({ user: 'qa', password: '123', token: 'xyz' }))
    assert.ok(!redacted.includes('123'))
    assert.ok(!redacted.includes('xyz'))

    const lines = formatApiTestQaSection({
      postmanUrl: 'https://go.postman.co/workspace/team/collection/123',
      exportedCollectionPath: '/workspace/.ai/tasks/ERP-3676/api-tests/ERP-3676.postman_collection.json',
      includeSnippets: true,
      cases: [
        {
          name: 'Create Supply',
          method: 'POST',
          url: '{{baseUrl}}/api/app/order-supply',
          lastRun: {
            executedAt: '2026-12-03T10:00:00.000Z',
            environmentId: 'local',
            environmentName: 'Local',
            method: 'POST',
            resolvedUrl: 'https://localhost:44300/api/app/order-supply',
            status: 200,
            statusText: 'OK',
            ok: true,
            durationMs: 115,
            responseHeaders: {},
            responseBody: JSON.stringify({ ok: true, accessToken: 'secret-tok' }),
            requestBodyPreview: JSON.stringify({ code: 'SP-1', password: 'pwd' }),
          },
        },
      ],
    })

    const text = lines.join('\n')
    assert.ok(text.includes('https://go.postman.co/workspace/team/collection/123'))
    assert.ok(text.includes('[PASS] POST /api/app/order-supply → 200 OK · 115ms (Local)'))
    assert.ok(!text.includes('secret-tok'))
    assert.ok(!text.includes('pwd'))
  })
})
