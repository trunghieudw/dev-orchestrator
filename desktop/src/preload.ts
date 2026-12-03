import { contextBridge, ipcRenderer } from 'electron'
import type { DesktopSettings, UpdateChannel } from './settings'
import type { DesktopUpdateInfo } from './updater'

export type DesktopBridgeApi = {
  isDesktop: true
  getSettings: () => Promise<DesktopSettings>
  updateSettings: (patch: {
    autoLaunch?: boolean
    startHidden?: boolean
    updateChannel?: UpdateChannel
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

const bridge: DesktopBridgeApi = {
  isDesktop: true,
  getSettings: () => ipcRenderer.invoke('desktop:get-settings'),
  updateSettings: (patch) => ipcRenderer.invoke('desktop:update-settings', patch),
  getUpdateState: () => ipcRenderer.invoke('desktop:get-update-state'),
  checkForUpdates: () => ipcRenderer.invoke('desktop:check-updates'),
  downloadUpdate: () => ipcRenderer.invoke('desktop:download-update'),
  installUpdate: () => ipcRenderer.invoke('desktop:install-update'),
  openExternal: (url) => ipcRenderer.invoke('desktop:open-external', url),
  openHomeDir: () => ipcRenderer.invoke('desktop:open-home-dir'),
  retryBoot: () => ipcRenderer.invoke('desktop:retry-boot'),
  onUpdateState: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: DesktopUpdateInfo) => listener(state)
    ipcRenderer.on('desktop:update-state', handler)
    return () => ipcRenderer.removeListener('desktop:update-state', handler)
  },
  onQuickNote: (listener) => {
    const handler = () => listener()
    ipcRenderer.on('desktop:quick-note', handler)
    return () => ipcRenderer.removeListener('desktop:quick-note', handler)
  },
  onOpenUpdateModal: (listener) => {
    const handler = () => listener()
    ipcRenderer.on('desktop:open-update-modal', handler)
    return () => ipcRenderer.removeListener('desktop:open-update-modal', handler)
  },
}

contextBridge.exposeInMainWorld('devOrchestratorDesktop', bridge)
