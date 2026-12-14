import { useCallback, useEffect, useState } from 'react'
import { Check, Plus, RefreshCw, Search, Shield, Trash2, Users, Wrench } from 'lucide-react'
import {
  errorText,
  getLeaderCapabilities,
  getLeaderConfig,
  searchLeaderUsers,
  updateLeaderConfig,
} from '../api/client'
import type {
  LeaderBaUserConfig,
  LeaderCapabilities,
  LeaderJiraUser,
  LeaderMemberConfig,
  LeaderModeConfig,
  LeaderModeSetting,
} from '../types'
import { StatusBadge } from './StatusBadge'

type Props = {
  reloadKey: number
  onNotify: (message: string, tone: 'ok' | 'err') => void
  onCapabilitiesChanged?: (capabilities: LeaderCapabilities) => void
}

const MODE_OPTIONS: ReadonlyArray<{ id: LeaderModeSetting; label: string; hint: string }> = [
  { id: 'auto', label: 'Tự động', hint: 'Chỉ bật khi Jira PAT có quyền quản trị Sprint / Project' },
  { id: 'on', label: 'Luôn bật', hint: 'Hiện Team Hub trên Sidebar bất kể kết quả dò quyền' },
  { id: 'off', label: 'Tắt', hint: 'Ẩn hoàn toàn Team Hub với không gian làm việc này' },
]

function capabilitySourceLabel(source: LeaderCapabilities['source']): string {
  switch (source) {
    case 'jira':
      return 'Jira DC /mypermissions'
    case 'cache':
      return 'RAM Cache'
    case 'unconfigured':
      return 'Chưa cấu hình Project Key'
    case 'error':
      return 'Lỗi kết nối Jira'
  }
}

