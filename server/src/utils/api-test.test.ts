import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildCurlCommand,
  decodeJwtMeta,
  exportPostmanCollectionV21,
  extractBeRouteHints,
  extractByPaths,
  extractJsonPath,
  extractTemplateVariables,
  formatApiTestQaSection,
  importPostmanCollectionV21,
  parseCurlCommand,
  parseSmartTokenInput,
  parseSwaggerAndMatchDiff,
  resolveRequestVariables,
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

function makeFakeJwt(payload: Record<string, unknown>): string {
  const encode = (obj: unknown) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url')
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}.fake-sig`
}

describe('JWT decoder, fallback path, Smart Paste & variable guard', () => {
  it('decodeJwtMeta decodes empty, opaque, valid, expiring_soon, and expired tokens including Bearer prefix', () => {
    const nowSec = 1_700_000_000
    const nowMs = nowSec * 1000

    assert.equal(decodeJwtMeta('', nowMs).status, 'empty')
    assert.equal(decodeJwtMeta('opaque-non-jwt-string', nowMs).status, 'opaque')

    const validJwt = makeFakeJwt({ sub: 'user-1', iat: nowSec - 60, exp: nowSec + 600 })
    const validMeta = decodeJwtMeta(`Bearer ${validJwt}`, nowMs)
    assert.equal(validMeta.status, 'valid')
    assert.equal(validMeta.sub, 'user-1')
    assert.equal(validMeta.remainingSeconds, 600)

    const soonJwt = makeFakeJwt({ exp: nowSec + 45 })
    const soonMeta = decodeJwtMeta(soonJwt, nowMs)
    assert.equal(soonMeta.status, 'expiring_soon')
    assert.equal(soonMeta.remainingSeconds, 45)

    const expiredJwt = makeFakeJwt({ exp: nowSec - 10 })
    const expiredMeta = decodeJwtMeta(expiredJwt, nowMs)
    assert.equal(expiredMeta.status, 'expired')
    assert.equal(expiredMeta.remainingSeconds, -10)
  })

  it('extractByPaths resolves flat, nested, and comma-separated fallback paths', () => {
    assert.equal(extractByPaths({ accessToken: 'flat-tok' }, 'accessToken, data.accessToken'), 'flat-tok')
    assert.equal(extractByPaths({ data: { accessToken: 'nested-tok' } }, 'accessToken, data.accessToken'), 'nested-tok')
    assert.equal(
      extractByPaths({ result: { refresh_token: 'rt-1' } }, 'refreshToken, result.refresh_token'),
      'rt-1',
    )
    assert.equal(extractByPaths({ other: 'x' }, 'accessToken, data.accessToken'), undefined)
  })

  it('parseSmartTokenInput extracts Bearer, JSON, and double-stringified Redux Persist JSON', () => {
    const jwt = makeFakeJwt({ exp: 2_000_000_000 })
    assert.deepEqual(parseSmartTokenInput(`Bearer ${jwt}`), { accessToken: jwt })

    const directJson = JSON.stringify({ accessToken: jwt, refreshToken: 'rt-abc' })
    assert.deepEqual(parseSmartTokenInput(directJson), { accessToken: jwt, refreshToken: 'rt-abc' })

    const reduxPersist = JSON.stringify({
      auth: JSON.stringify({ accessToken: jwt, refreshToken: 'rt-redux' }),
      _persist: '{"version":1,"rehydrated":true}',
    })
    assert.deepEqual(parseSmartTokenInput(reduxPersist), { accessToken: jwt, refreshToken: 'rt-redux' })
    assert.deepEqual(parseSmartTokenInput('plain-opaque-key'), { raw: 'plain-opaque-key' })
  })

  it('extractTemplateVariables & resolveRequestVariables respect priority and guard missing vars + sensitive Postman export', () => {
    const varsFound = extractTemplateVariables({
      url: '{{baseUrl}}/api/warehouses/{{warehouseId}}',
      headers: { Authorization: 'Bearer {{accessToken}}', 'X-Tenant': '{{tenantId}}' },
      queryParams: { sub: '{{subWarehouseId}}' },
      body: JSON.stringify({ warehouseId: '{{warehouseId}}' }),
    })
    assert.deepEqual(varsFound, ['baseUrl', 'warehouseId', 'accessToken', 'tenantId', 'subWarehouseId'])

    const resolved = resolveRequestVariables(
      {
        url: '{{baseUrl}}/api/warehouses/{{warehouseId}}/{{subWarehouseId}}',
        headers: { Authorization: 'Bearer {{accessToken}}' },
        queryParams: { tenant: '{{tenantId}}' },
        body: '',
      },
      {
        baseUrl: 'https://api.example.com/',
        accessToken: 'sys-tok',
        envVariables: { warehouseId: 'wh-env', tenantId: '' },
        taskVariables: { warehouseId: 'wh-task' },
      },
    )

    assert.equal(resolved.resolved.url, 'https://api.example.com/api/warehouses/wh-task/{{subWarehouseId}}')
    assert.equal(resolved.resolved.headers.Authorization, 'Bearer sys-tok')
    assert.deepEqual(resolved.unresolvedVariables, ['subWarehouseId', 'tenantId'])

    const exported = exportPostmanCollectionV21({
      taskKey: 'ACME-10',
      cases: [
        {
          id: 'c-sens',
          name: 'Auth Call',
          method: 'GET',
          url: '{{baseUrl}}/api/me?token={{refreshToken}}',
          headers: [
            { key: 'Authorization', value: 'Bearer {{accessToken}}', enabled: true },
            { key: 'X-Api-Key', value: 'secret-val', enabled: true },
          ],
          queryParams: [],
          body: '',
          source: 'manual',
        },
      ],
      envVariables: {
        warehouseId: 'wh-1',
        refreshToken: 'real-refresh-secret',
        customSecret: 'super-secret',
      },
    })
    const exportedText = JSON.stringify(exported)
    assert.equal(exportedText.includes('real-refresh-secret'), false)
    assert.equal(exportedText.includes('super-secret'), false)
    const refreshVar = exported.variable.find((v) => v.key === 'refreshToken')
    assert.equal(refreshVar?.value, '')
    const whVar = exported.variable.find((v) => v.key === 'warehouseId')
    assert.equal(whVar?.value, 'wh-1')
  })

  it('redacts form-urlencoded secrets, compound sensitive JSON keys, and sensitive query params in cURL & Postman', () => {
    const formMasked = sanitizeJsonPayload('grant_type=password&username=alex&password=mySecret99&client_secret=cs-888')
    assert.equal(formMasked.includes('mySecret99'), false)
    assert.equal(formMasked.includes('cs-888'), false)
    assert.ok(formMasked.includes('password=[redacted]'))
    assert.ok(formMasked.includes('client_secret=[redacted]'))

    const jsonMasked = sanitizeJsonPayload(
      JSON.stringify({
        newPassword: 'np-1',
        oldPassword: 'op-2',
        authToken: 'at-3',
        secretKey: 'sk-4',
        clientSecret: 'cs-5',
        apiKey: 'ak-6',
        safeField: 'visible',
      }),
    )
    for (const secret of ['np-1', 'op-2', 'at-3', 'sk-4', 'cs-5', 'ak-6']) {
      assert.equal(jsonMasked.includes(secret), false)
    }
    assert.ok(jsonMasked.includes('visible'))

    const sensitiveCase = {
      id: 'c-q',
      name: 'Query Secret',
      method: 'POST' as const,
      url: '{{baseUrl}}/api/login?api_key=raw-inline-key&page=1',
      headers: [{ key: 'Content-Type', value: 'application/x-www-form-urlencoded', enabled: true }],
      queryParams: [{ key: 'token', value: 'raw-param-token', enabled: true }],
      body: 'username=alex&password=raw-form-password',
      source: 'manual' as const,
    }
    const curl = buildCurlCommand(sensitiveCase, null, { maskToken: true })
    assert.equal(curl.includes('raw-inline-key'), false)
    assert.equal(curl.includes('raw-param-token'), false)
    assert.equal(curl.includes('raw-form-password'), false)

    const postman = JSON.stringify(exportPostmanCollectionV21({ taskKey: 'ACME-1042', cases: [sensitiveCase] }))
    assert.equal(postman.includes('raw-inline-key'), false)
    assert.equal(postman.includes('raw-param-token'), false)
    assert.equal(postman.includes('raw-form-password'), false)
  })
})
