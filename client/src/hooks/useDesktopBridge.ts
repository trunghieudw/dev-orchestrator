import { useCallback, useEffect, useRef, useState } from 'react'
import type { JiraSyncEventType } from '../types'
import { toSafeHttpUrl } from '../utils/safe-url'

/** Payload renderer → main (`desktop:jira-sync-notify`). Main process validate lại toàn bộ. */
export type DesktopJiraNotifyPayload = {
  desktopNotifications: boolean
  dnd: boolean
  coalesced: boolean
  summary: string | null
  /** Chỉ các event có `notify === true`, tối đa 20. */
  events: Array<{ type: JiraSyncEventType; issueKey: string; issueSummary: string; message: string }>
}

export type DesktopJiraNotifyResult = {
  shown: number
  suppressed: null | 'disabled' | 'dnd' | 'focused' | 'unsupported' | 'empty'
}

export type DesktopUpdateChannel = 'stable' | 'beta'

export type DesktopSettings = {
  schemaVersion: number
  autoLaunch: boolean
  startHidden: boolean
  updateChannel: DesktopUpdateChannel
  lastBootedVersion: string
  justUpdatedFromVersion?: string | null
  quickCaptureEnabled: boolean
  quickCaptureHotkey: string
}

export const QUICK_CAPTURE_HOTKEY_OPTIONS = [
  { value: 'CommandOrControl+Alt+N', label: 'Ctrl + Alt + N (Mặc định)' },
  { value: 'Alt+Shift+N', label: 'Alt + Shift + N' },
  { value: 'CommandOrControl+Shift+J', label: 'Ctrl + Shift + J' },
  { value: 'CommandOrControl+Alt+Space', label: 'Ctrl + Alt + Space' },
] as const

export type DesktopUpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'deferred-busy'
  | 'floor-blocked'
  | 'error'

export type DesktopUpdateInfo = {
  status: DesktopUpdateStatus
  channel: DesktopUpdateChannel
  currentVersion: string
  availableVersion: string | null
  latestVersion?: string | null
  releaseNotes: string | null
  releaseDate: string | null
  downloadPercent: number
  percent?: number
  transferredBytes?: number
  totalBytes?: number
  bytesPerSecond?: number
  sha512Verified?: boolean
  isVersionFloorBlocked?: boolean
  minimumSupportedVersion?: string | null
  activeSubmissionsCount?: number
  floorStatus: 'ok' | 'manual_upgrade_required' | 'unsupported' | null
  floorReason: string | null
  downloadUrl: string | null
  blockedReason: string | null
  error: string | null
  checkedAt: string | null
  lastCheckedAt?: string | null
  justUpdatedFromVersion?: string | null
  deferredUntilQuit?: boolean
}

type DesktopBridgeGlobal = {
  isDesktop: true
  getSettings: () => Promise<DesktopSettings>
  updateSettings: (patch: {
    autoLaunch?: boolean
    startHidden?: boolean
    updateChannel?: DesktopUpdateChannel
    quickCaptureEnabled?: boolean
    quickCaptureHotkey?: string
  }) => Promise<DesktopSettings>
  getUpdateState: () => Promise<DesktopUpdateInfo>
  checkForUpdates: () => Promise<DesktopUpdateInfo>
  downloadUpdate: () => Promise<DesktopUpdateInfo>
  installUpdate: () => Promise<{ blocked: boolean; reason: string | null }>
  installLaterOnQuit?: () => Promise<DesktopUpdateInfo>
  dismissJustUpdated?: () => Promise<DesktopUpdateInfo>
  openExternal: (url: string) => Promise<void>
  openHomeDir: () => Promise<void>
  retryBoot: () => Promise<void>
  openQuickCapture?: () => Promise<void>
  hideQuickCapture?: () => Promise<void>
  notifyNotesChanged?: () => Promise<void>
  getGoogleVaultMeta?: () => Promise<{
    hasStoredTokens: boolean
    encryptionAvailable: boolean
    email: string | null
    scopes: string[]
    expiresAt: string | null
    connectedAt: string | null
  }>
  clearGoogleVault?: () => Promise<{ ok: boolean }>
  onUpdateState: (listener: (state: DesktopUpdateInfo) => void) => () => void
  onQuickNote: (listener: () => void) => () => void
  onOpenUpdateModal: (listener: () => void) => () => void
  // Jira Live Sync — tuỳ chọn để tương thích bản desktop cũ chưa có bridge này.
  notifyJiraSync?: (payload: DesktopJiraNotifyPayload) => Promise<DesktopJiraNotifyResult>
  onOpenIssue?: (listener: (issueKey: string) => void) => () => void
  onWindowVisibility?: (listener: (visible: boolean) => void) => () => void
  onNotesChanged?: (listener: () => void) => () => void
  onFocusQuickCapture?: (listener: () => void) => () => void
}

