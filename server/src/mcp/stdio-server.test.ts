import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  LocalMcpStdioHandler,
  MCP_PROTOCOL_VERSION,
  MCP_TOOL_DEFINITIONS,
  validateLoopbackBaseUrl,
} from './stdio-server'

describe('dev-orchestrator-mcp stdio-server (DO-029 / DO-033)', () => {
  it('chỉ cho phép loopback http://127.0.0.1 hoặc http://localhost trong DEV_ORCHESTRATOR_URL', () => {
    assert.equal(validateLoopbackBaseUrl(undefined), 'http://127.0.0.1:3456')
    assert.equal(validateLoopbackBaseUrl('http://127.0.0.1:4100/'), 'http://127.0.0.1:4100')
    assert.equal(validateLoopbackBaseUrl('http://localhost:3456'), 'http://localhost:3456')

    assert.throws(() => validateLoopbackBaseUrl('https://evil.example.com'), /loopback/i)
    assert.throws(() => validateLoopbackBaseUrl('http://0.0.0.0:3456'), /loopback/i)
    assert.throws(() => validateLoopbackBaseUrl('http://192.168.1.50:3456'), /loopback/i)
    assert.throws(() => validateLoopbackBaseUrl('http://127.0.0.1.evil.com:3456'), /loopback/i)
    assert.throws(() => validateLoopbackBaseUrl('http://user:pass@127.0.0.1:3456'), /username\/password/i)
    assert.throws(() => validateLoopbackBaseUrl('https://127.0.0.1:3456'), /loopback/i)
  })

  it('xử lý handshake initialize, trả đúng 6 tools ở tools/list và gọi tools/call qua loopback HTTP', async () => {
    const calls: Array<{ url: string; method: string; redirect?: string; body?: string }> = []
    const handler = new LocalMcpStdioHandler({
      baseUrl: 'http://127.0.0.1:3456',
      fetchFn: async (input, init) => {
        const url = String(input)
        calls.push({
          url,
          method: (init?.method ?? 'GET').toUpperCase(),
          redirect: init?.redirect,
          body: typeof init?.body === 'string' ? init.body : undefined,
        })
        if (url.includes('/api/mcp/tasks/ready')) {
          return new Response(JSON.stringify({ totalCount: 1, tasks: [{ taskId: 'ACME-001' }] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      },
    })

    const initRes = (await handler.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'test', version: '1.0' } },
    })) as { result: { protocolVersion: string; serverInfo: { name: string } } }
    assert.equal(initRes.result.protocolVersion, MCP_PROTOCOL_VERSION)
    assert.equal(initRes.result.serverInfo.name, 'dev-orchestrator-mcp')

    const listRes = (await handler.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/list',
    })) as { result: { tools: Array<{ name: string }> } }
    assert.equal(listRes.result.tools.length, 6)
    assert.deepEqual(
      listRes.result.tools.map((t) => t.name),
      [
        'list_ready_tasks',
        'get_task_context',
        'prepare_worktree',
        'report_task_result',
        'search_dev_notes',
        'save_lesson_learned',
      ],
    )
    assert.equal(MCP_TOOL_DEFINITIONS.length, 6)

    const callRes = (await handler.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'list_ready_tasks', arguments: { refresh: true } },
    })) as { result: { isError: boolean; structuredContent: { totalCount: number } } }
    assert.equal(callRes.result.isError, false)
    assert.equal(callRes.result.structuredContent.totalCount, 1)
    assert.equal(calls[0]?.url, 'http://127.0.0.1:3456/api/mcp/tasks/ready?refresh=1')
    assert.equal(calls[0]?.redirect, 'error')

    for (const badSummary of ['git push --force', 'git push origin main --force', '--force']) {
      const forceRes = (await handler.handleMessage({
        jsonrpc: '2.0',
        id: 40,
        method: 'tools/call',
        params: {
          name: 'report_task_result',
          arguments: {
            taskId: 'ACME-001',
            commitSha: 'abcdef1',
            testsPassed: 10,
            testsTotal: 10,
            zeroLeakPassed: true,
            verificationStatus: 'PASS',
            summary: badSummary,
          },
        },
      })) as { result: { isError: boolean; content: Array<{ text: string }> } }
      assert.equal(forceRes.result.isError, true)
      assert.match(forceRes.result.content[0]!.text, /FORBIDDEN_AUTONOMOUS_ACTION/)
    }

    // Chặn hành vi tự động bị cấm (DO-033)
    const forbiddenRes = (await handler.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'report_task_result',
        arguments: {
          taskId: 'ACME-001',
          commitSha: 'abcdef1',
          testsPassed: 10,
          testsTotal: 10,
          zeroLeakPassed: true,
          verificationStatus: 'PASS',
          summary: 'Ran git push origin main --force',
        },
      },
    })) as { result: { isError: boolean; content: Array<{ text: string }> } }
    assert.equal(forbiddenRes.result.isError, true)
    assert.match(forbiddenRes.result.content[0]!.text, /FORBIDDEN_AUTONOMOUS_ACTION/)
  })
})
