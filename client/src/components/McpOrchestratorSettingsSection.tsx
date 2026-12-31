import { useCallback, useEffect, useState } from 'react'
import { Bot, Check, Copy, FolderGit2, Loader2, ShieldAlert, ShieldCheck } from 'lucide-react'
import {
  errorText,
  getMcpClientConfigSnippet,
  getMcpConfig,
  putMcpConfig,
} from '../api/client'
import type { McpClientConfigSnippet, McpOrchestratorState } from '../types'

type Props = {
  reloadKey: number
  onNotify: (message: string, tone: 'ok' | 'err') => void
  onChanged?: () => void
}

export function McpOrchestratorSettingsSection({ reloadKey, onNotify, onChanged }: Props) {
  const [config, setConfig] = useState<McpOrchestratorState | null>(null)
  const [snippet, setSnippet] = useState<McpClientConfigSnippet | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [copied, setCopied] = useState(false)

  const loadAll = useCallback(async () => {
    setLoading(true)
    try {
      const [cfg, snip] = await Promise.all([getMcpConfig(), getMcpClientConfigSnippet()])
      setConfig(cfg)
      setSnippet(snip)
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setLoading(false)
    }
  }, [onNotify])

  useEffect(() => {
    void loadAll()
  }, [loadAll, reloadKey])

  async function handleSave() {
    if (!config || saving) return
    setSaving(true)
    try {
      const updated = await putMcpConfig({
        enabled: config.enabled,
        autoSyncReportToSheets: config.autoSyncReportToSheets,
        worktreeBaseDir: config.worktreeBaseDir,
        allowedAutoSafe: config.allowedAutoSafe,
      })
      setConfig(updated)
      onChanged?.()
      onNotify('Đã lưu cấu hình MCP & Worktree Orchestrator', 'ok')
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setSaving(false)
    }
  }

  async function handleCopySnippet() {
    if (!snippet) return
    try {
      await navigator.clipboard.writeText(snippet.mcpServersJson)
      setCopied(true)
      onNotify('Đã copy cấu hình mcpServers cho Antigravity IDE', 'ok')
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      onNotify('Không copy được clipboard', 'err')
    }
  }

  if (loading || !config) {
    return (
      <div className="flex items-center gap-2 rounded-[14px] border border-[#E4E4E7] bg-[#FAFAFA] p-4 text-[12.5px] text-[#52525B] dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
        <Loader2 size={15} className="animate-spin" />
        <span>Đang tải cấu hình MCP &amp; Worktree Orchestrator...</span>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <section className="panel space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#F4F4F5] text-[#111111] dark:bg-zinc-800 dark:text-zinc-100">
              <Bot size={16} />
            </div>
            <div>
              <h3 className="text-[14px] font-semibold text-[#111111] dark:text-zinc-100">
                Antigravity MCP Bridge &amp; Worktree Orchestrator (v1.5.0)
              </h3>
              <p className="mt-0.5 text-[12px] text-[#71717A] dark:text-zinc-400">
                Mở khóa trang <strong>Agent Loop</strong> trên Sidebar, cung cấp 6 MCP tools cục bộ (127.0.0.1), cô lập Git worktree và hàng đợi duyệt bài học 1-click.
              </p>
            </div>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-2 text-[12.5px] font-medium text-[#111111] dark:text-zinc-100">
            <input
              type="checkbox"
              checked={config.enabled}
              onChange={(e) => setConfig({ ...config, enabled: e.target.checked })}
            />
            <span>Kích hoạt Agent Loop &amp; MCP</span>
          </label>
        </div>

        <div className="grid gap-3 border-t border-[#EBEBEB] pt-3 sm:grid-cols-2 dark:border-zinc-800">
          <label className="space-y-1 text-[12px]">
            <span className="flex items-center gap-1.5 font-medium text-[#3F3F46] dark:text-zinc-300">
              <FolderGit2 size={13.5} />
              Thư mục gốc lưu Git Worktree cô lập (tùy chọn)
            </span>
            <input
              value={config.worktreeBaseDir}
              onChange={(e) => setConfig({ ...config, worktreeBaseDir: e.target.value })}
              placeholder="Mặc định: <USER_HOME>/.dev-orchestrator/worktrees"
              className="field font-mono text-[12px]"
            />
            <span className="block text-[11px] text-[#71717A] dark:text-zinc-400">
              Hệ thống tự chặn nếu đặt bên trong thư mục repository chính.
            </span>
          </label>

          <div className="space-y-2 pt-1 text-[12px] text-[#27272A] dark:text-zinc-200">
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={config.allowedAutoSafe}
                onChange={(e) => setConfig({ ...config, allowedAutoSafe: e.target.checked })}
              />
              <span>
                Cho phép đánh dấu <code>auto-safe</code> tự đủ điều kiện khi đạt 4/4 DoR
              </span>
            </label>
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={config.autoSyncReportToSheets}
                onChange={(e) => setConfig({ ...config, autoSyncReportToSheets: e.target.checked })}
              />
              <span>
                Tự động đồng bộ báo cáo <code>report_task_result</code> lên Google Sheets (qua Cloud Sanitizer)
              </span>
            </label>
          </div>
        </div>

        <div className="flex justify-end border-t border-[#EBEBEB] pt-3 dark:border-zinc-800">
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSave()}
            className="btn btn-primary"
          >
            {saving ? <Loader2 size={14} className="animate-spin" /> : null}
            <span>Lưu cấu hình MCP Orchestrator</span>
          </button>
        </div>
      </section>

      {/* Quy tắc bảo vệ Host R-23 & Anti-Memory Poisoning */}
      <section className="panel grid gap-3 p-4 sm:grid-cols-2">
        <div className="flex items-start gap-2.5 text-[12px] text-[#52525B] dark:text-zinc-300">
          <ShieldCheck size={16} className="mt-0.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          <div>
            <p className="font-semibold text-[#111111] dark:text-zinc-100">Bảo vệ Host &amp; Secret Zero-Exposure (R-23)</p>
            <p className="mt-0.5 leading-relaxed">
              <code>dev-orchestrator-mcp</code> chỉ gọi loopback <code>127.0.0.1</code>, không đọc <code>.env</code>, PAT hay DPAPI Vault; <code>prepare_worktree</code> luôn cấp <code>PORT=0</code> &amp; <code>DEMO_MODE=true</code> để agent tự test không đụng cổng <code>3456</code>.
            </p>
          </div>
        </div>
        <div className="flex items-start gap-2.5 text-[12px] text-[#52525B] dark:text-zinc-300">
          <ShieldAlert size={16} className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" />
          <div>
            <p className="font-semibold text-[#111111] dark:text-zinc-100">Rào chắn tự chủ &amp; Anti-Poisoning (DO-033 / DO-039)</p>
            <p className="mt-0.5 leading-relaxed">
              Cấm cứng <code>push main</code>, <code>--force</code>, <code>merge PR</code>, <code>branch -D</code>. Mọi bài học từ AI phải PASS 4 cổng &amp; <code>verify:zero-leak</code> rồi nằm chờ bạn bấm <strong>1-Click Duyệt</strong>.
            </p>
          </div>
        </div>
      </section>

      {/* Snippet JSON mcpServers cho Antigravity IDE */}
      <section className="panel space-y-2.5 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="text-[13px] font-semibold text-[#111111] dark:text-zinc-100">
              Cấu hình <code>mcpServers</code> cho Antigravity IDE
            </h4>
            <p className="text-[11.5px] text-[#71717A] dark:text-zinc-400">
              Dán vào file cấu hình MCP của Antigravity (stdio JSON-RPC 2.0, gồm 6 tools: <code>list_ready_tasks</code>, <code>get_task_context</code>, <code>prepare_worktree</code>, <code>report_task_result</code>, <code>search_dev_notes</code>, <code>save_lesson_learned</code>).
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleCopySnippet()}
            className="btn btn-sm btn-soft"
          >
            {copied ? <Check size={13.5} /> : <Copy size={13.5} />}
            <span>{copied ? 'Đã copy' : 'Copy JSON cấu hình'}</span>
          </button>
        </div>

        <pre className="scroll-stable overflow-x-auto rounded-[10px] border border-[#E4E4E7] bg-[#FAFAFA] p-3 font-mono text-[11.5px] leading-relaxed text-[#18181B] dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200">
          {snippet?.mcpServersJson ?? ''}
        </pre>
      </section>
    </div>
  )
}
