import readline from 'node:readline'

export const DEFAULT_DEV_ORCHESTRATOR_URL = 'http://127.0.0.1:3456'
export const MCP_PROTOCOL_VERSION = '2024-11-05'

const FORBIDDEN_INPUT_PATTERN =
  /(?:\bgit\s+push\b[^\n]*\b(?:main|master)\b|(?:^|[\s"'`])--force(?=$|[\s"'`])|(?:^|\s)-f(?=$|\s)|\bgit\s+branch\s+-D\b|\bmerge\s+pr\b|\bgh\s+pr\s+merge\b)/i

export function validateLoopbackBaseUrl(rawUrl: string | undefined): string {
  const candidate = (rawUrl ?? '').trim() || DEFAULT_DEV_ORCHESTRATOR_URL
  let parsed: URL
  try {
    parsed = new URL(candidate)
  } catch {
    throw new Error(`DEV_ORCHESTRATOR_URL không hợp lệ: "${candidate}"`)
  }
  if (parsed.username || parsed.password) {
    throw new Error(
      `DEV_ORCHESTRATOR_URL không được chứa thông tin đăng nhập (username/password): "${candidate}"`,
    )
  }
  const host = parsed.hostname.toLowerCase()
  if (parsed.protocol !== 'http:' || (host !== '127.0.0.1' && host !== 'localhost')) {
    throw new Error(
      `DEV_ORCHESTRATOR_URL chỉ được phép trỏ về loopback http://127.0.0.1 hoặc http://localhost (từ chối: "${candidate}")`,
    )
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`
}

export type McpToolDefinition = {
  name: string
  description: string
  inputSchema: {
    type: 'object'
    properties: Record<string, unknown>
    required?: string[]
    additionalProperties?: boolean
  }
}

export const MCP_TOOL_DEFINITIONS: readonly McpToolDefinition[] = [
  {
    name: 'list_ready_tasks',
    description:
      'Liệt kê danh sách task sẵn sàng (đạt chuẩn DoR và Agent Mode) từ Google Workspace Bridge hoặc workspace hiện tại.',
    inputSchema: {
      type: 'object',
      properties: {
        refresh: { type: 'boolean', description: 'Bỏ qua cache 60s để đọc mới từ PO/PM Hub.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_task_context',
    description:
      'Đọc ngữ cảnh an toàn của task (spec.md, dor-status.json, handover.md, related-context.md, repo-runtime.json — đã lọc secret).',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Mã task (ví dụ ACME-001).' },
      },
      required: ['taskId'],
      additionalProperties: false,
    },
  },
  {
    name: 'prepare_worktree',
    description:
      'Tạo git worktree cô lập bên ngoài thư mục repo chính (chỉ cho phép khi đạt DoR 4/4), kèm runtimeHints cô lập PORT=0 & DEMO_MODE.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: 'Mã task (ví dụ ACME-001).' },
        repoId: { type: 'string', description: 'ID repository mục tiêu (tùy chọn).' },
        title: { type: 'string', description: 'Tiêu đề task để sinh slug nhánh feat/<taskId>-<slug>.' },
        baseRef: { type: 'string', description: 'Nhánh gốc mong muốn (mặc định staging).' },
      },
      required: ['taskId'],
      additionalProperties: false,
    },
  },
  {
    name: 'report_task_result',
    description:
      'Gửi báo cáo thực thi đã kiểm chứng (commitSha, tests, zeroLeak, verificationStatus) qua Cloud Sanitizer để ghi nhận hoặc đồng bộ Google Sheets.',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        commitSha: { type: 'string' },
        prUrl: { type: 'string' },
        testsPassed: { type: 'integer', minimum: 0 },
        testsTotal: { type: 'integer', minimum: 0 },
        zeroLeakPassed: { type: 'boolean' },
        verificationStatus: { type: 'string', enum: ['PASS', 'PARTIAL', 'BLOCKED'] },
        summary: { type: 'string' },
        status: { type: 'string' },
        branchPrTag: { type: 'string' },
        syncToCloud: { type: 'boolean' },
      },
      required: ['taskId', 'commitSha', 'testsPassed', 'testsTotal', 'zeroLeakPassed', 'verificationStatus'],
      additionalProperties: false,
    },
  },
  {
    name: 'search_dev_notes',
    description:
      'Tìm kiếm Playbook & Dev Notes an toàn (backend đã lọc bỏ 100% ghi chú nhạy cảm / có cảnh báo secret).',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Từ khóa tìm kiếm (rỗng để lấy danh sách an toàn mới nhất).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'save_lesson_learned',
    description:
      'Đề xuất bài học vào hàng đợi pendingLessons chờ người dùng bấm 1-Click duyệt (yêu cầu PASS 4 cổng & Zero-Leak).',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        title: { type: 'string' },
        body: { type: 'string' },
        tags: { type: 'array', items: { type: 'string' } },
        verificationStatus: { type: 'string', enum: ['PASS', 'PARTIAL', 'BLOCKED'] },
        testsPassed: { type: 'integer', minimum: 0 },
        testsTotal: { type: 'integer', minimum: 0 },
        zeroLeakPassed: { type: 'boolean' },
        buildPassed: { type: 'boolean' },
        desktopBuildPassed: { type: 'boolean' },
        commitSha: { type: 'string' },
      },
      required: [
        'taskId',
        'title',
        'body',
        'verificationStatus',
        'testsPassed',
        'testsTotal',
        'zeroLeakPassed',
        'commitSha',
      ],
      additionalProperties: false,
    },
  },
] as const

type JsonRpcRequest = {
  jsonrpc?: string
  id?: string | number | null
  method?: string
  params?: Record<string, unknown>
}

export type McpServerDeps = {
  baseUrl?: string
  fetchFn?: typeof fetch
}

function assertSafeArguments(args: Record<string, unknown>): void {
  const serialized = JSON.stringify(args)
  if (FORBIDDEN_INPUT_PATTERN.test(serialized)) {
    throw new Error(
      'FORBIDDEN_AUTONOMOUS_ACTION: Tham số chứa thao tác Git bị cấm (push main, --force, merge PR, git branch -D).',
    )
  }
}

async function callOrchestratorApi(
  baseUrl: string,
  fetchFn: typeof fetch,
  endpointPath: string,
  init?: RequestInit,
): Promise<unknown> {
  const res = await fetchFn(`${baseUrl}${endpointPath}`, {
    ...init,
    redirect: 'error',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    signal: AbortSignal.timeout(30_000),
  })
  const text = await res.text()
  let parsed: unknown = null
  try {
    parsed = text ? (JSON.parse(text) as unknown) : null
  } catch {
    parsed = text
  }
  if (!res.ok) {
    const msg =
      parsed && typeof parsed === 'object' && 'error' in parsed && typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : `HTTP ${res.status}`
    throw new Error(msg)
  }
  return parsed
}

export class LocalMcpStdioHandler {
  private readonly baseUrl: string
  private readonly fetchFn: typeof fetch

  constructor(deps: McpServerDeps = {}) {
    this.baseUrl = validateLoopbackBaseUrl(deps.baseUrl ?? process.env.DEV_ORCHESTRATOR_URL)
    this.fetchFn = deps.fetchFn ?? globalThis.fetch
  }

  getBaseUrl(): string {
    return this.baseUrl
  }

  private async invokeTool(name: string, rawArgs: unknown): Promise<unknown> {
    const args =
      rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
        ? (rawArgs as Record<string, unknown>)
        : {}
    assertSafeArguments(args)

    switch (name) {
      case 'list_ready_tasks': {
        const refresh = args.refresh === true ? '?refresh=1' : ''
        return callOrchestratorApi(this.baseUrl, this.fetchFn, `/api/mcp/tasks/ready${refresh}`)
      }
      case 'get_task_context': {
        const taskId = String(args.taskId ?? '').trim()
        if (!taskId) throw new Error('Thiếu taskId')
        return callOrchestratorApi(
          this.baseUrl,
          this.fetchFn,
          `/api/mcp/tasks/${encodeURIComponent(taskId)}/context`,
        )
      }
      case 'prepare_worktree': {
        return callOrchestratorApi(this.baseUrl, this.fetchFn, '/api/mcp/worktrees/prepare', {
          method: 'POST',
          body: JSON.stringify(args),
        })
      }
      case 'report_task_result': {
        const taskId = String(args.taskId ?? '').trim()
        if (!taskId) throw new Error('Thiếu taskId')
        return callOrchestratorApi(
          this.baseUrl,
          this.fetchFn,
          `/api/mcp/tasks/${encodeURIComponent(taskId)}/report`,
          {
            method: 'POST',
            body: JSON.stringify(args),
          },
        )
      }
      case 'search_dev_notes': {
        const q = typeof args.query === 'string' ? args.query : ''
        return callOrchestratorApi(
          this.baseUrl,
          this.fetchFn,
          `/api/mcp/notes/search?q=${encodeURIComponent(q)}`,
        )
      }
      case 'save_lesson_learned': {
        return callOrchestratorApi(this.baseUrl, this.fetchFn, '/api/mcp/lessons/propose', {
          method: 'POST',
          body: JSON.stringify(args),
        })
      }
      default:
        throw new Error(`Unknown MCP tool: ${name}`)
    }
  }

  async handleMessage(raw: JsonRpcRequest): Promise<Record<string, unknown> | null> {
    if (!raw || typeof raw !== 'object' || typeof raw.method !== 'string') {
      return {
        jsonrpc: '2.0',
        id: raw?.id ?? null,
        error: { code: -32600, message: 'Invalid Request' },
      }
    }

    // Notifications without id do not expect a JSON-RPC response
    if (raw.id === undefined) {
      return null
    }

    const id = raw.id
    try {
      switch (raw.method) {
        case 'initialize':
          return {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: MCP_PROTOCOL_VERSION,
              capabilities: {
                tools: { listChanged: false },
              },
              serverInfo: {
                name: 'dev-orchestrator-mcp',
                version: '1.5.0',
              },
            },
          }
        case 'ping':
          return { jsonrpc: '2.0', id, result: {} }
        case 'tools/list':
          return {
            jsonrpc: '2.0',
            id,
            result: {
              tools: MCP_TOOL_DEFINITIONS,
            },
          }
        case 'tools/call': {
          const params = (raw.params ?? {}) as { name?: unknown; arguments?: unknown }
          const toolName = typeof params.name === 'string' ? params.name : ''
          try {
            const payload = await this.invokeTool(toolName, params.arguments)
            return {
              jsonrpc: '2.0',
              id,
              result: {
                content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
                structuredContent: payload,
                isError: false,
              },
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err)
            return {
              jsonrpc: '2.0',
              id,
              result: {
                content: [{ type: 'text', text: msg }],
                isError: true,
              },
            }
          }
        }
        default:
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `Method not found: ${raw.method}` },
          }
      }
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        error: {
          code: -32603,
          message: err instanceof Error ? err.message : String(err),
        },
      }
    }
  }
}

export function startStdioMcpServer(deps: McpServerDeps = {}): void {
  const handler = new LocalMcpStdioHandler(deps)
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  })

  rl.on('line', (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    let parsed: JsonRpcRequest
    try {
      parsed = JSON.parse(trimmed) as JsonRpcRequest
    } catch {
      process.stdout.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error' },
        })}\n`,
      )
      return
    }
    void handler.handleMessage(parsed).then((reply) => {
      if (reply) {
        process.stdout.write(`${JSON.stringify(reply)}\n`)
      }
    })
  })
}

const isCliEntry =
  typeof require !== 'undefined' &&
  typeof module !== 'undefined' &&
  require.main === module

if (isCliEntry) {
  startStdioMcpServer()
}
