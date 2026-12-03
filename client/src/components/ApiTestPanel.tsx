import {
  AlertTriangle,
  Check,
  CloudUpload,
  Copy,
  Download,
  ExternalLink,
  FileJson,
  KeyRound,
  Link2,
  Loader2,
  Play,
  Plus,
  Radar,
  Save,
  Settings2,
  Terminal,
  Trash2,
  Upload,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  discoverTaskSwagger,
  errorText,
  executeApiTest,
  exportTaskPostman,
  fetchApiEnvironmentToken,
  getApiEnvironments,
  getTaskApiSuite,
  importCurlToTask,
  importPostmanToTask,
  saveApiEnvironments,
  saveTaskApiSuite,
  syncTaskPostmanCloud,
} from '../api/client'
import type { ApiEnvironment, ApiTestCase, HttpMethod, KeyValueEntry, TaskApiSuite } from '../types'
import { buildCurlCommand, isWriteMethod } from '../../../server/src/utils/api-test'
import { ConfirmModal } from './ConfirmModal'
import { StatusBadge } from './StatusBadge'

type Props = {
  taskKey: string
  folderKey: string
  summary: string
  preferredEnvKind?: 'local' | 'staging' | null
  onNotify: (message: string, tone: 'ok' | 'err') => void
  onCopy: (text: string) => void
}

const METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']

function methodBadgeTone(method: HttpMethod): 'info' | 'success' | 'warning' | 'danger' | 'neutral' {
  if (method === 'GET') return 'info'
  if (method === 'POST') return 'success'
  if (method === 'PUT' || method === 'PATCH') return 'warning'
  return 'danger'
}

