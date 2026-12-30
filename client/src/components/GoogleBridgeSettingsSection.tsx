import { useCallback, useEffect, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  Link2,
  Loader2,
  Lock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Unlink,
} from 'lucide-react'
import {
  disconnectGoogleOAuth,
  errorText,
  getGoogleAuthStatus,
  getGoogleBridgeConfig,
  putCurrentWorkspaceProvider,
  putGoogleBridgeConfig,
  startGoogleOAuth,
} from '../api/client'
import type {
  GoogleBridgeConfigView,
  GoogleOAuthStatus,
  WorkspaceProviderBinding,
  WorkspaceProviderKind,
} from '../types'
import { SelectDropdown } from './SelectDropdown'

type Props = {
  reloadKey: number
  onNotify: (message: string, tone: 'ok' | 'err') => void
  onChanged?: () => void
}

export function GoogleBridgeSettingsSection({ reloadKey, onNotify, onChanged }: Props) {
  const [config, setConfig] = useState<GoogleBridgeConfigView | null>(null)
  const [binding, setBinding] = useState<WorkspaceProviderBinding | null>(null)
  const [authStatus, setAuthStatus] = useState<GoogleOAuthStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [authBusy, setAuthBusy] = useState(false)
  const [clientSecretDraft, setClientSecretDraft] = useState('')
  const [blockedPatternsText, setBlockedPatternsText] = useState('')

  const loadAll = useCallback(async () => {
    setLoading(true)
    try {
      const [cfgRes, authRes] = await Promise.all([getGoogleBridgeConfig(), getGoogleAuthStatus()])
      setConfig(cfgRes.config)
      setBinding(cfgRes.providerBinding)
      setAuthStatus(authRes)
      setBlockedPatternsText(cfgRes.config.sanitizer.blockedPatterns.join('\n'))
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setLoading(false)
    }
  }, [onNotify])

  useEffect(() => {
    void loadAll()
  }, [loadAll, reloadKey])

  async function handleProviderChange(nextProvider: WorkspaceProviderKind) {
    if (!binding || saving) return
    setSaving(true)
    try {
      const updated = await putCurrentWorkspaceProvider(nextProvider)
      setBinding(updated)
      onChanged?.()
      onNotify(
        nextProvider === 'google_workspace'
          ? 'Đã chuyển Workspace hiện tại sang Google Workspace Provider (mở khóa PO/PM Hub)'
          : 'Đã chuyển Workspace về Atlassian Provider (khóa cứng đồng bộ Google Cloud)',
        'ok',
      )
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setSaving(false)
    }
  }

  async function handleSaveConfig() {
    if (!config || saving) return
    setSaving(true)
    try {
      const blockedPatterns = blockedPatternsText
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
      const res = await putGoogleBridgeConfig({
        enabled: config.enabled,
        oauthClientId: config.oauthClientId,
        ...(clientSecretDraft.trim() ? { oauthClientSecret: clientSecretDraft.trim() } : {}),
        appModeHint: config.appModeHint,
        sheets: config.sheets,
        docs: config.docs,
        sanitizer: {
          strictBlockOnResidualSecret: config.sanitizer.strictBlockOnResidualSecret,
          blockedPatterns,
        },
      })
      setConfig(res.config)
      setBinding(res.providerBinding)
      setClientSecretDraft('')
      const freshAuth = await getGoogleAuthStatus().catch(() => null)
      if (freshAuth) setAuthStatus(freshAuth)
      onChanged?.()
      onNotify('Đã lưu cấu hình Google Ecosystem Bridge', 'ok')
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setSaving(false)
    }
  }

  async function handleConnectPkce() {
    if (authBusy) return
    setAuthBusy(true)
    try {
      if (config) {
        await putGoogleBridgeConfig({
          oauthClientId: config.oauthClientId,
          ...(clientSecretDraft.trim() ? { oauthClientSecret: clientSecretDraft.trim() } : {}),
          appModeHint: config.appModeHint,
        })
        setClientSecretDraft('')
      }
      const started = await startGoogleOAuth()
      if (window.devOrchestratorDesktop?.openExternal) {
        await window.devOrchestratorDesktop.openExternal(started.authUrl)
      } else {
        window.open(started.authUrl, '_blank', 'noopener,noreferrer')
      }
      onNotify('Đã mở trình duyệt xác thực Google OAuth PKCE (127.0.0.1 loopback)', 'ok')

      // Poll nhẹ trạng thái OAuth trong tối đa 45s để UI tự cập nhật ngay khi callback hoàn tất
      let ticks = 0
      const pollId = window.setInterval(() => {
        ticks += 1
        void getGoogleAuthStatus()
          .then((next) => {
            setAuthStatus(next)
            if (next.connected || !next.pendingAuthInProgress || ticks >= 22) {
              window.clearInterval(pollId)
              onChanged?.()
            }
          })
          .catch(() => {
            window.clearInterval(pollId)
          })
      }, 2000)
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setAuthBusy(false)
    }
  }

  async function handleDisconnect() {
    if (authBusy) return
    setAuthBusy(true)
    try {
      const next = await disconnectGoogleOAuth()
      setAuthStatus(next)
      if (window.devOrchestratorDesktop?.clearGoogleVault) {
        await window.devOrchestratorDesktop.clearGoogleVault().catch(() => null)
      }
      onChanged?.()
      onNotify('Đã thu hồi và xóa sạch token Google OAuth khỏi Vault cục bộ', 'ok')
    } catch (err) {
      onNotify(errorText(err), 'err')
    } finally {
      setAuthBusy(false)
    }
  }

  if (loading || !config || !binding) {
    return (
      <div className="flex items-center gap-2 rounded-[14px] border border-[#E4E4E7] bg-[#FAFAFA] p-4 text-[12.5px] text-[#52525B] dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
        <Loader2 size={15} className="animate-spin" />
        <span>Đang tải cấu hình Google Ecosystem Bridge...</span>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {/* Khối 1: Bật/tắt & Rào chắn Workspace Provider (ADR-007) */}
      <section className="panel space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-[14px] font-semibold text-[#111111] dark:text-zinc-100">
              Google Ecosystem Bridge (Opt-in · Local-First)
            </h3>
            <p className="mt-0.5 text-[12px] text-[#71717A] dark:text-zinc-400">
              Đồng bộ PO/PM Hub 2 chiều với Google Sheets &amp; Google Docs qua OAuth 2.0 PKCE cục bộ (không dùng server trung gian).
            </p>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-2 text-[12.5px] font-medium text-[#111111] dark:text-zinc-100">
            <input
              type="checkbox"
              checked={config.enabled}
              onChange={(e) => setConfig({ ...config, enabled: e.target.checked })}
            />
            <span>Kích hoạt Google Bridge</span>
          </label>
        </div>

        <div className="grid gap-3 border-t border-[#EBEBEB] pt-3 sm:grid-cols-2 dark:border-zinc-800">
          <div className="space-y-1 text-[12px]">
            <span className="block font-medium text-[#3F3F46] dark:text-zinc-300">
              Workspace Provider cho Repo hiện tại ({binding.workspaceRootHash})
            </span>
            <SelectDropdown
              value={binding.provider}
              ariaLabel="Chọn Workspace Provider"
              onChange={(val) => void handleProviderChange(val as WorkspaceProviderKind)}
              options={[
                { value: 'atlassian', label: 'Atlassian (Jira / Confluence — Mặc định doanh nghiệp)' },
                { value: 'google_workspace', label: 'Google Workspace (Sheets / Docs — Dự án độc lập)' },
              ]}
            />
          </div>
          <div className="flex items-center rounded-[10px] border border-[#E4E4E7] bg-[#FAFAFA] px-3 py-2 text-[11.5px] text-[#52525B] dark:border-zinc-800 dark:bg-zinc-900/70 dark:text-zinc-400">
            <ShieldCheck size={15} className="mr-2 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span>
              <strong>Rào chắn ADR-007:</strong> Khi chọn <code>Atlassian</code>, mọi lệnh ghi lên Google Sheets/Docs đều bị chặn cứng (<code>403 CROSS_PROVIDER_SYNC_BLOCKED</code>) để không rò rỉ dữ liệu công ty.
            </span>
          </div>
        </div>
      </section>

      {/* Khối 2: OAuth 2.0 Desktop PKCE & Token Vault (ADR-011) */}
      <section className="panel space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <KeyRound size={15} className="text-[#52525B] dark:text-zinc-400" />
            <h4 className="text-[13px] font-semibold text-[#111111] dark:text-zinc-100">
              Xác thực Google OAuth 2.0 Desktop (PKCE S256)
            </h4>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            {authStatus?.connected ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 font-medium text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">
                <CheckCircle2 size={11.5} />
                Đã kết nối{authStatus.email ? ` · ${authStatus.email}` : ''}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full bg-zinc-100 px-2.5 py-0.5 font-medium text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                Chưa kết nối
              </span>
            )}

            {authStatus?.vaultMode === 'dpapi' ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-white px-2 py-0.5 font-medium text-emerald-700 dark:border-emerald-800 dark:bg-zinc-950 dark:text-emerald-300">
                <Lock size={10.5} />
                DPAPI Encrypted
              </span>
            ) : authStatus?.vaultMode === 'session_memory_only' ? (
              <span
                title="Đang chạy ngoài Electron Desktop — token chỉ giữ trong RAM phiên này, không lưu ra đĩa."
                className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 font-medium text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
              >
                <AlertTriangle size={10.5} />
                Session-Only Warning
              </span>
            ) : null}

            {authStatus?.needsReconnect ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 font-medium text-rose-800 dark:bg-rose-950/50 dark:text-rose-300">
                <ShieldAlert size={11} />
                Cần kết nối lại
              </span>
            ) : null}

            {config.appModeHint === 'testing' ? (
              <span
                title="OAuth Consent Screen ở chế độ Testing có chu kỳ refresh token ~7 ngày"
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium ${
                  authStatus?.testingTokenCheck.warningSoon
                    ? 'bg-amber-100 text-amber-900 dark:bg-amber-950/50 dark:text-amber-200'
                    : 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300'
                }`}
              >
                Testing ~7 ngày
                {authStatus?.testingTokenCheck.remainingHours != null
                  ? ` (còn ~${authStatus.testingTokenCheck.remainingHours}h)`
                  : ''}
              </span>
            ) : null}
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <label className="space-y-1 text-[12px] sm:col-span-2">
            <span className="font-medium text-[#3F3F46] dark:text-zinc-300">
              OAuth Client ID (Loại Desktop App)
            </span>
            <input
              value={config.oauthClientId}
              onChange={(e) => setConfig({ ...config, oauthClientId: e.target.value })}
              placeholder="1234567890-abcdef.apps.googleusercontent.com"
              className="field font-mono text-[12px]"
            />
          </label>
          <div className="space-y-1 text-[12px]">
            <span className="block font-medium text-[#3F3F46] dark:text-zinc-300">Chế độ Consent Screen</span>
            <SelectDropdown
              value={config.appModeHint}
              ariaLabel="Chế độ OAuth Consent Screen"
              onChange={(val) => setConfig({ ...config, appModeHint: val as 'testing' | 'production' })}
              options={[
                { value: 'testing', label: 'Testing (~7 ngày nhắc làm mới)' },
                { value: 'production', label: 'In Production / Internal Workspace' },
              ]}
            />
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-[12px]">
            <span className="font-medium text-[#3F3F46] dark:text-zinc-300">
              Client Secret (Tùy chọn cho Desktop PKCE{config.hasClientSecret ? ` · Đã lưu ${config.maskedClientSecret}` : ''})
            </span>
            <input
              type="password"
              value={clientSecretDraft}
              onChange={(e) => setClientSecretDraft(e.target.value)}
              placeholder={config.hasClientSecret ? 'Để trống nếu giữ nguyên secret đã lưu' : 'GOCSPX-... (không bắt buộc nếu dùng PKCE thuần)'}
              className="field font-mono text-[12px]"
            />
          </label>
          <div className="flex flex-wrap items-end gap-2">
            <button
              type="button"
              disabled={authBusy}
              onClick={() => void handleConnectPkce()}
              className="btn btn-sm btn-primary"
            >
              {authBusy ? <Loader2 size={13.5} className="animate-spin" /> : <Link2 size={13.5} />}
              <span>{authStatus?.connected ? 'Kết nối lại Google (PKCE)' : 'Kết nối Google (PKCE)'}</span>
            </button>
            {authStatus?.connected || authStatus?.needsReconnect ? (
              <button
                type="button"
                disabled={authBusy}
                onClick={() => void handleDisconnect()}
                className="btn btn-sm btn-soft"
              >
                <Unlink size={13.5} />
                <span>Ngắt kết nối</span>
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => void loadAll()}
              className="btn btn-sm btn-ghost"
              title="Làm mới trạng thái OAuth"
            >
              <RefreshCw size={13.5} />
            </button>
          </div>
        </div>
      </section>

      {/* Khối 3: Ánh xạ Google Sheets Backlog & Google Docs Spec */}
      <section className="panel space-y-3 p-4">
        <h4 className="text-[13px] font-semibold text-[#111111] dark:text-zinc-100">
          Ánh xạ Google Sheets Backlog &amp; Google Docs Spec
        </h4>

        <div className="grid gap-3 sm:grid-cols-3">
          <label className="space-y-1 text-[12px]">
            <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Spreadsheet ID</span>
            <input
              value={config.sheets.spreadsheetId}
              onChange={(e) =>
                setConfig({
                  ...config,
                  sheets: { ...config.sheets, spreadsheetId: e.target.value },
                })
              }
              placeholder="demo-backlog-sheet-id"
              className="field font-mono text-[12px]"
            />
          </label>
          <label className="space-y-1 text-[12px]">
            <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Tên Tab (Sheet Name)</span>
            <input
              value={config.sheets.sheetTabName}
              onChange={(e) =>
                setConfig({
                  ...config,
                  sheets: { ...config.sheets, sheetTabName: e.target.value },
                })
              }
              placeholder="Backlog"
              className="field text-[12px]"
            />
          </label>
          <label className="space-y-1 text-[12px]">
            <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Dòng tiêu đề (Header Row)</span>
            <input
              type="number"
              min={1}
              max={20}
              value={config.sheets.headerRow}
              onChange={(e) =>
                setConfig({
                  ...config,
                  sheets: {
                    ...config.sheets,
                    headerRow: Math.max(1, Math.min(20, Number.parseInt(e.target.value || '1', 10) || 1)),
                  },
                })
              }
              className="field text-[12px]"
            />
          </label>
        </div>

        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-7">
          {(
            [
              ['taskId', 'Task ID'],
              ['title', 'Tiêu đề'],
              ['status', 'Trạng thái'],
              ['priorityScore', 'Priority (CT)'],
              ['branchPrTag', 'Branch / PR'],
              ['acNotes', 'AC / Notes'],
              ['docSectionRef', 'Doc Section'],
            ] as const
          ).map(([fieldKey, label]) => (
            <label key={fieldKey} className="space-y-1 text-[11.5px]">
              <span className="font-medium text-[#52525B] dark:text-zinc-400">{label}</span>
              <input
                value={config.sheets.columns[fieldKey]}
                maxLength={2}
                onChange={(e) =>
                  setConfig({
                    ...config,
                    sheets: {
                      ...config.sheets,
                      columns: {
                        ...config.sheets.columns,
                        [fieldKey]: e.target.value.toUpperCase(),
                      },
                    },
                  })
                }
                className="field text-center font-mono text-[12px]"
              />
            </label>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-2.5 border-t border-[#EBEBEB] pt-2.5 sm:grid-cols-4 dark:border-zinc-800">
          {(
            [
              ['objectiveAndNonScope', 'Cột DoR: Objective & Non-Scope'],
              ['targetFilesOrModules', 'Cột DoR: Target Files / Modules'],
              ['acceptanceCriteriaAndEdgeCases', 'Cột DoR: AC & Edge Cases'],
              ['agentMode', 'Cột DoR: Agent Mode'],
            ] as const
          ).map(([dorKey, label]) => (
            <label key={dorKey} className="space-y-1 text-[11.5px]">
              <span className="font-medium text-[#52525B] dark:text-zinc-400">{label}</span>
              <input
                value={config.sheets.dorColumns[dorKey]}
                maxLength={2}
                placeholder="Tự trích từ Notes/Docs"
                onChange={(e) =>
                  setConfig({
                    ...config,
                    sheets: {
                      ...config.sheets,
                      dorColumns: {
                        ...config.sheets.dorColumns,
                        [dorKey]: e.target.value.toUpperCase(),
                      },
                    },
                  })
                }
                className="field font-mono text-[12px]"
              />
            </label>
          ))}
        </div>

        <div className="grid gap-3 border-t border-[#EBEBEB] pt-2.5 sm:grid-cols-2 dark:border-zinc-800">
          <label className="space-y-1 text-[12px]">
            <span className="font-medium text-[#3F3F46] dark:text-zinc-300">Google Doc ID (Đặc tả tổng)</span>
            <input
              value={config.docs.specDocId}
              onChange={(e) =>
                setConfig({
                  ...config,
                  docs: { ...config.docs, specDocId: e.target.value },
                })
              }
              placeholder="demo-spec-doc-id"
              className="field font-mono text-[12px]"
            />
          </label>
          <label className="flex cursor-pointer items-center gap-2 pt-5 text-[12px] text-[#27272A] dark:text-zinc-200">
            <input
              type="checkbox"
              checked={config.docs.appendProgressLog}
              onChange={(e) =>
                setConfig({
                  ...config,
                  docs: { ...config.docs, appendProgressLog: e.target.checked },
                })
              }
            />
            <span>
              Nối dòng nhật ký tiến độ vào cuối Google Docs khi Sync Kết quả{' '}
              <span className="text-[11px] text-[#71717A] dark:text-zinc-400">
                (OAuth scope: <code>{config.docs.appendProgressLog ? 'documents' : 'documents.readonly'}</code>)
              </span>
            </span>
          </label>
        </div>
      </section>

      {/* Khối 4: Zero-Leak Cloud Sanitizer */}
      <section className="panel space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-[13px] font-semibold text-[#111111] dark:text-zinc-100">
            Zero-Leak Cloud Sanitizer (Chống lộ PAT / Đường dẫn / Formula Injection)
          </h4>
          <label className="inline-flex cursor-pointer items-center gap-2 text-[12px] font-medium text-[#27272A] dark:text-zinc-200">
            <input
              type="checkbox"
              checked={config.sanitizer.strictBlockOnResidualSecret}
              onChange={(e) =>
                setConfig({
                  ...config,
                  sanitizer: {
                    ...config.sanitizer,
                    strictBlockOnResidualSecret: e.target.checked,
                  },
                })
              }
            />
            <span>Chặn cứng nếu còn sót Secret sau khi lọc (Strict Block)</span>
          </label>
        </div>

        <label className="block space-y-1 text-[12px]">
          <span className="font-medium text-[#3F3F46] dark:text-zinc-300">
            Từ khóa / Mẫu cấm đẩy lên Cloud (mỗi dòng 1 chuỗi hoặc /regex/i)
          </span>
          <textarea
            rows={3}
            value={blockedPatternsText}
            onChange={(e) => setBlockedPatternsText(e.target.value)}
            placeholder={'internal.corp.local\n/CONFIDENTIAL-[0-9]+/i'}
            className="field min-h-[68px] font-mono text-[12px]"
          />
        </label>

        <div className="flex justify-end">
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSaveConfig()}
            className="btn btn-primary"
          >
            {saving ? <Loader2 size={14} className="animate-spin" /> : null}
            <span>Lưu cấu hình Google Bridge</span>
          </button>
        </div>
      </section>
    </div>
  )
}
