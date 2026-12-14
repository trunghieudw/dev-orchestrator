import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Activity, Bell, BellOff, Check, Clock, ListChecks, Monitor, Radio, RefreshCw, type LucideIcon } from 'lucide-react'
import { errorText, getJiraSyncConfig, getJiraSyncStatus, putJiraSyncConfig, triggerJiraSync } from '../api/client'
import {
  JIRA_SYNC_CONFIG_EVENT,
  JIRA_SYNC_EVENT_TYPE_LABEL,
  JIRA_SYNC_INTERVAL_OPTIONS,
  JIRA_SYNC_STATUS_REFRESH_MS,
  SYNC_TONE_DOT_CLASS,
  buildDndTogglePatch,
  describeCadence,
  describeSyncState,
  dispatchJiraSyncConfigSaved,
  saveConfigOptimistic,
  toggleEventType,
  triggerReasonText,
} from '../jira-sync-settings'
import { parseSyncConfig } from '../live-sync'
import { JIRA_SYNC_EVENT_TYPES, type JiraSyncConfig, type JiraSyncConfigPatch, type JiraSyncStatus } from '../types'
import { SlidingTabs } from './SlidingTabs'

type Props = {
  reloadKey: number
  onNotify: (message: string, tone: 'ok' | 'err') => void
}

type TriggerNote = { text: string; accepted: boolean }

function RowShell({
  icon: Icon,
  title,
  subtitle,
  children,
}: {
  icon: LucideIcon
  title: ReactNode
  subtitle: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-3.5 sm:flex-nowrap">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#EAEAEA] text-[#111111]">
        <Icon size={18} strokeWidth={1.5} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[13.5px] font-medium text-[#111111]">{title}</div>
        <div className="text-[12px] text-[#71717A]">{subtitle}</div>
      </div>
      {children}
    </div>
  )
}

function ToggleButton({
  label,
  pressed,
  disabled,
  onToggle,
}: {
  label: string
  pressed: boolean
  disabled?: boolean
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onToggle}
      className={`btn shrink-0 ${pressed ? 'btn-primary' : 'btn-soft'}`}
    >
      {pressed ? 'Đang bật' : 'Đang tắt'}
    </button>
  )
}