function createEmptyCase(): ApiTestCase {
  return {
    id: `manual-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
    name: 'Endpoint mới',
    method: 'GET',
    url: '{{baseUrl}}/api/',
    headers: [
      { key: 'Authorization', value: 'Bearer {{accessToken}}', enabled: true },
      { key: 'Accept', value: 'application/json', enabled: true },
    ],
    queryParams: [],
    body: '',
    source: 'manual',
    lastRun: null,
  }
}

function downloadJsonFile(filename: string, data: unknown) {
  const blob = new Blob([`${JSON.stringify(data, null, 2)}\n`], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

export function ApiTestPanel({ taskKey, folderKey, summary, preferredEnvKind = null, onNotify, onCopy }: Props) {
  const [environments, setEnvironments] = useState<ApiEnvironment[]>([])
  const [postmanSyncConfigured, setPostmanSyncConfigured] = useState(false)
  const [activeEnvId, setActiveEnvId] = useState('local')
  const [suite, setSuite] = useState<TaskApiSuite | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  const [reqTab, setReqTab] = useState<'params' | 'headers' | 'body'>('body')
  const [resTab, setResTab] = useState<'body' | 'headers'>('body')

  const [envDrawerOpen, setEnvDrawerOpen] = useState(false)
  const [envSaving, setEnvSaving] = useState(false)
  const [tokenBusy, setTokenBusy] = useState(false)

  const [discoverBusy, setDiscoverBusy] = useState(false)
  const [browseOpen, setBrowseOpen] = useState(false)
  const [browseSearch, setBrowseSearch] = useState('')
  const [browseCandidates, setBrowseCandidates] = useState<ApiTestCase[]>([])
  const [browseBusy, setBrowseBusy] = useState(false)

  const [curlModalOpen, setCurlModalOpen] = useState(false)
  const [curlInput, setCurlInput] = useState('')
  const [curlBusy, setCurlBusy] = useState(false)

  const [postmanLinkDraft, setPostmanLinkDraft] = useState('')
  const [savingSuite, setSavingSuite] = useState(false)
  const [executing, setExecuting] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [syncingPostman, setSyncingPostman] = useState(false)
  const [pendingDeleteCase, setPendingDeleteCase] = useState<ApiTestCase | null>(null)
  const [lastExportData, setLastExportData] = useState<{ filename: string; collection: unknown } | null>(null)

  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const loadAll = useCallback(async () => {
    setLoading(true)
    try {
      const [envRes, suiteRes] = await Promise.all([getApiEnvironments(), getTaskApiSuite(taskKey)])
      setEnvironments(envRes.environments)
      setPostmanSyncConfigured(envRes.postmanSyncConfigured)
      setActiveEnvId((current) => {
        if (preferredEnvKind) {
          const preferred = envRes.environments.find((item) => item.kind === preferredEnvKind)
          if (preferred) return preferred.id
        }
        return envRes.environments.some((item) => item.id === current)
          ? current
          : (envRes.environments[0]?.id ?? 'local')
      })
      setSuite(suiteRes)
      setPostmanLinkDraft(suiteRes.postmanUrl)
      setSelectedId((current) => {
        if (current && suiteRes.cases.some((item) => item.id === current)) return current
        return suiteRes.cases[0]?.id ?? null
      })
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setLoading(false)
    }
  }, [taskKey, onNotify])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  useEffect(() => {
    if (!preferredEnvKind || environments.length === 0) return
    const match = environments.find((env) => env.kind === preferredEnvKind)
    if (match) setActiveEnvId(match.id)
  }, [preferredEnvKind, environments])

  const activeEnv = useMemo(
    () => environments.find((env) => env.id === activeEnvId) ?? environments[0] ?? null,
    [environments, activeEnvId],
  )

  const cases = suite?.cases ?? []
  const activeCase = useMemo(
    () => cases.find((item) => item.id === selectedId) ?? cases[0] ?? null,
    [cases, selectedId],
  )

  const stagingWriteWarning = Boolean(activeEnv?.kind === 'staging' && activeCase && isWriteMethod(activeCase.method))

  function updateLocalCase(caseId: string, patch: Partial<ApiTestCase>) {
    setSuite((current) => {
      if (!current) return current
      return {
        ...current,
        cases: current.cases.map((item) => (item.id === caseId ? { ...item, ...patch } : item)),
      }
    })
  }

  function updateActiveEnv(patch: Partial<ApiEnvironment>) {
    if (!activeEnv) return
    setEnvironments((current) => current.map((env) => (env.id === activeEnv.id ? { ...env, ...patch } : env)))
  }

  async function persistSuite(nextCases?: ApiTestCase[], nextPostmanUrl?: string, silent = false) {
    setSavingSuite(true)
    try {
      const saved = await saveTaskApiSuite(taskKey, {
        cases: nextCases ?? suite?.cases ?? [],
        postmanUrl: nextPostmanUrl ?? postmanLinkDraft,
      })
      setSuite(saved)
      setPostmanLinkDraft(saved.postmanUrl)
      if (!silent) onNotify('Đã lưu bộ API test của task', 'ok')
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setSavingSuite(false)
    }
  }

  async function handleSaveEnvironments() {
    setEnvSaving(true)
    try {
      const saved = await saveApiEnvironments(environments)
      setEnvironments(saved.environments)
      onNotify('Đã lưu cấu hình Environment (local)', 'ok')
      setEnvDrawerOpen(false)
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setEnvSaving(false)
    }
  }

  async function handleFetchToken() {
    if (!activeEnv) return
    setTokenBusy(true)
    try {
      await saveApiEnvironments(environments)
      const res = await fetchApiEnvironmentToken(activeEnv.id)
      setEnvironments((current) =>
        current.map((env) => (env.id === res.environment.id ? res.environment : env)),
      )
      onNotify(`Đã nạp token cho ${res.environment.name} (${res.tokenPreview} · ${res.durationMs}ms)`, 'ok')
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setTokenBusy(false)
    }
  }

  async function handleDiscoverFromDiff() {
    if (!activeEnv) return
    setDiscoverBusy(true)
    try {
      const res = await discoverTaskSwagger(taskKey, { envId: activeEnv.id, includeAll: false, mergeIntoSuite: true })
      setSuite(res.suite)
      if (res.discovery.cases.length > 0) {
        setSelectedId(res.discovery.cases[0]!.id)
        onNotify(
          `Khớp ${res.discovery.matchedCount}/${res.discovery.totalOperations} API từ Swagger theo git diff (${res.changedFileCount} file)`,
          'ok',
        )
      } else {
        onNotify(
          `Không khớp endpoint nào từ ${res.changedFileCount} file git diff (Swagger có ${res.discovery.totalOperations} API). Bạn có thể bấm "Duyệt Swagger" để chọn tay.`,
          'err',
        )
      }
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setDiscoverBusy(false)
    }
  }

  async function handleBrowseSwagger(searchText = browseSearch) {
    if (!activeEnv) return
    setBrowseBusy(true)
    try {
      const res = await discoverTaskSwagger(taskKey, {
        envId: activeEnv.id,
        includeAll: true,
        search: searchText,
        mergeIntoSuite: false,
      })
      setBrowseCandidates(res.discovery.cases)
      setBrowseOpen(true)
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setBrowseBusy(false)
    }
  }

  async function addCandidateToSuite(candidate: ApiTestCase) {
    const existing = suite?.cases ?? []
    if (existing.some((item) => item.id === candidate.id)) {
      setSelectedId(candidate.id)
      onNotify('Endpoint này đã có trong danh sách', 'ok')
      return
    }
    const nextCases = [...existing, candidate]
    await persistSuite(nextCases, undefined, true)
    setSelectedId(candidate.id)
    onNotify(`Đã thêm ${candidate.method} ${candidate.name}`, 'ok')
  }

  async function handleAddManual() {
    const item = createEmptyCase()
    const nextCases = [...cases, item]
    await persistSuite(nextCases, undefined, true)
    setSelectedId(item.id)
    setReqTab('body')
  }

  async function handleImportCurl() {
    if (!curlInput.trim()) return
    setCurlBusy(true)
    try {
      const res = await importCurlToTask(taskKey, curlInput)
      setSuite(res.suite)
      setSelectedId(res.added.id)
      setCurlInput('')
      setCurlModalOpen(false)
      onNotify(`Đã import từ cURL: ${res.added.method} ${res.added.name}`, 'ok')
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setCurlBusy(false)
    }
  }

  async function handleImportPostmanFile(file: File) {
    try {
      const text = await file.text()
      const parsed = JSON.parse(text) as unknown
      const res = await importPostmanToTask(taskKey, parsed)
      setSuite(res.suite)
      setSelectedId(res.suite.cases[res.suite.cases.length - 1]?.id ?? null)
      onNotify(`Đã import ${res.importedCount} request từ ${file.name}`, 'ok')
    } catch (error) {
      onNotify(`Lỗi đọc file Postman: ${errorText(error)}`, 'err')
    }
  }

  async function handleExecute() {
    if (!activeCase || !activeEnv) return
    setExecuting(true)
    try {
      // Save any local edits before executing so suite stays in sync
      await saveTaskApiSuite(taskKey, { cases, postmanUrl: postmanLinkDraft })
      const res = await executeApiTest({
        taskKey,
        caseId: activeCase.id,
        environmentId: activeEnv.id,
        method: activeCase.method,
        url: activeCase.url,
        headers: activeCase.headers,
        queryParams: activeCase.queryParams,
        body: activeCase.body,
      })
      if (res.suite) {
        setSuite(res.suite)
      } else {
        updateLocalCase(activeCase.id, { lastRun: res.run })
      }
      if (res.run.error) {
        onNotify(`Lỗi kết nối: ${res.run.error}`, 'err')
      } else {
        onNotify(
          `${activeCase.method} → HTTP ${res.run.status} ${res.run.statusText} (${res.run.durationMs}ms)`,
          res.run.ok ? 'ok' : 'err',
        )
      }
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setExecuting(false)
    }
  }

  async function handleExportPostman(triggerDownload = false) {
    setExporting(true)
    try {
      await saveTaskApiSuite(taskKey, { cases, postmanUrl: postmanLinkDraft })
      const res = await exportTaskPostman(taskKey, { folderKey, summary })
      setSuite(res.suite)
      setLastExportData({ filename: res.filename, collection: res.collection })
      if (triggerDownload) {
        downloadJsonFile(res.filename, res.collection)
      }
      onNotify(`Đã xuất Postman v2.1 → ${res.filename}`, 'ok')
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setExporting(false)
    }
  }

  async function handleSyncPostmanCloud() {
    setSyncingPostman(true)
    try {
      await saveTaskApiSuite(taskKey, { cases, postmanUrl: postmanLinkDraft })
      const res = await syncTaskPostmanCloud(taskKey, { summary })
      setSuite(res.suite)
      setPostmanLinkDraft(res.postmanUrl)
      onNotify('Đã đồng bộ lên Postman Workspace & gắn link vào task', 'ok')
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setSyncingPostman(false)
    }
  }

  async function confirmDeleteCase(target: ApiTestCase) {
    const nextCases = cases.filter((item) => item.id !== target.id)
    await persistSuite(nextCases, undefined, true)
    setPendingDeleteCase(null)
    setSelectedId(nextCases[0]?.id ?? null)
    onNotify(`Đã xóa endpoint "${target.name}"`, 'ok')
  }

  function updateKvList(
    field: 'headers' | 'queryParams',
    index: number,
    patch: Partial<KeyValueEntry>,
  ) {
    if (!activeCase) return
    const list = activeCase[field].map((row, i) => (i === index ? { ...row, ...patch } : row))
    updateLocalCase(activeCase.id, { [field]: list })
  }

  function addKvRow(field: 'headers' | 'queryParams') {
    if (!activeCase) return
    updateLocalCase(activeCase.id, {
      [field]: [...activeCase[field], { key: '', value: '', enabled: true }],
    })
  }

  function removeKvRow(field: 'headers' | 'queryParams', index: number) {
    if (!activeCase) return
    updateLocalCase(activeCase.id, {
      [field]: activeCase[field].filter((_, i) => i !== index),
    })
  }

  function formatJsonBody() {
    if (!activeCase || !activeCase.body.trim()) return
    try {
      const formatted = JSON.stringify(JSON.parse(activeCase.body), null, 2)
      updateLocalCase(activeCase.id, { body: formatted })
    } catch {
      onNotify('JSON Body chưa đúng cú pháp để format', 'err')
    }
  }

  const passedCount = cases.filter((c) => c.lastRun?.ok).length

  return (
    <div className="pane">
      <div className="pane-body space-y-3 p-4">
        {/* Top Environment & Discovery Controls */}
        <section className="panel space-y-2.5 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="section-title flex items-center gap-2">
                <FileJson size={17} strokeWidth={1.5} className="text-[#52525B]" />
                API Test & Postman
              </h2>
              <select
                value={activeEnv?.id ?? ''}
                onChange={(event) => setActiveEnvId(event.target.value)}
                className="field !w-auto !py-1 text-xs font-medium"
                title="Chọn môi trường chạy API"
              >
                {environments.map((env) => (
                  <option key={env.id} value={env.id}>
                    {env.name} {env.baseUrl ? `(${env.baseUrl})` : '(chưa cấu hình URL)'}
                  </option>
                ))}
              </select>
              <StatusBadge
                tier="neutral"
                tone={activeEnv?.accessToken ? 'success' : 'neutral'}
                dot={true}
              >
                {activeEnv?.accessToken ? 'Token sẵn sàng' : 'Chưa có token'}
              </StatusBadge>
              {cases.length > 0 ? (
                <StatusBadge tier="neutral" tone={passedCount === cases.length ? 'success' : 'info'} dot={false}>
                  {passedCount}/{cases.length} pass
                </StatusBadge>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={tokenBusy || !activeEnv}
                onClick={() => void handleFetchToken()}
                className="btn btn-xs btn-soft"
                title="Gọi endpoint đăng nhập của môi trường để tự nạp {{accessToken}}"
              >
                {tokenBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <KeyRound size={13} strokeWidth={1.5} />}
                <span>Lấy Token nhanh</span>
              </button>
              <button
                type="button"
                onClick={() => setEnvDrawerOpen((open) => !open)}
                className="btn btn-xs"
                title="Chỉnh sửa URL, Swagger, và tài khoản đăng nhập cho Local / Staging"
              >
                <Settings2 size={13} strokeWidth={1.5} />
                <span>Cấu hình Env</span>
              </button>
            </div>
          </div>

          {envDrawerOpen && activeEnv ? (
            <div className="inset space-y-2.5 p-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#18181B]">
                  Cấu hình {activeEnv.name} (lưu local tại data/api-environments.json — không push Git)
                </span>
                <button type="button" onClick={() => setEnvDrawerOpen(false)} className="icon-btn icon-btn-sm">
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="grid gap-2 md:grid-cols-2">
                <label className="label">
                  Base URL (<code>{'{{baseUrl}}'}</code>)
                  <input
                    value={activeEnv.baseUrl}
                    onChange={(event) => updateActiveEnv({ baseUrl: event.target.value })}
                    placeholder="https://localhost:44300"
                    className="field mt-1 font-mono text-xs"
                  />
                </label>
                <label className="label">
                  Swagger JSON URL
                  <input
                    value={activeEnv.swaggerUrl}
                    onChange={(event) => updateActiveEnv({ swaggerUrl: event.target.value })}
                    placeholder="https://localhost:44300/swagger/v1/swagger.json"
                    className="field mt-1 font-mono text-xs"
                  />
                </label>
                <label className="label">
                  Login / Token URL
                  <input
                    value={activeEnv.loginUrl}
                    onChange={(event) => updateActiveEnv({ loginUrl: event.target.value })}
                    placeholder="https://localhost:44300/connect/token"
                    className="field mt-1 font-mono text-xs"
                  />
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <label className="label">
                    Content-Type
                    <select
                      value={activeEnv.loginContentType}
                      onChange={(event) =>
                        updateActiveEnv({
                          loginContentType: event.target.value as ApiEnvironment['loginContentType'],
                        })
                      }
                      className="field mt-1 text-xs"
                    >
                      <option value="application/x-www-form-urlencoded">form-urlencoded</option>
                      <option value="application/json">application/json</option>
                    </select>
                  </label>
                  <label className="label">
                    Trường JSON lấy Token
                    <input
                      value={activeEnv.tokenPath}
                      onChange={(event) => updateActiveEnv({ tokenPath: event.target.value })}
                      placeholder="access_token"
                      className="field mt-1 font-mono text-xs"
                    />
                  </label>
                </div>
              </div>
              <label className="label">
                Body đăng nhập (JSON hoặc form urlencoded)
                <textarea
                  value={activeEnv.loginBodyTemplate}
                  onChange={(event) => updateActiveEnv({ loginBodyTemplate: event.target.value })}
                  rows={2}
                  className="field mt-1 font-mono text-xs"
                />
              </label>
              <label className="label">
                Access Token thủ công (<code>{'{{accessToken}}'}</code> — tự điền khi bấm Lấy Token nhanh)
                <input
                  type="password"
                  value={activeEnv.accessToken}
                  onChange={(event) => updateActiveEnv({ accessToken: event.target.value })}
                  placeholder="Dán JWT Bearer token hoặc bấm Lấy Token nhanh"
                  className="field mt-1 font-mono text-xs"
                />
              </label>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setEnvDrawerOpen(false)} className="btn btn-xs">
                  Đóng
                </button>
                <button
                  type="button"
                  disabled={envSaving}
                  onClick={() => void handleSaveEnvironments()}
                  className="btn btn-xs btn-primary"
                >
                  {envSaving ? 'Đang lưu...' : 'Lưu Environment'}
                </button>
              </div>
            </div>
          ) : null}

          {/* Discovery & Import Action Row */}
          <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--line)] pt-2.5">
            <button
              type="button"
              disabled={discoverBusy || !activeEnv}
              onClick={() => void handleDiscoverFromDiff()}
              className="btn btn-xs btn-primary"
              title="Đọc swagger.json và tự lọc đúng API theo file BE trong git diff của task này"
            >
              {discoverBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Radar size={13} strokeWidth={1.5} />}
              <span>Quét Swagger theo Git Diff</span>
            </button>
            <button
              type="button"
              disabled={browseBusy || !activeEnv}
              onClick={() => void handleBrowseSwagger()}
              className="btn btn-xs"
            >
              {browseBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
              <span>Duyệt toàn bộ Swagger</span>
            </button>
            <button type="button" onClick={() => void handleAddManual()} className="btn btn-xs">
              <Plus size={13} strokeWidth={1.5} />
              <span>Thêm thủ công</span>
            </button>
            <button type="button" onClick={() => setCurlModalOpen(true)} className="btn btn-xs">
              <Terminal size={13} strokeWidth={1.5} />
              <span>Dán cURL</span>
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="btn btn-xs"
            >
              <Upload size={13} strokeWidth={1.5} />
              <span>Import Postman</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0]
                if (file) void handleImportPostmanFile(file)
                event.target.value = ''
              }}
            />
          </div>

          {browseOpen ? (
            <div className="inset space-y-2 p-2.5">
              <div className="flex items-center gap-2">
                <input
                  value={browseSearch}
                  onChange={(event) => setBrowseSearch(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void handleBrowseSwagger(browseSearch)
                  }}
                  placeholder="Lọc đường dẫn / tag Swagger (vd: goods-receipt, spare-stone...)"
                  className="field text-xs"
                />
                <button
                  type="button"
                  disabled={browseBusy}
                  onClick={() => void handleBrowseSwagger(browseSearch)}
                  className="btn btn-xs btn-soft shrink-0"
                >
                  Tìm
                </button>
                <button type="button" onClick={() => setBrowseOpen(false)} className="icon-btn icon-btn-sm">
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
              <div className="max-h-48 space-y-1 overflow-auto">
                {browseCandidates.length === 0 ? (
                  <p className="meta">Không tìm thấy endpoint khớp từ khóa.</p>
                ) : (
                  browseCandidates.slice(0, 60).map((item) => {
                    const exists = cases.some((c) => c.id === item.id)
                    return (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-2 rounded-lg bg-white px-2.5 py-1.5 text-xs"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <StatusBadge tier="neutral" tone={methodBadgeTone(item.method)} dot={false}>
                            {item.method}
                          </StatusBadge>
                          <span className="truncate font-mono text-[11.5px] text-[#18181B]" title={item.url}>
                            {item.url.replace(/^\{\{baseUrl\}\}/, '')}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => void addCandidateToSuite(item)}
                          className="btn btn-xs shrink-0"
                        >
                          {exists ? <Check className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
                          <span>{exists ? 'Đã có' : 'Thêm'}</span>
                        </button>
                      </div>
                    )
                  })
                )}
              </div>
            </div>
          ) : null}
        </section>

        {/* Postman Bridge Strip */}
        <section className="panel space-y-2 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex min-w-[240px] flex-1 items-center gap-1.5">
              <Link2 size={15} strokeWidth={1.5} className="shrink-0 text-[#52525B]" />
              <input
                value={postmanLinkDraft}
                onChange={(event) => setPostmanLinkDraft(event.target.value)}
                onBlur={() => {
                  if (suite && postmanLinkDraft.trim() !== suite.postmanUrl) {
                    void persistSuite(undefined, postmanLinkDraft, true)
                  }
                }}
                placeholder="Gắn link Postman Collection / Request của task (tự chèn vào phiếu QA)..."
                className="field text-xs"
              />
              {postmanLinkDraft.trim() ? (
                <a
                  href={postmanLinkDraft.trim()}
                  target="_blank"
                  rel="noreferrer"
                  className="btn btn-xs shrink-0"
                  title="Mở trên Postman"
                >
                  <ExternalLink size={12} strokeWidth={1.5} />
                  <span>Mở</span>
                </a>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={exporting || cases.length === 0}
                onClick={() => void handleExportPostman(true)}
                className="btn btn-xs btn-soft"
                title="Lưu file chuẩn Postman v2.1 (kèm Saved Examples, không chứa token thật) vào .ai/tasks và tải về"
              >
                {exporting ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download size={13} strokeWidth={1.5} />}
                <span>Xuất Postman v2.1</span>
              </button>
              {lastExportData ? (
                <button
                  type="button"
                  onClick={() => downloadJsonFile(lastExportData.filename, lastExportData.collection)}
                  className="btn btn-xs"
                  title="Tải lại file .postman_collection.json"
                >
                  Tải file
                </button>
              ) : null}
              {postmanSyncConfigured ? (
                <button
                  type="button"
                  disabled={syncingPostman || cases.length === 0}
                  onClick={() => void handleSyncPostmanCloud()}
                  className="btn btn-xs"
                  title="Đẩy collection lên Postman Workspace qua POSTMAN_API_KEY"
                >
                  {syncingPostman ? <Loader2 className="h-3 w-3 animate-spin" /> : <CloudUpload size={13} strokeWidth={1.5} />}
                  <span>Sync Postman Cloud</span>
                </button>
              ) : null}
            </div>
          </div>

          {suite?.exportedCollectionPath ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#F5F5F5] px-2.5 py-1.5 text-[11.5px] text-[#52525B]">
              <span className="min-w-0 truncate font-mono" title={suite.exportedCollectionPath}>
                Task Pack: {suite.exportedCollectionPath}
              </span>
              <button
                type="button"
                onClick={() => onCopy(suite.exportedCollectionPath!)}
                className="btn btn-xs btn-ghost shrink-0"
              >
                <Copy size={12} strokeWidth={1.5} />
                <span>Copy đường dẫn</span>
              </button>
            </div>
          ) : null}
        </section>

        {/* Main 2-column Workbench */}
        {loading ? (
          <div className="panel flex items-center justify-center p-10 text-xs text-[var(--muted)]">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            Đang tải bộ API test của {taskKey}...
          </div>
        ) : cases.length === 0 ? (
          <div className="panel space-y-2 p-8 text-center">
            <p className="text-[13px] font-medium text-[#18181B]">Chưa có endpoint nào cho {taskKey}</p>
            <p className="mx-auto max-w-md text-xs leading-relaxed text-[#71717A]">
              Bấm <strong>Quét Swagger theo Git Diff</strong> để tự lọc API vừa sửa trên BE, hoặc dán lệnh <strong>cURL</strong> / import file <strong>.postman_collection.json</strong>.
            </p>
          </div>
        ) : (
          <div className="grid gap-3 lg:grid-cols-[260px_minmax(0,1fr)]">
            {/* Endpoint List */}
            <aside className="panel flex flex-col overflow-hidden">
              <div className="flex items-center justify-between border-b border-[var(--line)] px-3 py-2">
                <span className="text-xs font-semibold text-[#18181B]">Endpoints ({cases.length})</span>
                <button
                  type="button"
                  disabled={savingSuite}
                  onClick={() => void persistSuite()}
                  className="btn btn-xs btn-ghost"
                  title="Lưu toàn bộ chỉnh sửa"
                >
                  <Save size={12} strokeWidth={1.5} />
                  <span>Lưu</span>
                </button>
              </div>
              <ul className="max-h-[540px] divide-y divide-[var(--line)] overflow-auto">
                {cases.map((item) => {
                  const selected = item.id === activeCase?.id
                  const run = item.lastRun
                  return (
                    <li
                      key={item.id}
                      onClick={() => setSelectedId(item.id)}
                      className={`cursor-pointer space-y-1 px-3 py-2.5 transition-colors ${
                        selected ? 'bg-[#F5F5F5]' : 'bg-white hover:bg-[#FAFAFA]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <StatusBadge tier="neutral" tone={methodBadgeTone(item.method)} dot={false}>
                          {item.method}
                        </StatusBadge>
                        {run ? (
                          <StatusBadge
                            tier="neutral"
                            tone={run.ok ? 'success' : 'danger'}
                            dot={true}
                          >
                            <span className="tabular-nums">
                              {run.status > 0 ? `${run.status} · ${run.durationMs}ms` : 'ERR'}
                            </span>
                          </StatusBadge>
                        ) : (
                          <span className="text-[11px] text-[#A1A1AA]">Chưa test</span>
                        )}
                      </div>
                      <p className="truncate text-xs font-medium text-[#18181B]" title={item.name}>
                        {item.name}
                      </p>
                      <p className="truncate font-mono text-[11px] text-[#71717A]" title={item.url}>
                        {item.url.replace(/^\{\{baseUrl\}\}/, '')}
                      </p>
                    </li>
                  )
                })}
              </ul>
            </aside>

            {/* Request Editor & Response Viewer */}
            {activeCase ? (
              <div className="space-y-3 min-w-0">
                <section className="panel space-y-2.5 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <input
                      value={activeCase.name}
                      onChange={(event) => updateLocalCase(activeCase.id, { name: event.target.value })}
                      className="field !w-auto min-w-[200px] flex-1 font-medium"
                      placeholder="Tên endpoint"
                    />
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onCopy(buildCurlCommand(activeCase, activeEnv, { maskToken: true }))}
                        className="btn btn-xs"
                        title="Copy lệnh cURL (tự giữ {{accessToken}} an toàn)"
                      >
                        <Copy size={12} strokeWidth={1.5} />
                        <span>Copy cURL</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setPendingDeleteCase(activeCase)}
                        className="icon-btn icon-btn-sm"
                        title="Xóa endpoint này"
                      >
                        <Trash2 size={14} strokeWidth={1.5} />
                      </button>
                    </div>
                  </div>

                  {/* Method + URL + Send */}
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={activeCase.method}
                      onChange={(event) =>
                        updateLocalCase(activeCase.id, { method: event.target.value as HttpMethod })
                      }
                      className="field !w-28 font-mono text-xs font-semibold"
                    >
                      {METHODS.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                    <input
                      value={activeCase.url}
                      onChange={(event) => updateLocalCase(activeCase.id, { url: event.target.value })}
                      placeholder="{{baseUrl}}/api/..."
                      className="field min-w-[200px] flex-1 font-mono text-xs"
                    />
                    <button
                      type="button"
                      disabled={executing || !activeEnv}
                      onClick={() => void handleExecute()}
                      className={
                        stagingWriteWarning
                          ? 'btn border-[#D97706] bg-[#FEF3C7] text-[#92400E] hover:bg-[#FDE68A]'
                          : 'btn btn-primary'
                      }
                    >
                      {executing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play size={14} strokeWidth={1.5} />}
                      <span>{executing ? 'Đang gửi...' : stagingWriteWarning ? 'Gửi (Staging!)' : 'Gửi Request'}</span>
                    </button>
                  </div>

                  {stagingWriteWarning ? (
                    <div className="flex items-center gap-2 rounded-lg border border-[#F59E0B]/40 bg-[#FFFBEB] px-3 py-1.5 text-xs text-[#92400E]">
                      <AlertTriangle size={14} strokeWidth={1.5} className="shrink-0" />
                      <span>
                        Cảnh báo Staging: thao tác <strong>{activeCase.method}</strong> sẽ ghi/xóa dữ liệu trên môi trường dùng chung.
                      </span>
                    </div>
                  ) : null}

                  {/* Params / Headers / Body Tabs */}
                  <div className="flex items-center justify-between gap-2 border-b border-[var(--line)] pb-2">
                    <div className="seg">
                      <button type="button" aria-pressed={reqTab === 'params'} onClick={() => setReqTab('params')}>
                        Params ({activeCase.queryParams.length})
                      </button>
                      <button type="button" aria-pressed={reqTab === 'headers'} onClick={() => setReqTab('headers')}>
                        Headers ({activeCase.headers.length})
                      </button>
                      <button type="button" aria-pressed={reqTab === 'body'} onClick={() => setReqTab('body')}>
                        Body (JSON)
                      </button>
                    </div>
                    {reqTab === 'body' ? (
                      <button type="button" onClick={formatJsonBody} className="btn btn-xs btn-ghost">
                        Format JSON
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => addKvRow(reqTab === 'params' ? 'queryParams' : 'headers')}
                        className="btn btn-xs"
                      >
                        <Plus size={12} strokeWidth={1.5} />
                        <span>Thêm dòng</span>
                      </button>
                    )}
                  </div>

                  {reqTab === 'body' ? (
                    <textarea
                      value={activeCase.body}
                      onChange={(event) => updateLocalCase(activeCase.id, { body: event.target.value })}
                      rows={8}
                      placeholder='{"key": "value"}'
                      className="field font-mono text-xs leading-5"
                    />
                  ) : (
                    <div className="space-y-1.5">
                      {(reqTab === 'params' ? activeCase.queryParams : activeCase.headers).map((row, idx) => (
                        <div key={idx} className="flex items-center gap-1.5">
                          <input
                            type="checkbox"
                            checked={row.enabled}
                            onChange={(event) =>
                              updateKvList(reqTab === 'params' ? 'queryParams' : 'headers', idx, {
                                enabled: event.target.checked,
                              })
                            }
                          />
                          <input
                            value={row.key}
                            onChange={(event) =>
                              updateKvList(reqTab === 'params' ? 'queryParams' : 'headers', idx, {
                                key: event.target.value,
                              })
                            }
                            placeholder="Key"
                            className="field !w-44 font-mono text-xs"
                          />
                          <input
                            value={row.value}
                            onChange={(event) =>
                              updateKvList(reqTab === 'params' ? 'queryParams' : 'headers', idx, {
                                value: event.target.value,
                              })
                            }
                            placeholder="Value (hỗ trợ {{accessToken}})"
                            className="field flex-1 font-mono text-xs"
                          />
                          <button
                            type="button"
                            onClick={() => removeKvRow(reqTab === 'params' ? 'queryParams' : 'headers', idx)}
                            className="icon-btn icon-btn-sm"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                      {(reqTab === 'params' ? activeCase.queryParams : activeCase.headers).length === 0 ? (
                        <p className="meta">Chưa có dòng nào.</p>
                      ) : null}
                    </div>
                  )}
                </section>

                {/* Response Viewer */}
                <section className="panel space-y-2.5 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="section-title">Response</h3>
                      {activeCase.lastRun ? (
                        <>
                          <StatusBadge
                            tier="neutral"
                            tone={activeCase.lastRun.ok ? 'success' : 'danger'}
                            dot={true}
                          >
                            {activeCase.lastRun.status > 0
                              ? `${activeCase.lastRun.status} ${activeCase.lastRun.statusText}`
                              : 'NETWORK ERROR'}
                          </StatusBadge>
                          <span className="meta tabular-nums">{activeCase.lastRun.durationMs} ms</span>
                          <StatusBadge tier="neutral" tone="neutral" dot={false}>
                            {activeCase.lastRun.environmentName}
                          </StatusBadge>
                        </>
                      ) : (
                        <span className="meta">Chưa chạy request này</span>
                      )}
                    </div>
                    {activeCase.lastRun ? (
                      <div className="flex items-center gap-1.5">
                        <div className="seg">
                          <button type="button" aria-pressed={resTab === 'body'} onClick={() => setResTab('body')}>
                            Body
                          </button>
                          <button type="button" aria-pressed={resTab === 'headers'} onClick={() => setResTab('headers')}>
                            Headers ({Object.keys(activeCase.lastRun.responseHeaders).length})
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={() => onCopy(activeCase.lastRun?.responseBody ?? '')}
                          className="btn btn-xs"
                        >
                          <Copy size={12} strokeWidth={1.5} />
                          <span>Copy</span>
                        </button>
                      </div>
                    ) : null}
                  </div>

                  {activeCase.lastRun ? (
                    activeCase.lastRun.error ? (
                      <div className="callout callout-bad text-xs">{activeCase.lastRun.error}</div>
                    ) : resTab === 'body' ? (
                      <pre className="max-h-80 overflow-auto rounded-xl bg-[#F5F5F5] p-3 font-mono text-[11.5px] leading-5 text-[#18181B]">
                        {activeCase.lastRun.responseBody || '(Empty body)'}
                      </pre>
                    ) : (
                      <div className="max-h-72 overflow-auto rounded-xl bg-[#F5F5F5] p-3 font-mono text-[11.5px] leading-5">
                        {Object.entries(activeCase.lastRun.responseHeaders).map(([k, v]) => (
                          <div key={k} className="break-all">
                            <span className="font-semibold text-[#18181B]">{k}:</span>{' '}
                            <span className="text-[#52525B]">{v}</span>
                          </div>
                        ))}
                      </div>
                    )
                  ) : null}
                </section>
              </div>
            ) : null}
          </div>
        )}
      </div>

      {/* Paste cURL Modal */}
      {curlModalOpen ? (
        <div className="modal-backdrop" onClick={() => !curlBusy && setCurlModalOpen(false)}>
          <div className="modal !max-w-xl" onClick={(event) => event.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-[var(--line)] px-4 py-3">
              <h2 className="section-title flex items-center gap-2">
                <Terminal size={17} strokeWidth={1.5} className="text-[#52525B]" />
                Dán lệnh cURL (từ Swagger UI / DevTools / Postman)
              </h2>
              <button type="button" onClick={() => setCurlModalOpen(false)} className="icon-btn icon-btn-sm">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-2 px-4 py-3">
              <textarea
                value={curlInput}
                onChange={(event) => setCurlInput(event.target.value)}
                rows={7}
                placeholder={`curl -X POST "https://localhost:44300/api/..." \\\n  -H "Authorization: Bearer ..." \\\n  -H "Content-Type: application/json" \\\n  -d '{"code":"TEST"}'`}
                className="field font-mono text-xs leading-5"
              />
              <p className="meta">
                Header <code>Authorization</code> sẽ tự động chuyển về biến <code>{'Bearer {{accessToken}}'}</code> để không lộ token.
              </p>
            </div>
            <div className="flex justify-end gap-2 border-t border-[var(--line)] px-4 py-3">
              <button type="button" disabled={curlBusy} onClick={() => setCurlModalOpen(false)} className="btn">
                Hủy
              </button>
              <button
                type="button"
                disabled={curlBusy || !curlInput.trim()}
                onClick={() => void handleImportCurl()}
                className="btn btn-primary"
              >
                {curlBusy ? 'Đang phân tích...' : 'Import vào Task'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <ConfirmModal
        open={Boolean(pendingDeleteCase)}
        title="Xóa endpoint"
        message={pendingDeleteCase ? `Xóa "${pendingDeleteCase.name}" khỏi danh sách API test của ${taskKey}?` : ''}
        confirmLabel="Xóa"
        onCancel={() => setPendingDeleteCase(null)}
        onConfirm={() => {
          if (pendingDeleteCase) void confirmDeleteCase(pendingDeleteCase)
        }}
      />
    </div>
  )
}
