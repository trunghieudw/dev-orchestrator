import { useEffect, useRef, useState } from 'react'
import { getJiraSyncConfig, getJiraSyncStatus, postJiraSyncVisibility, triggerJiraSync } from '../api/client'
import {
  JIRA_SYNC_CONFIG_EVENT,
  PIPELINE_CUSTOM_EVENT,
  SYNC_STREAM_URL,
  createFocusTriggerGate,
  createLiveSyncConnection,
  createVisibilityTracker,
  isDemoStatus,
  parseSyncConfig,
  parseSyncStatus,
  shouldSkipTrigger,
  toDesktopNotifyPayload,
  type LiveSyncConnectionState,
} from '../live-sync'
import type { JiraSyncConfig, JiraSyncEventsPayload, JiraSyncStatus } from '../types'
import type { DesktopJiraNotifyPayload, DesktopJiraNotifyResult } from './useDesktopBridge'

export type UseJiraLiveSyncOptions = {
  /** Gọi mỗi khi nhận payload `jira:sync-events` hợp lệ (để làm mới ngầm inbox, banner...). */
  onSyncEvents?: (payload: JiraSyncEventsPayload) => void
  /** Hàm gửi thông báo Windows của useDesktopBridge; bỏ trống khi không chạy trong desktop shell. */
  notifyDesktop?: (payload: DesktopJiraNotifyPayload) => Promise<DesktopJiraNotifyResult | null>
}

export type UseJiraLiveSyncResult = {
  status: JiraSyncStatus | null
  connection: LiveSyncConnectionState
  lastEvents: JiraSyncEventsPayload | null
  config: JiraSyncConfig | null
}

const realTimers = {
  setTimeout: (callback: () => void, ms: number): unknown => window.setTimeout(callback, ms),
  clearTimeout: (handle: unknown) => window.clearTimeout(handle as number),
}

