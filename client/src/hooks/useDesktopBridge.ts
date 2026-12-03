import { useCallback, useEffect, useRef, useState } from 'react'
import { toSafeHttpUrl } from '../utils/safe-url'

export type DesktopUpdateChannel = 'stable' | 'beta'

export type DesktopSettings = {
  schemaVersion: number
  autoLaunch: boolean
  startHidden: boolean
  updateChannel: DesktopUpdateChannel
  lastBootedVersion: string
}

export type DesktopUpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'floor-blocked'
  | 'error'

export type DesktopUpdateInfo = {
  status: DesktopUpdateStatus
  channel: DesktopUpdateChannel
  currentVersion: string
  availableVersion: string | null
  releaseNotes: string | null
  releaseDate: string | null
  downloadPercent: number
  floorStatus: 'ok' | 'manual_upgrade_required' | 'unsupported' | null
  floorReason: string | null
  downloadUrl: string | null
  blockedReason: string | null
  error: string | null
  checkedAt: string | null
}

type DesktopBridgeGlobal = {
  isDesktop: true
  getSettings: () => Promise<DesktopSettings>
  updateSettings: (patch: {
    autoLaunch?: boolean
    startHidden?: boolean
    updateChannel?: DesktopUpdateChannel
  }) => Promise<DesktopSettings>
  getUpdateState: () => Promise<DesktopUpdateInfo>
  checkForUpdates: () => Promise<DesktopUpdateInfo>
  downloadUpdate: () => Promise<DesktopUpdateInfo>
  installUpdate: () => Promise<{ blocked: boolean; reason: string | null }>
  openExternal: (url: string) => Promise<void>
  openHomeDir: () => Promise<void>
  retryBoot: () => Promise<void>
  onUpdateState: (listener: (state: DesktopUpdateInfo) => void) => () => void
  onQuickNote: (listener: () => void) => () => void
  onOpenUpdateModal: (listener: () => void) => () => void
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
  updateSettings: (patch: {
    autoLaunch?: boolean
    startHidden?: boolean
    updateChannel?: DesktopUpdateChannel
  }) => Promise<DesktopSettings | null>
  openExternal: (url: string) => Promise<void>
}

export function useDesktopBridge(options?: { onQuickNote?: () => void }): UseDesktopBridgeResult {
  const api = typeof window !== 'undefined' ? window.devOrchestratorDesktop : undefined
  const isDesktop = Boolean(api?.isDesktop)
  const [settings, setSettings] = useState<DesktopSettings | null>(null)
  const [updateState, setUpdateState] = useState<DesktopUpdateInfo | null>(null)
  const [updateModalOpen, setUpdateModalOpen] = useState(false)
  const onQuickNoteRef = useRef(options?.onQuickNote)
  onQuickNoteRef.current = options?.onQuickNote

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

    return () => {
      active = false
      offUpdate()
      offQuickNote()
      offOpenModal()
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

  const updateSettings = useCallback(
    async (patch: { autoLaunch?: boolean; startHidden?: boolean; updateChannel?: DesktopUpdateChannel }) => {
      if (!api) return null
      const next = await api.updateSettings(patch)
      setSettings(next)
      return next
    },
    [api],
  )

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

  const hasBadge = Boolean(
    updateState &&
      (updateState.status === 'available' ||
        updateState.status === 'downloading' ||
        updateState.status === 'downloaded' ||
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
    updateSettings,
    openExternal,
  }
}
