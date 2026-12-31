import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { ArrowDownToLine, Calendar, Clock, GitBranch, History, Keyboard, ListChecks, RefreshCw, ShieldCheck, SlidersHorizontal, Zap, type LucideIcon } from 'lucide-react'
import { errorText, getDailyConfig, putDailyConfig } from '../api/client'
import { QUICK_CAPTURE_HOTKEY_OPTIONS, type DesktopUpdateChannel, type UseDesktopBridgeResult } from '../hooks/useDesktopBridge'
import { formatRelativeUpdateTime, resolveAboutUpdateCheckOutcome } from '../utils/desktop-update'
import type { DailyConfig, LeaderCapabilities } from '../types'
import { GitLabSettingsCard } from './GitLabSettingsCard'
import { GoogleBridgeSettingsSection } from './GoogleBridgeSettingsSection'
import { JiraSyncSettingsSection } from './JiraSyncSettingsSection'
import { LeaderSettingsSection } from './LeaderSettingsSection'
import { McpOrchestratorSettingsSection } from './McpOrchestratorSettingsSection'
import { RepoRuntimeSettingsSection } from './RepoRuntimeSettingsSection'
import { SelectDropdown } from './SelectDropdown'
import { SlidingTabs } from './SlidingTabs'
import { WorkflowPolicySettingsSection } from './WorkflowPolicySettingsSection'

type Props = {
  reloadKey: number
  desktop?: UseDesktopBridgeResult
  onOpenEditor: () => void
  onOpenUpdateModal?: () => void
  onSaved: () => void
  onNotify: (message: string, tone: 'ok' | 'err') => void
  onLeaderCapabilitiesChanged?: (capabilities: LeaderCapabilities) => void
}

type SettingRowItem = {
  id: string
  icon: LucideIcon
  title: string
  subtitle: string
  summary: string
  ctaLabel: string
  disabled?: boolean
  onClick: () => void
}

const DAY_NAMES = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7']

type SettingsTab = 'logwork' | 'sync' | 'repos' | 'leader' | 'workflow' | 'google' | 'mcp'

const SETTINGS_TAB_KEY = 'orchestrator-settings-tab'

const SETTINGS_TABS: ReadonlyArray<{ id: SettingsTab; label: string; subtitle: string }> = [
  {
    id: 'logwork',
    label: 'Logwork tự động',
    subtitle: 'Mục tiêu 9h/ngày, lịch chạy tự động, quy tắc estimate và ngày bỏ qua.',
  },
  {
    id: 'sync',
    label: 'Đồng bộ & Thông báo',
    subtitle: 'Theo dõi thay đổi trên Jira, chu kỳ đồng bộ ngầm và thông báo Windows.',
  },
  {
    id: 'repos',
    label: 'Repo & AI Runtime',
    subtitle: 'Cấu hình lệnh Build / Unit Test / Start / Health URL cho kickoff-prompt tự kiểm thử.',
  },
  {
    id: 'leader',
    label: 'Leader Mode',
    subtitle: 'Quản lý Team Hub, thành viên nhóm, nguồn BA và ngưỡng cảnh báo.',
  },
  {
    id: 'workflow',
    label: 'Quy trình Enterprise',
    subtitle: 'Cấu hình nhánh chuẩn Staging/Hotfix, tag QC/Prod, cutoff và Deployment Manifest.',
  },
  {
    id: 'google',
    label: 'Google Bridge',
    subtitle: 'OAuth 2.0 PKCE, ánh xạ Google Sheets Backlog / Docs Spec và Zero-Leak Cloud Sanitizer.',
  },
  {
    id: 'mcp',
    label: 'Agent Loop & MCP',
    subtitle: 'Antigravity MCP Bridge (6 tools), Git worktree cô lập, lịch hẹn và duyệt bài học 1-click.',
  },
]

// Nhớ tab cuối theo từng người xem; storage có thể bị chặn nên luôn try/catch.
function readStoredTab(): SettingsTab {
  try {
    const raw = localStorage.getItem(SETTINGS_TAB_KEY)
    if (raw === 'sync' || raw === 'repos' || raw === 'leader' || raw === 'workflow' || raw === 'google' || raw === 'mcp') return raw
    return 'logwork'
  } catch {
    return 'logwork'
  }
}

function storeTab(tab: SettingsTab) {
  try {
    localStorage.setItem(SETTINGS_TAB_KEY, tab)
  } catch {
    // Không lưu được thì thôi, lần sau mở lại tab mặc định.
  }
}