export function JiraSyncSettingsSection({ reloadKey, onNotify }: Props) {
  const [config, setConfig] = useState<JiraSyncConfig | null>(null)
  const [status, setStatus] = useState<JiraSyncStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [triggering, setTriggering] = useState(false)
  const [triggerNote, setTriggerNote] = useState<TriggerNote | null>(null)
  const [now, setNow] = useState(() => Date.now())

  // Giữ onNotify mới nhất mà không làm load() chạy lại khi parent render.
  const notifyRef = useRef(onNotify)
  notifyRef.current = onNotify
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const refreshStatus = useCallback(async () => {
    try {
      const next = await getJiraSyncStatus()
      if (mountedRef.current) setStatus(next)
    } catch {
      // Lỗi refresh định kỳ: giữ trạng thái cũ, không spam thông báo.
    }
    if (mountedRef.current) setNow(Date.now())
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    const [configResult, statusResult] = await Promise.allSettled([getJiraSyncConfig(), getJiraSyncStatus()])
    if (!mountedRef.current) return
    if (configResult.status === 'fulfilled') {
      setConfig(configResult.value)
    } else {
      notifyRef.current(errorText(configResult.reason), 'err')
    }
    if (statusResult.status === 'fulfilled') setStatus(statusResult.value)
    setNow(Date.now())
    setLoading(false)
  }, [])

  useEffect(() => {
    void load()
  }, [load, reloadKey])

  // Đồng bộ nút DND khi nơi khác (vd. Sidebar) lưu cấu hình: chỉ lấy `dnd`, không đè các trường đang lưu dở.
  useEffect(() => {
    const onConfigEvent = (event: Event) => {
      const parsed = parseSyncConfig((event as CustomEvent<unknown>).detail)
      if (!parsed) return
      setConfig((prev) => (prev ? (prev.dnd === parsed.dnd ? prev : { ...prev, dnd: parsed.dnd }) : parsed))
    }
    window.addEventListener(JIRA_SYNC_CONFIG_EVENT, onConfigEvent)
    return () => window.removeEventListener(JIRA_SYNC_CONFIG_EVENT, onConfigEvent)
  }, [])

  useEffect(() => {
    const timer = window.setInterval(() => void refreshStatus(), JIRA_SYNC_STATUS_REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [refreshStatus])

  async function save(patch: JiraSyncConfigPatch, okMessage?: string) {
    if (!config || saving) return
    setSaving(true)
    const result = await saveConfigOptimistic({
      current: config,
      patch,
      apply: (next) => {
        if (mountedRef.current) setConfig(next)
      },
      save: putJiraSyncConfig,
      onSaved: (saved) => dispatchJiraSyncConfigSaved(saved),
    })
    if (!mountedRef.current) return
    setSaving(false)
    if (!result.ok) {
      notifyRef.current(errorText(result.error), 'err')
      return
    }
    if (result.skipped) return
    if (okMessage) notifyRef.current(okMessage, 'ok')
    if (patch.enabled !== undefined || patch.intervalSec !== undefined) void refreshStatus()
  }

  async function runTrigger() {
    if (triggering) return
    setTriggering(true)
    setTriggerNote(null)
    try {
      const result = await triggerJiraSync()
      if (!mountedRef.current) return
      setStatus(result.status)
      setNow(Date.now())
      setTriggerNote({ text: triggerReasonText(result), accepted: result.accepted })
    } catch (triggerError) {
      if (mountedRef.current) notifyRef.current(errorText(triggerError), 'err')
    } finally {
      if (mountedRef.current) setTriggering(false)
    }
  }

  const heading = (
    <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-[13px] font-medium text-[#52525B]">Đồng bộ Jira & Thông báo</h2>
      {config ? (
        <button
          type="button"
          aria-pressed={config.dnd}
          disabled={saving}
          onClick={() =>
            void save(buildDndTogglePatch(config), config.dnd ? 'Đã tắt chế độ Im lặng' : 'Đã bật chế độ Im lặng (DND)')
          }
          className={`btn btn-xs ${config.dnd ? 'btn-primary' : 'btn-soft'}`}
          title={
            config.dnd
              ? 'Đang im lặng: tắt popup Windows (Chuông trong app vẫn nhận thay đổi)'
              : 'Tạm tắt popup Windows (Chuông trong app vẫn nhận thay đổi)'
          }
        >
          {config.dnd ? <BellOff size={13} strokeWidth={1.75} /> : <Bell size={13} strokeWidth={1.75} />}
          {config.dnd ? 'Đang im lặng (DND)' : 'Im lặng (DND)'}
        </button>
      ) : null}
    </div>
  )

  if (!config) {
    return (
      <section>
        {heading}
        {loading ? (
          <div className="rounded-[14px] bg-[#F5F5F5] px-4 py-3.5 text-[13px] text-[#71717A]">Đang tải cấu hình đồng bộ...</div>
        ) : (
          <div className="rounded-[14px] border border-dashed border-[#D4D4D8] px-5 py-6 text-center">
            <p className="text-[13px] text-[#71717A]">Không đọc được cấu hình đồng bộ Jira.</p>
            <button type="button" onClick={() => void load()} className="btn btn-soft mt-3">
              Thử lại
            </button>
          </div>
        )}
      </section>
    )
  }

  const state = status ? describeSyncState(status, now) : null
  const isDesktop = typeof window !== 'undefined' && Boolean(window.devOrchestratorDesktop?.notifyJiraSync)

  return (
    <section>
      {heading}
      <div className="divide-y divide-[#EBEBEB] rounded-[14px] bg-[#F5F5F5]">
        <RowShell
          icon={Activity}
          title={
            <span className="inline-flex items-center gap-1.5" aria-live="polite">
              <span className={`dot ${state ? SYNC_TONE_DOT_CLASS[state.tone] : 'dot-neutral'}`} />
              {state ? state.label : 'Chưa có trạng thái'}
            </span>
          }
          subtitle={
            <>
              {state?.detail ? <span className="block">{state.detail}</span> : null}
              {status && (status.state === 'idle' || status.state === 'polling' || status.state === 'backoff') ? (
                <span className="block">{describeCadence(status)}</span>
              ) : null}
              {triggerNote ? (
                <span className={`block ${triggerNote.accepted ? 'text-[#52525B]' : 'text-[#B45309]'}`} role="status">
                  {triggerNote.text}
                </span>
              ) : null}
            </>
          }
        >
          <button type="button" disabled={triggering} onClick={() => void runTrigger()} className="btn btn-soft shrink-0">
            <RefreshCw size={14} strokeWidth={1.75} className={triggering ? 'animate-spin' : undefined} />
            Đồng bộ ngay
          </button>
        </RowShell>

        <RowShell
          icon={Radio}
          title="Live Sync"
          subtitle="Tự kiểm tra thay đổi trên Jira theo chu kỳ và làm mới ngầm danh sách task"
        >
          <ToggleButton
            label="Live Sync"
            pressed={config.enabled}
            disabled={saving}
            onToggle={() => void save({ enabled: !config.enabled }, config.enabled ? 'Đã tắt Live Sync' : 'Đã bật Live Sync')}
          />
        </RowShell>

        <RowShell icon={Clock} title="Chu kỳ đồng bộ" subtitle="Khi cửa sổ bị ẩn, server tự giãn nhịp còn 3–5 phút">
          <SlidingTabs
            variant="pill"
            value={String(config.intervalSec)}
            onChange={(nextValue) => {
              const option = JIRA_SYNC_INTERVAL_OPTIONS.find((item) => String(item.value) === nextValue)
              if (option) void save({ intervalSec: option.value }, `Đã đặt chu kỳ ${option.label}`)
            }}
            ariaLabel="Chu kỳ đồng bộ"
            className="shrink-0"
            options={JIRA_SYNC_INTERVAL_OPTIONS.map((option) => ({
              id: String(option.value),
              label: option.label,
              disabled: saving,
            }))}
          />
        </RowShell>

        <RowShell
          icon={Monitor}
          title="Thông báo Windows"
          subtitle={
            isDesktop
              ? 'Hiện popup góc màn hình Windows khi ẩn app. Tắt mục này không ảnh hưởng Chuông thông báo trong app.'
              : 'Chỉ áp dụng cho app desktop. Thay đổi Jira vẫn luôn được lưu trong Chuông thông báo.'
          }
        >
          <ToggleButton
            label="Thông báo Windows"
            pressed={config.desktopNotifications}
            disabled={saving}
            onToggle={() =>
              void save(
                { desktopNotifications: !config.desktopNotifications },
                config.desktopNotifications ? 'Đã tắt thông báo Windows' : 'Đã bật thông báo Windows',
              )
            }
          />
        </RowShell>

        <div className="px-4 py-3.5">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#EAEAEA] text-[#111111]">
              <ListChecks size={18} strokeWidth={1.5} />
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-[13.5px] font-medium text-[#111111]">Loại sự kiện muốn nhận</p>
              <p className="text-[12px] text-[#71717A]">Áp dụng cho cả Chuông thông báo trong app và popup Windows</p>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-1.5" role="group" aria-label="Loại sự kiện muốn nhận">
            {JIRA_SYNC_EVENT_TYPES.map((type) => {
              const on = config.notifyEventTypes.includes(type)
              return (
                <button
                  key={type}
                  type="button"
                  aria-pressed={on}
                  disabled={saving}
                  onClick={() => void save({ notifyEventTypes: toggleEventType(config.notifyEventTypes, type) })}
                  className={`inline-flex h-7 items-center gap-1 rounded-full border px-2.5 text-[12px] font-medium ${
                    on
                      ? 'border-[#111111] bg-[#111111] text-white'
                      : 'border-[#E4E4E7] bg-white text-[#3F3F46] hover:bg-[#EAEAEA]'
                  }`}
                >
                  {on ? <Check size={12} strokeWidth={2} /> : null}
                  {JIRA_SYNC_EVENT_TYPE_LABEL[type]}
                </button>
              )
            })}
          </div>
          {config.notifyEventTypes.length === 0 ? (
            <p className="mt-2 text-[12px] text-[#B45309]">
              Chưa chọn loại nào: sẽ không có toast nào được gửi, danh sách task vẫn được làm mới ngầm.
            </p>
          ) : null}
          {config.dnd ? (
            <p className="mt-2 text-[12px] text-[#71717A]">
              Đang bật Im lặng (DND): tạm tắt popup Windows; mọi thay đổi vẫn được lưu trong Chuông thông báo.
            </p>
          ) : null}
        </div>
      </div>
    </section>
  )
}