export function LeaderSettingsSection({ reloadKey, onNotify, onCapabilitiesChanged }: Props) {
  const [config, setConfig] = useState<LeaderModeConfig | null>(null)
  const [resolvedProjectKey, setResolvedProjectKey] = useState('')
  const [capabilities, setCapabilities] = useState<LeaderCapabilities | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [probing, setProbing] = useState(false)
  const [dirty, setDirty] = useState(false)

  // User picker state (Jira DC)
  const [userQuery, setUserQuery] = useState('')
  const [searchingUsers, setSearchingUsers] = useState(false)
  const [userResults, setUserResults] = useState<LeaderJiraUser[]>([])
  const [userSearchErr, setUserSearchErr] = useState<string | null>(null)
  const [manualUsername, setManualUsername] = useState('')
  const [manualDisplayName, setManualDisplayName] = useState('')

  const loadAll = useCallback(async () => {
    setLoading(true)
    try {
      const [{ config: cfg, resolvedProjectKey: resolved }, caps] = await Promise.all([
        getLeaderConfig(),
        getLeaderCapabilities(),
      ])
      setConfig(cfg)
      setResolvedProjectKey(resolved)
      setCapabilities(caps)
      setDirty(false)
      onCapabilitiesChanged?.(caps)
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setLoading(false)
    }
  }, [onCapabilitiesChanged, onNotify])

  useEffect(() => {
    void loadAll()
  }, [reloadKey, loadAll])

  const effectiveProject = (config?.projectKey || resolvedProjectKey || '').trim().toUpperCase()

  useEffect(() => {
    const query = userQuery.trim()
    if (!query || query.length < 2) {
      setUserResults([])
      setUserSearchErr(null)
      return
    }
    let cancelled = false
    const timer = window.setTimeout(async () => {
      setSearchingUsers(true)
      setUserSearchErr(null)
      try {
        const res = await searchLeaderUsers(query, effectiveProject || undefined)
        if (!cancelled) setUserResults(res.users)
      } catch (error) {
        if (!cancelled) setUserSearchErr(errorText(error))
      } finally {
        if (!cancelled) setSearchingUsers(false)
      }
    }, 280)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [effectiveProject, userQuery])

  async function persistConfig(nextConfig: LeaderModeConfig, successMsg?: string) {
    setSaving(true)
    try {
      const result = await updateLeaderConfig(nextConfig)
      setConfig(result.config)
      setCapabilities(result.capabilities)
      setDirty(false)
      onCapabilitiesChanged?.(result.capabilities)
      onNotify(successMsg ?? 'Đã lưu cấu hình Leader Mode', 'ok')
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setSaving(false)
    }
  }

  async function handleProbePermissions() {
    if (!config) return
    setProbing(true)
    try {
      if (dirty) {
        await updateLeaderConfig({ projectKey: config.projectKey, mode: config.mode })
      }
      const caps = await getLeaderCapabilities({
        projectKey: config.projectKey || resolvedProjectKey || undefined,
        refresh: true,
      })
      setCapabilities(caps)
      onCapabilitiesChanged?.(caps)
      onNotify(
        caps.effectiveEnabled ? `Team Hub đang bật (${caps.projectKey || 'auto'})` : `Team Hub đang ẩn: ${caps.reason}`,
        'ok',
      )
    } catch (error) {
      onNotify(errorText(error), 'err')
    } finally {
      setProbing(false)
    }
  }

  function addMember(user: { username: string; displayName: string }) {
    if (!config) return
    const key = user.username.trim().toLowerCase()
    if (!key) return
    if (config.members.some((m) => m.username.toLowerCase() === key)) {
      onNotify(`@${user.username} đã có trong danh sách thành viên`, 'ok')
      return
    }
    const nextMember: LeaderMemberConfig = {
      username: user.username.trim(),
      displayName: user.displayName.trim() || user.username.trim(),
      role: '',
      dailyTargetHours: config.thresholds.dailyLogworkTargetHours || 9,
    }
    const next = { ...config, members: [...config.members, nextMember] }
    setConfig(next)
    setDirty(true)
  }

  function removeMember(username: string) {
    if (!config) return
    setConfig({
      ...config,
      members: config.members.filter((m) => m.username.toLowerCase() !== username.toLowerCase()),
    })
    setDirty(true)
  }

  function updateMemberField(
    username: string,
    patch: Partial<Pick<LeaderMemberConfig, 'role' | 'dailyTargetHours' | 'displayName'>>,
  ) {
    if (!config) return
    setConfig({
      ...config,
      members: config.members.map((m) =>
        m.username.toLowerCase() === username.toLowerCase() ? { ...m, ...patch } : m,
      ),
    })
    setDirty(true)
  }

  function addBaUser(user: { username: string; displayName: string }) {
    if (!config) return
    const key = user.username.trim().toLowerCase()
    if (!key) return
    if (config.baUsers.some((b) => b.username.toLowerCase() === key)) {
      onNotify(`@${user.username} đã có trong danh sách BA`, 'ok')
      return
    }
    const nextBa: LeaderBaUserConfig = {
      username: user.username.trim(),
      displayName: user.displayName.trim() || user.username.trim(),
    }
    setConfig({ ...config, baUsers: [...config.baUsers, nextBa] })
    setDirty(true)
  }

  function removeBaUser(username: string) {
    if (!config) return
    setConfig({
      ...config,
      baUsers: config.baUsers.filter((b) => b.username.toLowerCase() !== username.toLowerCase()),
    })
    setDirty(true)
  }

  function handleAddManual(kind: 'member' | 'ba') {
    const username = manualUsername.trim()
    const displayName = manualDisplayName.trim() || username
    if (!username) {
      onNotify('Cần nhập username Jira DC', 'err')
      return
    }
    if (kind === 'member') addMember({ username, displayName })
    else addBaUser({ username, displayName })
    setManualUsername('')
    setManualDisplayName('')
  }

  if (loading && !config) {
    return (
      <div className="space-y-3">
        <div className="h-28 animate-pulse rounded-[14px] bg-[#F5F5F5] dark:bg-zinc-900" />
        <div className="h-44 animate-pulse rounded-[14px] bg-[#F5F5F5] dark:bg-zinc-900" />
      </div>
    )
  }

  if (!config) {
    return (
      <div className="rounded-[14px] bg-[#F5F5F5] p-6 text-center dark:bg-zinc-900">
        <p className="text-[13.5px] text-[#52525B] dark:text-zinc-400">Không tải được cấu hình Leader Mode.</p>
        <button type="button" onClick={() => void loadAll()} className="btn btn-black mt-3">
          Thử lại
        </button>
      </div>
    )
  }

  const permissionItems: Array<{ label: string; apiKey: string; granted: boolean; hint?: string }> = capabilities
    ? [
        { label: 'Quản lý Sprint', apiKey: 'MANAGE_SPRINTS_PERMISSION', granted: capabilities.permissions.manageSprints },
        {
          label: 'Bật/Đóng Sprint',
          apiKey: 'START_STOP_SPRINTS_PERMISSION',
          granted: capabilities.permissions.startStopSprints,
        },
        { label: 'Quản trị Project', apiKey: 'ADMINISTER_PROJECTS', granted: capabilities.permissions.administerProjects },
        {
          label: 'Giao việc',
          apiKey: 'ASSIGN_ISSUES',
          granted: capabilities.permissions.assignIssues,
          hint: 'Không tự bật Auto Mode',
        },
        { label: 'Sửa Worklog chung', apiKey: 'EDIT_ALL_WORKLOGS', granted: capabilities.permissions.editAllWorklogs },
        { label: 'Chuyển trạng thái', apiKey: 'TRANSITION_ISSUES', granted: capabilities.permissions.transitionIssues },
      ]
    : []

  const activeModeHint = MODE_OPTIONS.find((item) => item.id === config.mode)?.hint ?? ''

  return (
    <div className="space-y-6">
      {/* Khối 1: Chế độ & Dò quyền Jira PAT */}
      <section className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Shield size={16} strokeWidth={1.5} className="text-[#52525B] dark:text-zinc-400" />
            <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-[#111111] dark:text-zinc-100">
              Chế độ Team Hub & Phân quyền Jira DC
            </h2>
          </div>
          <div className="flex items-center gap-2">
            {capabilities ? (
              <StatusBadge tone={capabilities.effectiveEnabled ? 'success' : 'neutral'} surface="white">
                {capabilities.effectiveEnabled ? 'Team Hub đang bật' : 'Team Hub đang ẩn'}
              </StatusBadge>
            ) : null}
            {dirty ? (
              <button
                type="button"
                disabled={saving}
                onClick={() => void persistConfig(config)}
                className="btn btn-black"
              >
                <Check size={14} strokeWidth={1.75} />
                {saving ? 'Đang lưu...' : 'Lưu cấu hình Leader Mode'}
              </button>
            ) : null}
          </div>
        </div>

        <div className="rounded-[14px] bg-[#F5F5F5] p-4 space-y-4 dark:bg-zinc-900">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-[13.5px] font-medium text-[#111111] dark:text-zinc-100">Chế độ kích hoạt</p>
              <p className="text-[12px] text-[#71717A] dark:text-zinc-400">{activeModeHint}</p>
            </div>
            <div className="seg">
              {MODE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={config.mode === opt.id}
                  disabled={saving}
                  onClick={() => {
                    const next = { ...config, mode: opt.id }
                    setConfig(next)
                    void persistConfig(next, `Đã chuyển Leader Mode sang "${opt.label}"`)
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid gap-3 border-t border-[#EBEBEB] pt-3.5 sm:grid-cols-[1fr_auto] dark:border-zinc-800">
            <div>
              <label
                htmlFor="leader-project-key"
                className="block text-[12px] font-medium text-[#52525B] dark:text-zinc-300"
              >
                Project Key (bắt buộc khi dò quyền /mypermissions)
              </label>
              <div className="mt-1 flex items-center gap-2">
                <input
                  id="leader-project-key"
                  type="text"
                  value={config.projectKey}
                  placeholder={resolvedProjectKey ? `Mặc định suy ra: ${resolvedProjectKey}` : 'VD: ERP'}
                  onChange={(e) => {
                    setConfig({ ...config, projectKey: e.target.value.toUpperCase() })
                    setDirty(true)
                  }}
                  className="h-9 w-full max-w-[240px] rounded-lg border border-[#E2E2E2] bg-white px-3 text-[13px] font-medium uppercase text-[#111111] outline-none focus:border-[#1D8BF1] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
                <span className="text-[12px] text-[#71717A] dark:text-zinc-400">
                  {effectiveProject ? `Đang dùng: ${effectiveProject}` : 'Chưa xác định Project Key'}
                </span>
              </div>
            </div>
            <div className="flex items-end">
              <button
                type="button"
                disabled={probing || saving}
                onClick={() => void handleProbePermissions()}
                className="btn btn-white"
              >
                <RefreshCw size={14} strokeWidth={1.5} className={probing ? 'animate-spin' : ''} />
                {probing ? 'Đang kiểm tra...' : 'Kiểm tra lại quyền'}
              </button>
            </div>
          </div>

          {capabilities ? (
            <div className="rounded-[10px] border border-[#EBEBEB] bg-white p-3 space-y-2.5 dark:border-zinc-800 dark:bg-zinc-950">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#52525B] dark:text-zinc-400">
                <span>
                  <strong className="font-medium text-[#111111] dark:text-zinc-100">Kết quả dò quyền:</strong>{' '}
                  {capabilities.reason}
                </span>
                <span className="tabular-nums text-[11.5px] text-[#71717A]">
                  {capabilitySourceLabel(capabilities.source)} · {new Date(capabilities.checkedAt).toLocaleTimeString('vi-VN')}
                </span>
              </div>
              {capabilities.error ? (
                <p className="text-[12px] text-[#B91C1C] dark:text-red-400">{capabilities.error}</p>
              ) : null}
              <div className="flex flex-wrap gap-1.5">
                {permissionItems.map((perm) => (
                  <StatusBadge
                    key={perm.apiKey}
                    tone={perm.granted ? 'success' : 'neutral'}
                    tier={perm.granted ? 'tinted' : 'neutral'}
                    surface="white"
                    title={`${perm.apiKey}${perm.hint ? ` (${perm.hint})` : ''}`}
                  >
                    {perm.label}: {perm.granted ? 'Có' : 'Không'}
                  </StatusBadge>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </section>

      {/* Khối 2: Thành viên Team & BA */}
      <section className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Users size={16} strokeWidth={1.5} className="text-[#52525B] dark:text-zinc-400" />
            <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-[#111111] dark:text-zinc-100">
              Thành viên Team & Người giao việc (BA)
            </h2>
          </div>
          <span className="text-[12px] tabular-nums text-[#71717A] dark:text-zinc-400">
            {config.members.length} dev · {config.baUsers.length} BA (lưu tại ~/.dev-orchestrator)
          </span>
        </div>

        <div className="rounded-[14px] bg-[#F5F5F5] p-4 space-y-4 dark:bg-zinc-900">
          {/* Jira User Search */}
          <div className="space-y-2">
            <label
              htmlFor="leader-user-search"
              className="block text-[12px] font-medium text-[#52525B] dark:text-zinc-300"
            >
              Tìm user trên Jira Data Center (theo username hoặc họ tên)
            </label>
            <div className="relative">
              <Search
                size={15}
                strokeWidth={1.5}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[#71717A]"
              />
              <input
                id="leader-user-search"
                type="text"
                value={userQuery}
                onChange={(e) => setUserQuery(e.target.value)}
                placeholder="Nhập ít nhất 2 ký tự (VD: minh, hanh.ba...)"
                className="h-9 w-full rounded-lg border border-[#E2E2E2] bg-white pl-9 pr-3 text-[13px] text-[#111111] outline-none focus:border-[#1D8BF1] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              />
            </div>

            {searchingUsers ? (
              <p className="text-[12px] text-[#71717A]">Đang tìm user trên Jira...</p>
            ) : userSearchErr ? (
              <p className="text-[12px] text-[#B91C1C] dark:text-red-400">{userSearchErr}</p>
            ) : userResults.length > 0 ? (
              <div className="max-h-48 divide-y divide-[#EBEBEB] overflow-y-auto rounded-lg border border-[#EBEBEB] bg-white dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-950">
                {userResults.map((user) => (
                  <div key={user.username} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <div className="min-w-0">
                      <p className="truncate text-[13px] font-medium text-[#111111] dark:text-zinc-100">
                        {user.displayName}
                      </p>
                      <p className="truncate text-[11.5px] text-[#71717A]">@{user.username}</p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button type="button" onClick={() => addMember(user)} className="btn btn-soft !h-7 !px-2.5 !text-[12px]">
                        <Plus size={13} strokeWidth={1.5} />
                        Thành viên
                      </button>
                      <button type="button" onClick={() => addBaUser(user)} className="btn btn-white !h-7 !px-2.5 !text-[12px]">
                        <Plus size={13} strokeWidth={1.5} />
                        BA
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : userQuery.trim().length >= 2 ? (
              <p className="text-[12px] text-[#71717A]">Không thấy user khớp "{userQuery.trim()}" trên Jira.</p>
            ) : null}

            {/* Fallback thêm tay nhanh nếu offline */}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <input
                type="text"
                value={manualUsername}
                onChange={(e) => setManualUsername(e.target.value)}
                placeholder="Hoặc nhập username thủ công"
                className="h-8 w-44 rounded-lg border border-[#E2E2E2] bg-white px-2.5 text-[12.5px] text-[#111111] outline-none focus:border-[#1D8BF1] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              />
              <input
                type="text"
                value={manualDisplayName}
                onChange={(e) => setManualDisplayName(e.target.value)}
                placeholder="Tên hiển thị (tuỳ chọn)"
                className="h-8 w-48 rounded-lg border border-[#E2E2E2] bg-white px-2.5 text-[12.5px] text-[#111111] outline-none focus:border-[#1D8BF1] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
              />
              <button type="button" onClick={() => handleAddManual('member')} className="btn btn-soft !h-8 !px-3 !text-[12px]">
                + Thêm Thành viên
              </button>
              <button type="button" onClick={() => handleAddManual('ba')} className="btn btn-white !h-8 !px-3 !text-[12px]">
                + Thêm BA
              </button>
            </div>
          </div>

          <div className="grid gap-4 border-t border-[#EBEBEB] pt-3.5 lg:grid-cols-2 dark:border-zinc-800">
            {/* Danh sách Members */}
            <div className="space-y-2">
              <p className="text-[12.5px] font-medium text-[#111111] dark:text-zinc-100">
                Thành viên thực thi ({config.members.length})
              </p>
              {config.members.length === 0 ? (
                <p className="rounded-lg border border-dashed border-[#D4D4D8] bg-white/70 p-3 text-[12px] text-[#71717A] dark:border-zinc-700 dark:bg-zinc-950/50">
                  Chưa chọn thành viên nào. Board sẽ tự gom theo người đang giữ task trong Active Sprint.
                </p>
              ) : (
                <div className="space-y-1.5">
                  {config.members.map((member) => (
                    <div
                      key={member.username}
                      className="flex flex-wrap items-center gap-2 rounded-lg border border-[#EBEBEB] bg-white px-3 py-2 dark:border-zinc-800 dark:bg-zinc-950"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-[13px] font-medium text-[#111111] dark:text-zinc-100">
                          {member.displayName}
                        </p>
                        <p className="truncate text-[11.5px] text-[#71717A]">@{member.username}</p>
                      </div>
                      <input
                        type="text"
                        aria-label={`Vai trò của ${member.displayName}`}
                        value={member.role}
                        placeholder="Vai trò (BE/FE)"
                        onChange={(e) => updateMemberField(member.username, { role: e.target.value })}
                        className="h-7 w-24 rounded-md border border-[#E2E2E2] bg-[#FAFAFA] px-2 text-[12px] text-[#111111] outline-none focus:border-[#1D8BF1] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                      />
                      <label className="flex items-center gap-1 text-[11.5px] text-[#71717A]">
                        <input
                          type="number"
                          min={1}
                          max={24}
                          step={0.5}
                          aria-label={`Mục tiêu giờ/ngày của ${member.displayName}`}
                          value={member.dailyTargetHours}
                          onChange={(e) => {
                            const val = Number(e.target.value)
                            if (Number.isFinite(val) && val > 0 && val <= 24) {
                              updateMemberField(member.username, { dailyTargetHours: val })
                            }
                          }}
                          className="h-7 w-14 rounded-md border border-[#E2E2E2] bg-[#FAFAFA] px-1.5 text-right text-[12px] tabular-nums text-[#111111] outline-none focus:border-[#1D8BF1] dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                        />
                        <span>h/ngày</span>
                      </label>
                      <button
                        type="button"
                        aria-label={`Xóa ${member.displayName}`}
                        onClick={() => removeMember(member.username)}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#71717A] transition-colors hover:bg-[#FEE2E2] hover:text-[#B91C1C]"
                      >
                        <Trash2 size={14} strokeWidth={1.5} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Danh sách BA */}
            <div className="space-y-2">
              <p className="text-[12.5px] font-medium text-[#111111] dark:text-zinc-100">
                Danh sách BA nguồn Triage ({config.baUsers.length})
              </p>
              {config.baUsers.length === 0 ? (
                <p className="rounded-lg border border-dashed border-[#D4D4D8] bg-white/70 p-3 text-[12px] text-[#71717A] dark:border-zinc-700 dark:bg-zinc-950/50">
                  Chưa chọn BA (hoặc dùng Triage JQL bên dưới để lọc task chưa phân bổ).
                </p>
              ) : (
                <div className="space-y-1.5">
                  {config.baUsers.map((ba) => (
                    <div
                      key={ba.username}
                      className="flex items-center justify-between gap-2 rounded-lg border border-[#EBEBEB] bg-white px-3 py-2 dark:border-zinc-800 dark:bg-zinc-950"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-[13px] font-medium text-[#111111] dark:text-zinc-100">
                          {ba.displayName}
                        </p>
                        <p className="truncate text-[11.5px] text-[#71717A]">@{ba.username}</p>
                      </div>
                      <button
                        type="button"
                        aria-label={`Xóa BA ${ba.displayName}`}
                        onClick={() => removeBaUser(ba.username)}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#71717A] transition-colors hover:bg-[#FEE2E2] hover:text-[#B91C1C]"
                      >
                        <Trash2 size={14} strokeWidth={1.5} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Khối 3: Ngưỡng cảnh báo & Triage JQL */}
      <section className="space-y-2.5">
        <div className="flex items-center gap-2">
          <Wrench size={16} strokeWidth={1.5} className="text-[#52525B] dark:text-zinc-400" />
          <h2 className="text-[14px] font-semibold tracking-[-0.01em] text-[#111111] dark:text-zinc-100">
            Ngưỡng cảnh báo & Triage JQL
          </h2>
        </div>

        <div className="rounded-[14px] bg-[#F5F5F5] p-4 space-y-4 dark:bg-zinc-900">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {[
              {
                key: 'staleInProgressDays' as const,
                label: 'Treo In Progress (ngày)',
                min: 1,
                max: 60,
              },
              {
                key: 'staleReviewDays' as const,
                label: 'Treo Chờ kiểm (ngày)',
                min: 1,
                max: 60,
              },
              {
                key: 'overloadTaskCount' as const,
                label: 'Ngưỡng quá tải (số task)',
                min: 1,
                max: 50,
              },
              {
                key: 'overloadRemainingHours' as const,
                label: 'Ngưỡng quá tải (giờ Remaining)',
                min: 1,
                max: 200,
              },
              {
                key: 'dailyLogworkTargetHours' as const,
                label: 'Mục tiêu logwork/ngày (giờ)',
                min: 1,
                max: 24,
              },
            ].map((field) => (
              <label key={field.key} className="block space-y-1">
                <span className="block text-[12px] text-[#52525B] dark:text-zinc-400">{field.label}</span>
                <input
                  type="number"
                  min={field.min}
                  max={field.max}
                  value={config.thresholds[field.key]}
                  onChange={(e) => {
                    const num = Number(e.target.value)
                    if (!Number.isFinite(num)) return
                    setConfig({
                      ...config,
                      thresholds: { ...config.thresholds, [field.key]: num },
                    })
                    setDirty(true)
                  }}
                  className="h-9 w-full rounded-lg border border-[#E2E2E2] bg-white px-3 text-[13px] tabular-nums text-[#111111] outline-none focus:border-[#1D8BF1] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
                />
              </label>
            ))}
          </div>

          <div className="border-t border-[#EBEBEB] pt-3.5 dark:border-zinc-800">
            <label
              htmlFor="leader-triage-jql"
              className="block text-[12px] font-medium text-[#52525B] dark:text-zinc-300"
            >
              Triage JQL Override (tùy chọn — để trống để dùng bộ lọc BA mặc định)
            </label>
            <input
              id="leader-triage-jql"
              type="text"
              value={config.triageJqlOverride}
              onChange={(e) => {
                setConfig({ ...config, triageJqlOverride: e.target.value })
                setDirty(true)
              }}
              placeholder='VD: project = "ERP" AND status = "Ready for Dev" AND assignee is EMPTY ORDER BY created DESC'
              className="mt-1 h-9 w-full rounded-lg border border-[#E2E2E2] bg-white px-3 font-mono text-[12px] text-[#111111] outline-none focus:border-[#1D8BF1] dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100"
            />
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              disabled={saving}
              onClick={() => void persistConfig(config)}
              className="btn btn-black"
            >
              <Check size={14} strokeWidth={1.75} />
              {saving ? 'Đang lưu...' : 'Lưu cấu hình Leader Mode'}
            </button>
          </div>
        </div>
      </section>
    </div>
  )
}