declare global {
  interface Window {
    devOrchestratorDesktop?: DesktopBridgeGlobal
  }
}

export type UseDesktopBridgeResult = {
  isDesktop: boolean
  settings: DesktopSettings | null
  updateState: DesktopUpdateInfo | null
  hasBadge: boolean
  updateModalOpen: boolean
  setUpdateModalOpen: (open: boolean) => void
  checkForUpdates: () => Promise<DesktopUpdateInfo | null>
  downloadUpdate: () => Promise<DesktopUpdateInfo | null>
  installUpdate: () => Promise<{ blocked: boolean; reason: string | null }>
  installLaterOnQuit: () => Promise<DesktopUpdateInfo | null>
  dismissJustUpdatedBanner: () => Promise<DesktopUpdateInfo | null>
  updateSettings: (patch: {
    autoLaunch?: boolean
    startHidden?: boolean
    updateChannel?: DesktopUpdateChannel
    quickCaptureEnabled?: boolean
    quickCaptureHotkey?: string
  }) => Promise<DesktopSettings | null>
  openExternal: (url: string) => Promise<void>
  hideQuickCapture: () => Promise<void>
  openQuickCapture: () => Promise<void>
  notifyNotesChanged: () => Promise<void>
  /** Gửi thông báo Windows qua Electron; `null` khi không chạy trong desktop shell. */
  notifyJiraSync: (payload: DesktopJiraNotifyPayload) => Promise<DesktopJiraNotifyResult | null>
}

const ISSUE_KEY_RE = /^[A-Z][A-Z0-9]+-\d+$/