function formatWorkDays(days: number[]): string {
  if (days.length === 0) return 'Chưa chọn ngày làm việc'
  return [...days]
    .sort((a, b) => a - b)
    .map((day) => DAY_NAMES[day] ?? String(day))
    .join(', ')
}

function SettingRowList({ rows }: { rows: SettingRowItem[] }) {
  return (
    <div className="divide-y divide-[#EBEBEB] rounded-[14px] bg-[#F5F5F5]">
      {rows.map((row) => (
        <div key={row.id} className="flex flex-wrap items-center gap-3 px-4 py-3.5 sm:flex-nowrap">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#EAEAEA] text-[#111111]">
            <row.icon size={18} strokeWidth={1.5} />
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13.5px] font-medium text-[#111111]">{row.title}</p>
            <p className="truncate text-[12px] text-[#71717A]">{row.subtitle}</p>
          </div>
          <span className="shrink-0 text-[12.5px] tabular-nums text-[#52525B]">{row.summary}</span>
          <button type="button" disabled={row.disabled} onClick={row.onClick} className="btn btn-soft shrink-0">
            {row.ctaLabel}
          </button>
        </div>
      ))}
    </div>
  )
}

export function AutoConfigSettingsPage({
  reloadKey,
  desktop,
  onOpenEditor,
  onOpenUpdateModal,
  onSaved,
  onNotify,
  onLeaderCapabilitiesChanged,
}: Props) {
  const [config, setConfig] = useState<DailyConfig | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [tab, setTab] = useState<SettingsTab>(readStoredTab)

  function selectTab(next: SettingsTab) {
    if (next === tab) return
    setTab(next)
    storeTab(next)
  }

  const load = useCallback(async () => {
    setLoading(true)
    try {
      setConfig(await getDailyConfig())
    } catch (loadError) {
      onNotify(errorText(loadError), 'err')
    } finally {
      setLoading(false)
    }
  }, [onNotify])

  useEffect(() => {
    void load()
  }, [load, reloadKey])

  async function savePartial(partial: Partial<DailyConfig>, message: string) {
    if (!config || saving) return
    const next = { ...config, ...partial }
    setSaving(true)
    try {
      await putDailyConfig(next)
      setConfig(next)
      onNotify(message, 'ok')
      onSaved()
    } catch (saveError) {
      onNotify(errorText(saveError), 'err')
    } finally {
      setSaving(false)
    }
  }

  function renderLogworkPanel(config: DailyConfig) {
    const blocksSummary = config.workBlocks.map((block) => `${block.start}–${block.end}`).join(', ')
    const safetyOnCount = [config.requireActivityForAutoSubmit, config.respectRemainingEstimate].filter(Boolean).length
    const autoModeLabel = config.autoMode === 'auto_submit' ? 'Tự ghi Jira' : 'Chỉ nhắc'

    const scheduleRows: SettingRowItem[] = [
      {
        id: 'target',
        icon: Clock,
        title: 'Mục tiêu logwork mỗi ngày',
        subtitle: 'Dùng để chia giờ tự động, cảnh báo thiếu giờ và tính chuỗi Streak',
        summary: `${config.dailyTargetHours}h / ngày`,
        ctaLabel: 'Chỉnh sửa',
        onClick: onOpenEditor,
      },
      {
        id: 'blocks',
        icon: SlidersHorizontal,
        title: 'Khung giờ làm việc',
        subtitle: blocksSummary || 'Chưa thiết lập khung giờ',
        summary: `${config.workBlocks.length} khung`,
        ctaLabel: 'Quản lý',
        onClick: onOpenEditor,
      },
      {
        id: 'workdays',
        icon: Calendar,
        title: 'Ngày làm việc trong tuần',
        subtitle: formatWorkDays(config.workDays),
        summary: `${config.workDays.length} of 7 bật`,
        ctaLabel: 'Chỉnh sửa',
        onClick: onOpenEditor,
      },
    ]

    const automationRows: SettingRowItem[] = [
      {
        id: 'auto-enabled',
        icon: Zap,
        title: 'Lịch chạy tự động',
        subtitle: `Kích hoạt lúc ${config.triggerTime} · Chế độ: ${autoModeLabel}`,
        summary: config.autoEnabled ? 'Đang bật' : 'Đang tắt',
        ctaLabel: config.autoEnabled ? 'Tắt' : 'Bật',
        disabled: saving,
        onClick: () =>
          void savePartial(
            { autoEnabled: !config.autoEnabled },
            !config.autoEnabled ? 'Đã bật lịch tự động' : 'Đã tắt lịch tự động',
          ),
      },
      {
        id: 'safety',
        icon: ShieldCheck,
        title: 'Quy tắc an toàn & chế độ Auto',
        subtitle: 'Yêu cầu có hoạt động trước khi tự ghi · Giữ không vượt remaining estimate',
        summary: `${safetyOnCount} of 2 bật`,
        ctaLabel: 'Chỉnh sửa',
        onClick: onOpenEditor,
      },
      {
        id: 'estimate-mode',
        icon: ListChecks,
        title: 'Cách trừ estimate & Task dự phòng',
        subtitle: config.fallbackTaskKey ? `Task dự phòng khi vượt estimate: ${config.fallbackTaskKey}` : 'Chưa đặt task dự phòng',
        summary: config.defaultAdjustEstimate,
        ctaLabel: 'Chỉnh sửa',
        onClick: onOpenEditor,
      },
    ]

    return (
      <div className="space-y-6">
        <section>
          <h2 className="mb-2.5 text-[13px] font-medium text-[#52525B]">Mục tiêu & Khung giờ</h2>
          <SettingRowList rows={scheduleRows} />
        </section>

        <section>
          <h2 className="mb-2.5 text-[13px] font-medium text-[#52525B]">Tự động hóa & Jira</h2>
          <SettingRowList rows={automationRows} />
        </section>

        <section>
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <h2 className="text-[13px] font-medium text-[#52525B]">Task cố định mỗi ngày</h2>
            {config.fixedTasks.length > 0 ? (
              <button type="button" onClick={onOpenEditor} className="btn btn-xs btn-soft">
                + Thêm / Sửa
              </button>
            ) : null}
          </div>
          {config.fixedTasks.length === 0 ? (
            <div className="rounded-[14px] border border-dashed border-[#D4D4D8] px-5 py-6 text-center">
              <p className="text-[13px] font-medium text-[#3F3F46]">Chưa có task cố định nào</p>
              <p className="mt-1 text-[12px] text-[#71717A]">
                Thêm các đầu việc lặp lại hằng ngày (như Daily Standup hoặc Review) để tự chèn vào draft.
              </p>
              <button type="button" onClick={onOpenEditor} className="btn btn-soft mt-3">
                Thêm task cố định
              </button>
            </div>
          ) : (
            <div className="divide-y divide-[#EBEBEB] rounded-[14px] bg-[#F5F5F5]">
              {config.fixedTasks.map((task, index) => (
                <div key={`${task.issueKey}-${index}`} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:flex-nowrap">
                  <span className="inline-flex h-6 shrink-0 items-center rounded-md border border-[#E4E4E7] bg-white px-2 font-mono text-[12px] font-medium text-[#27272A]">
                    {task.issueKey}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[13px] text-[#3F3F46]">
                    {task.comment.trim() || 'Task cố định mỗi ngày'}
                  </span>
                  <span className="shrink-0 text-[12.5px] tabular-nums text-[#52525B]">{task.minutes} phút</span>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() =>
                      void savePartial(
                        { fixedTasks: config.fixedTasks.filter((_, itemIndex) => itemIndex !== index) },
                        `Đã xóa ${task.issueKey} khỏi task cố định`,
                      )
                    }
                    className="btn btn-xs btn-ghost shrink-0"
                  >
                    Xóa
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        <section>
          <h2 className="mb-2.5 text-[13px] font-medium text-[#52525B]">Git Author & Ngày bỏ qua</h2>
          <div className="space-y-3">
            <SettingRowList
              rows={[
                {
                  id: 'git-author',
                  icon: GitBranch,
                  title: 'Git Author lọc commit',
                  subtitle: config.gitAuthor.trim()
                    ? `Đang lọc commit theo tác giả: ${config.gitAuthor.trim()}`
                    : 'Đang dùng mặc định theo git config user.email trên từng repo',
                  summary: config.gitAuthor.trim() ? 'Tùy chỉnh' : 'Mặc định',
                  ctaLabel: 'Chỉnh sửa',
                  onClick: onOpenEditor,
                },
              ]}
            />

            {config.skipDates.length === 0 ? (
              <div className="rounded-[14px] border border-dashed border-[#D4D4D8] px-5 py-6 text-center">
                <p className="text-[13px] font-medium text-[#3F3F46]">Chưa có ngày bỏ qua nào</p>
                <p className="mt-1 text-[12px] text-[#71717A]">
                  Ngày nghỉ phép hoặc ngày lễ đặt tại đây sẽ không bị nhắc thiếu 9h và không làm đứt chuỗi Streak.
                </p>
                <button type="button" onClick={onOpenEditor} className="btn btn-soft mt-3">
                  Thêm ngày bỏ qua
                </button>
              </div>
            ) : (
              <div className="rounded-[14px] bg-[#F5F5F5] px-4 py-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-[13.5px] font-medium text-[#111111]">Danh sách ngày bỏ qua</p>
                    <p className="text-[12px] text-[#71717A]">Bấm × trên từng ngày để gỡ nhanh</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-[12.5px] tabular-nums text-[#52525B]">{config.skipDates.length} ngày</span>
                    <button type="button" onClick={onOpenEditor} className="btn btn-soft">
                      Thêm ngày
                    </button>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {config.skipDates.map((item) => (
                    <button
                      key={item}
                      type="button"
                      disabled={saving}
                      onClick={() =>
                        void savePartial(
                          { skipDates: config.skipDates.filter((value) => value !== item) },
                          `Đã gỡ ngày bỏ qua ${item}`,
                        )
                      }
                      className="inline-flex h-6 items-center rounded-full border border-[#E4E4E7] bg-white px-2.5 text-[12px] font-medium tabular-nums text-[#3F3F46] hover:bg-[#EAEAEA]"
                    >
                      {item} ×
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>
      </div>
    )
  }

  let logworkPanel: ReactNode
  if (loading && !config) {
    logworkPanel = <p className="text-[13px] text-[#71717A]">Đang tải cấu hình...</p>
  } else if (!config) {
    logworkPanel = (
      <div className="rounded-[14px] border border-dashed border-[#D4D4D8] px-5 py-6 text-center">
        <p className="text-[13px] text-[#71717A]">Không đọc được cấu hình Daily Logwork.</p>
        <button type="button" onClick={() => void load()} className="btn btn-soft mt-3">
          Thử lại
        </button>
      </div>
    )
  } else {
    logworkPanel = renderLogworkPanel(config)
  }

  const activeTab = SETTINGS_TABS.find((item) => item.id === tab) ?? SETTINGS_TABS[0]!
  const showFullEditorBtn = tab === 'logwork' && Boolean(config)

  return (
    <div className="scroll-stable h-full overflow-y-auto bg-white dark:bg-zinc-950">
      <div className="mx-auto max-w-[820px] px-8 py-8">
        <header>
          <div className="space-y-1">
            <div className="flex min-h-[36px] items-center justify-between gap-4">
              <h1 className="truncate text-[24px] font-medium tracking-tight text-[#09090B] dark:text-zinc-50">
                Cấu hình Auto 9h
              </h1>
              <button
                type="button"
                onClick={onOpenEditor}
                disabled={!showFullEditorBtn}
                tabIndex={showFullEditorBtn ? 0 : -1}
                aria-hidden={!showFullEditorBtn}
                className={`btn btn-primary shrink-0 transition-opacity duration-150 ${
                  showFullEditorBtn ? 'opacity-100' : 'pointer-events-none opacity-0'
                }`}
              >
                Mở trình chỉnh đầy đủ
              </button>
            </div>
            <p className="min-h-[20px] truncate text-[13px] text-[#71717A] dark:text-zinc-400" title={activeTab.subtitle}>
              {activeTab.subtitle}
            </p>
          </div>

          <SlidingTabs
            variant="underline"
            value={tab}
            onChange={selectTab}
            ariaLabel="Nhóm cấu hình"
            className="mt-4"
            options={SETTINGS_TABS.map((item) => ({
              id: item.id,
              label: item.label,
              controls: `settings-panel-${item.id}`,
            }))}
          />
        </header>

        {/* Khoảng thở 16px chuẩn Grok Build; giữ các panel luôn mounted để không mất dữ liệu đang nhập. */}
        <div className="mt-4">
          <div
            id="settings-panel-logwork"
            role="tabpanel"
            hidden={tab !== 'logwork'}
            className={tab === 'logwork' ? 'settings-panel-active' : undefined}
          >
            {logworkPanel}
          </div>
          <div
            id="settings-panel-sync"
            role="tabpanel"
            hidden={tab !== 'sync'}
            className={tab === 'sync' ? 'settings-panel-active space-y-5' : undefined}
          >
            <JiraSyncSettingsSection reloadKey={reloadKey} onNotify={onNotify} />
            {desktop?.isDesktop && desktop.settings ? (
              <>
                <section className="rounded-[14px] bg-[#F5F5F5] p-4 dark:bg-zinc-900">
                  <div className="flex flex-wrap items-center justify-between gap-3 sm:flex-nowrap">
                    <div className="flex min-w-0 items-center gap-3">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#EAEAEA] text-[#111111] dark:bg-zinc-800 dark:text-zinc-100">
                        <Keyboard size={18} strokeWidth={1.5} />
                      </div>
                      <div className="min-w-0">
                        <p className="text-[13.5px] font-medium text-[#111111] dark:text-zinc-100">
                          Phím tắt Quick Note toàn cục (Desktop)
                        </p>
                        <p className="text-[12px] text-[#71717A] dark:text-zinc-400">
                          Mở cửa sổ Quick Note đè lên IDE mà không kéo cửa sổ chính; nhấn Esc để trả focus lại.
                        </p>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2.5">
                      <button
                        type="button"
                        role="switch"
                        aria-label="Bật phím tắt Quick Capture toàn cục"
                        aria-checked={desktop.settings.quickCaptureEnabled !== false}
                        onClick={() => {
                          const nextVal = !(desktop.settings?.quickCaptureEnabled !== false)
                          void desktop.updateSettings({ quickCaptureEnabled: nextVal }).then(() => {
                            onNotify(nextVal ? 'Đã bật phím tắt Quick Capture toàn cục' : 'Đã tắt phím tắt Quick Capture toàn cục', 'ok')
                          })
                        }}
                        className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                          desktop.settings.quickCaptureEnabled !== false ? 'bg-[#111111] dark:bg-white' : 'bg-[#D4D4D8] dark:bg-zinc-700'
                        }`}
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform dark:bg-zinc-950 ${
                            desktop.settings.quickCaptureEnabled !== false ? 'translate-x-[18px]' : 'translate-x-[3px]'
                          }`}
                        />
                      </button>
                      <div className="w-[185px]">
                        <SelectDropdown
                          value={desktop.settings.quickCaptureHotkey || 'CommandOrControl+Alt+N'}
                          disabled={desktop.settings.quickCaptureEnabled === false}
                          ariaLabel="Chọn phím tắt Quick Capture toàn cục"
                          options={QUICK_CAPTURE_HOTKEY_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
                          onChange={(nextHotkey) => {
                            void desktop.updateSettings({ quickCaptureHotkey: nextHotkey }).then(() => {
                              onNotify(`Đã đổi phím tắt Quick Capture sang ${nextHotkey.replace('CommandOrControl', 'Ctrl')}`, 'ok')
                            })
                          }}
                        />
                      </div>
                    </div>
                  </div>
                </section>

                <section className="rounded-[14px] border border-[#E4E4E7] bg-[#FAFAFA] p-4 dark:border-[#27272A] dark:bg-[#18181B]">
                  <div className="flex flex-wrap items-start justify-between gap-3 sm:flex-nowrap">
                    <div className="flex min-w-0 items-center gap-3">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#EAEAEA] text-[#111111] dark:bg-[#27272A] dark:text-[#FAFAFA]">
                        <ArrowDownToLine size={18} strokeWidth={1.5} />
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-[13.5px] font-medium text-[#09090B] dark:text-[#FAFAFA]">
                            Cập nhật ứng dụng &amp; Kênh phát hành
                          </p>
                          {desktop.updateState?.currentVersion ? (
                            <span className="rounded-full border border-[#E4E4E7] bg-white px-2 py-0.5 font-mono text-[11px] tabular-nums text-[#3F3F46] dark:border-[#27272A] dark:bg-[#09090B] dark:text-zinc-300">
                              v{desktop.updateState.currentVersion}
                            </span>
                          ) : null}
                        </div>
                        <p className="mt-0.5 text-[12px] tabular-nums text-[#71717A] dark:text-zinc-400">
                          Kiểm tra gần nhất:{' '}
                          {formatRelativeUpdateTime(desktop.updateState?.lastCheckedAt ?? desktop.updateState?.checkedAt)}
                          {' · '}
                          {desktop.settings.updateChannel === 'beta'
                            ? 'Beta nhận bản thử nghiệm sớm'
                            : 'Stable khuyến nghị ổn định hằng ngày'}
                        </p>
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <SlidingTabs
                        variant="pill"
                        value={desktop.settings.updateChannel}
                        ariaLabel="Chọn kênh cập nhật trong cài đặt"
                        onChange={(nextChannel) => {
                          const val = nextChannel as DesktopUpdateChannel
                          void desktop.updateSettings({ updateChannel: val }).then(() => {
                            onNotify(`Đã chuyển sang kênh ${val === 'beta' ? 'Beta' : 'Stable'}`, 'ok')
                          })
                        }}
                        options={[
                          { id: 'stable', label: 'Stable' },
                          { id: 'beta', label: 'Beta' },
                        ]}
                      />
                      {onOpenUpdateModal ? (
                        <button type="button" onClick={onOpenUpdateModal} className="btn btn-xs">
                          <History size={13} strokeWidth={1.5} />
                          <span>Xem lịch sử phiên bản</span>
                        </button>
                      ) : null}
                      <button
                        type="button"
                        disabled={checkingUpdate || desktop.updateState?.status === 'checking'}
                        onClick={() => {
                          setCheckingUpdate(true)
                          void desktop
                            .checkForUpdates()
                            .then((next) => {
                              const outcome = resolveAboutUpdateCheckOutcome(next)
                              if (outcome === 'notify-latest') {
                                onNotify('Bạn đang dùng phiên bản mới nhất', 'ok')
                              } else if (outcome === 'open-modal') {
                                onOpenUpdateModal?.()
                              } else if (outcome === 'notify-error-and-open') {
                                onNotify(next?.error || 'Không kiểm tra được cập nhật', 'err')
                              }
                            })
                            .catch((err) => onNotify(errorText(err), 'err'))
                            .finally(() => setCheckingUpdate(false))
                        }}
                        className="btn btn-primary btn-xs"
                      >
                        <RefreshCw
                          size={12.5}
                          strokeWidth={1.5}
                          className={
                            checkingUpdate || desktop.updateState?.status === 'checking'
                              ? 'animate-spin motion-reduce:animate-none'
                              : ''
                          }
                        />
                        <span>{checkingUpdate || desktop.updateState?.status === 'checking' ? 'Đang kiểm tra...' : 'Kiểm tra cập nhật'}</span>
                      </button>
                    </div>
                  </div>
                </section>
              </>
            ) : null}
          </div>
          <div
            id="settings-panel-repos"
            role="tabpanel"
            hidden={tab !== 'repos'}
            className={tab === 'repos' ? 'settings-panel-active' : undefined}
          >
            <RepoRuntimeSettingsSection reloadKey={reloadKey} onNotify={onNotify} />
          </div>
          <div
            id="settings-panel-leader"
            role="tabpanel"
            hidden={tab !== 'leader'}
            className={tab === 'leader' ? 'settings-panel-active' : undefined}
          >
            <LeaderSettingsSection
              reloadKey={reloadKey}
              onNotify={onNotify}
              onCapabilitiesChanged={onLeaderCapabilitiesChanged}
            />
          </div>
          <div
            id="settings-panel-workflow"
            role="tabpanel"
            hidden={tab !== 'workflow'}
            className={tab === 'workflow' ? 'settings-panel-active space-y-4' : 'space-y-4'}
          >
            <GitLabSettingsCard reloadKey={reloadKey} onNotify={onNotify} onSaved={onSaved} />
            <WorkflowPolicySettingsSection
              reloadKey={reloadKey}
              onNotify={onNotify}
              onPolicyChanged={onSaved}
            />
          </div>
          <div
            id="settings-panel-google"
            role="tabpanel"
            hidden={tab !== 'google'}
            className={tab === 'google' ? 'settings-panel-active space-y-4' : 'space-y-4'}
          >
            <GoogleBridgeSettingsSection
              reloadKey={reloadKey}
              onNotify={onNotify}
              onChanged={onSaved}
            />
          </div>
          <div
            id="settings-panel-mcp"
            role="tabpanel"
            hidden={tab !== 'mcp'}
            className={tab === 'mcp' ? 'settings-panel-active space-y-4' : 'space-y-4'}
          >
            <McpOrchestratorSettingsSection
              reloadKey={reloadKey}
              onNotify={onNotify}
              onChanged={onSaved}
            />
          </div>
        </div>
      </div>
    </div>
  )
}