export function useJiraLiveSync(options: UseJiraLiveSyncOptions = {}): UseJiraLiveSyncResult {
  const [status, setStatus] = useState<JiraSyncStatus | null>(null)
  const [connection, setConnection] = useState<LiveSyncConnectionState>('connecting')
  const [lastEvents, setLastEvents] = useState<JiraSyncEventsPayload | null>(null)
  const [config, setConfig] = useState<JiraSyncConfig | null>(null)

  const onSyncEventsRef = useRef(options.onSyncEvents)
  onSyncEventsRef.current = options.onSyncEvents
  const notifyDesktopRef = useRef(options.notifyDesktop)
  notifyDesktopRef.current = options.notifyDesktop
  const statusRef = useRef<JiraSyncStatus | null>(null)
  const configRef = useRef<JiraSyncConfig | null>(null)

  // Stream SSE + trạng thái ban đầu.
  useEffect(() => {
    let active = true
    const applyStatus = (next: JiraSyncStatus) => {
      if (!active) return
      statusRef.current = next
      setStatus(next)
      if (isDemoStatus(next)) setConnection('demo')
    }

    void getJiraSyncStatus()
      .then((raw) => {
        const parsed = parseSyncStatus(raw)
        if (parsed) applyStatus(parsed)
      })
      .catch(() => {
        // Server chưa sẵn sàng; frame đầu của SSE sẽ mang trạng thái.
      })

    if (typeof EventSource === 'undefined') {
      return () => {
        active = false
      }
    }

    const conn = createLiveSyncConnection({
      url: SYNC_STREAM_URL,
      createEventSource: (url) => new EventSource(url),
      timers: realTimers,
      onStatus: applyStatus,
      onPipelineEvent: (type, data) => {
        if (!active) return
        window.dispatchEvent(new CustomEvent(PIPELINE_CUSTOM_EVENT, { detail: { type, data } }))
      },
      onConnectionChange: (next) => {
        if (active) setConnection(isDemoStatus(statusRef.current) ? 'demo' : next)
      },
      onSyncEvents: (payload) => {
        if (!active) return
        setLastEvents(payload)
        onSyncEventsRef.current?.(payload)
        const notify = notifyDesktopRef.current
        const desktopPayload = notify ? toDesktopNotifyPayload(payload, configRef.current) : null
        if (notify && desktopPayload) {
          // Main process tự quyết định theo focus/DND; renderer chỉ chuyển tiếp.
          void notify(desktopPayload).catch(() => null)
        }
      },
    })
    conn.connect()
    return () => {
      active = false
      conn.close()
    }
  }, [])

  // Cấu hình thông báo: tải lúc mount và đồng bộ khi Settings lưu.
  useEffect(() => {
    let active = true
    const applyConfig = (next: JiraSyncConfig) => {
      if (!active) return
      configRef.current = next
      setConfig(next)
    }
    void getJiraSyncConfig()
      .then((raw) => {
        const parsed = parseSyncConfig(raw)
        if (parsed) applyConfig(parsed)
      })
      .catch(() => {
        // Giữ null: chưa có config thì không gửi thông báo desktop.
      })
    const onConfigEvent = (event: Event) => {
      const parsed = parseSyncConfig((event as CustomEvent<unknown>).detail)
      if (parsed) applyConfig(parsed)
    }
    window.addEventListener(JIRA_SYNC_CONFIG_EVENT, onConfigEvent)
    return () => {
      active = false
      window.removeEventListener(JIRA_SYNC_CONFIG_EVENT, onConfigEvent)
    }
  }, [])

  // Visibility / focus → POST visibility và trigger (throttle 25s ở client).
  useEffect(() => {
    let active = true
    const visibility = createVisibilityTracker()
    const gate = createFocusTriggerGate()
    const desktopVisibility = window.devOrchestratorDesktop?.onWindowVisibility
    // Trong desktop shell, main process tự POST visibility (kể cả khi ẩn xuống tray). Renderer không gửi nữa vì
    // cửa sổ tạo với show:false vẫn báo document.visibilityState === 'visible' ở lần tải đầu → ghi đè sai trạng thái.
    const mainOwnsVisibility = typeof desktopVisibility === 'function'

    const sendVisibility = (visible: boolean) => {
      if (mainOwnsVisibility) return
      if (!visibility.next(visible)) return
      void postJiraSyncVisibility(visible)
        .then((raw) => {
          const parsed = parseSyncStatus(raw)
          if (!active || !parsed) return
          statusRef.current = parsed
          setStatus(parsed)
        })
        .catch(() => {
          visibility.fail(visible)
        })
    }

    const triggerOnFocus = () => {
      if (shouldSkipTrigger(statusRef.current, configRef.current)) return
      if (!gate.tryAcquire(Date.now())) return
      void triggerJiraSync()
        .then((result) => {
          if (!active) return
          if (!result.accepted && typeof result.retryAfterSec === 'number' && result.retryAfterSec > 0) {
            gate.blockUntil(Date.now() + result.retryAfterSec * 1000)
          }
          const parsed = parseSyncStatus(result.status)
          if (parsed) {
            statusRef.current = parsed
            setStatus(parsed)
          }
        })
        .catch(() => {
          // Bỏ qua: lần poll định kỳ của server vẫn chạy.
        })
    }

    const onVisibilityChange = () => {
      const visible = document.visibilityState === 'visible'
      sendVisibility(visible)
      if (visible && document.hasFocus()) triggerOnFocus()
    }
    const onFocus = () => {
      sendVisibility(true)
      triggerOnFocus()
    }

    sendVisibility(document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', onFocus)
    const offDesktop = mainOwnsVisibility
      ? desktopVisibility((visible) => {
          if (!active || typeof visible !== 'boolean') return
          if (visible) triggerOnFocus()
        })
      : () => undefined

    return () => {
      active = false
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', onFocus)
      offDesktop()
    }
  }, [])

  return { status, connection, lastEvents, config }
}