export function useDesktopBridge(options?: {
  onQuickNote?: () => void
  onOpenIssue?: (issueKey: string) => void
  onNotesChanged?: () => void
  onFocusQuickCapture?: () => void
}): UseDesktopBridgeResult {
  const api = typeof window !== 'undefined' ? window.devOrchestratorDesktop : undefined
  const isDesktop = Boolean(api?.isDesktop)
  const [settings, setSettings] = useState<DesktopSettings | null>(null)
  const [updateState, setUpdateState] = useState<DesktopUpdateInfo | null>(null)
  const [updateModalOpen, setUpdateModalOpen] = useState(false)
  const onQuickNoteRef = useRef(options?.onQuickNote)
  onQuickNoteRef.current = options?.onQuickNote
  const onOpenIssueRef = useRef(options?.onOpenIssue)
  onOpenIssueRef.current = options?.onOpenIssue
  const onNotesChangedRef = useRef(options?.onNotesChanged)
  onNotesChangedRef.current = options?.onNotesChanged
  const onFocusQuickCaptureRef = useRef(options?.onFocusQuickCapture)
  onFocusQuickCaptureRef.current = options?.onFocusQuickCapture

  useEffect(() => {
    if (!api) return
    let active = true

    void Promise.all([api.getSettings().catch(() => null), api.getUpdateState().catch(() => null)]).then(
      ([initialSettings, initialUpdate]) => {
        if (!active) return
        if (initialSettings) setSettings(initialSettings)
        if (initialUpdate) setUpdateState(initialUpdate)
      },
    )

    const offUpdate = api.onUpdateState((next) => {
      if (active) setUpdateState(next)
    })
    const offQuickNote = api.onQuickNote(() => {
      onQuickNoteRef.current?.()
    })
    const offOpenModal = api.onOpenUpdateModal(() => {
      if (active) setUpdateModalOpen(true)
    })
    const offOpenIssue =
      api.onOpenIssue?.((issueKey) => {
        const key = typeof issueKey === 'string' ? issueKey.trim().toUpperCase() : ''
        if (active && ISSUE_KEY_RE.test(key)) onOpenIssueRef.current?.(key)
      }) ?? (() => undefined)
    const offNotesChanged =
      api.onNotesChanged?.(() => {
        if (active) onNotesChangedRef.current?.()
      }) ?? (() => undefined)
    const offFocusQuickCapture =
      api.onFocusQuickCapture?.(() => {
        if (active) onFocusQuickCaptureRef.current?.()
      }) ?? (() => undefined)

    return () => {
      active = false
      offUpdate()
      offQuickNote()
      offOpenModal()
      offOpenIssue()
      offNotesChanged()
      offFocusQuickCapture()
    }
  }, [api])

  const checkForUpdates = useCallback(async () => {
    if (!api) return null
    const next = await api.checkForUpdates()
    setUpdateState(next)
    return next
  }, [api])

  const downloadUpdate = useCallback(async () => {
    if (!api) return null
    const next = await api.downloadUpdate()
    setUpdateState(next)
    return next
  }, [api])

  const installUpdate = useCallback(async () => {
    if (!api) return { blocked: false, reason: null }
    return api.installUpdate()
  }, [api])

  const installLaterOnQuit = useCallback(async () => {
    if (!api?.installLaterOnQuit) {
      setUpdateState((prev) => (prev ? { ...prev, deferredUntilQuit: true } : prev))
      return null
    }
    const next = await api.installLaterOnQuit()
    setUpdateState(next)
    return next
  }, [api])

  const dismissJustUpdatedBanner = useCallback(async () => {
    if (!api?.dismissJustUpdated) {
      setUpdateState((prev) => (prev ? { ...prev, justUpdatedFromVersion: null } : prev))
      return null
    }
    const next = await api.dismissJustUpdated()
    setUpdateState(next)
    return next
  }, [api])

  const updateSettings = useCallback(
    async (patch: {
      autoLaunch?: boolean
      startHidden?: boolean
      updateChannel?: DesktopUpdateChannel
      quickCaptureEnabled?: boolean
      quickCaptureHotkey?: string
    }) => {
      if (!api) return null
      const next = await api.updateSettings(patch)
      setSettings(next)
      return next
    },
    [api],
  )

  const hideQuickCapture = useCallback(async () => {
    if (!api?.hideQuickCapture) return
    await api.hideQuickCapture().catch(() => undefined)
  }, [api])

  const openQuickCapture = useCallback(async () => {
    if (!api?.openQuickCapture) return
    await api.openQuickCapture().catch(() => undefined)
  }, [api])

  const notifyNotesChanged = useCallback(async () => {
    if (!api?.notifyNotesChanged) return
    await api.notifyNotesChanged().catch(() => undefined)
  }, [api])

  const openExternal = useCallback(
    async (url: string) => {
      const safeUrl = toSafeHttpUrl(url)
      if (!safeUrl) return
      if (api) {
        await api.openExternal(safeUrl)
        return
      }
      window.open(safeUrl, '_blank', 'noopener,noreferrer')
    },
    [api],
  )

  const notifyJiraSync = useCallback(
    async (payload: DesktopJiraNotifyPayload) => {
      if (!api?.notifyJiraSync) return null
      try {
        return await api.notifyJiraSync(payload)
      } catch {
        return null
      }
    },
    [api],
  )

  const hasBadge = Boolean(
    updateState &&
      (updateState.status === 'available' ||
        updateState.status === 'downloading' ||
        updateState.status === 'downloaded' ||
        updateState.status === 'deferred-busy' ||
        updateState.status === 'floor-blocked'),
  )

  return {
    isDesktop,
    settings,
    updateState,
    hasBadge,
    updateModalOpen,
    setUpdateModalOpen,
    checkForUpdates,
    downloadUpdate,
    installUpdate,
    installLaterOnQuit,
    dismissJustUpdatedBanner,
    updateSettings,
    openExternal,
    hideQuickCapture,
    openQuickCapture,
    notifyNotesChanged,
    notifyJiraSync,
  }
}
