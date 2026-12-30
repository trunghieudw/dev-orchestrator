import { contextBridge, ipcRenderer } from 'electron'
import type { DesktopSettings, UpdateChannel } from './settings'
import type { DesktopUpdateInfo } from './updater'

// Preload chạy với sandbox: true nên KHÔNG require được module cục bộ như './jira-notify'.
// Các hằng số dưới đây PHẢI khớp với jira-notify.ts (có unit test chống lệch).
const JIRA_NOTIFY_CHANNEL = 'desktop:jira-sync-notify'
const OPEN_ISSUE_CHANNEL = 'desktop:open-issue'
const WINDOW_VISIBILITY_CHANNEL = 'desktop:window-visibility'
const NOTES_CHANGED_CHANNEL = 'desktop:notes-changed'
const FOCUS_QUICK_CAPTURE_CHANNEL = 'desktop:focus-quick-capture'
const ISSUE_KEY_RE = /^[A-Z][A-Z0-9]+-[0-9]+$/
const MAX_ISSUE_KEY_LENGTH = 32

export type DesktopJiraNotifyPayload = {
  desktopNotifications: boolean
  dnd: boolean
  coalesced: boolean
  summary: string | null
  events: Array<{ type: string; issueKey: string; issueSummary: string; message: string }>
}

export type DesktopJiraNotifyResult = {
  shown: number
  suppressed: null | 'disabled' | 'dnd' | 'focused' | 'unsupported' | 'empty'
}

export type DesktopSettingsPatch = {
  autoLaunch?: boolean
  startHidden?: boolean
  updateChannel?: UpdateChannel
  quickCaptureEnabled?: boolean
  quickCaptureHotkey?: string
}

export type DesktopGoogleVaultMeta = {
  hasStoredTokens: boolean
  encryptionAvailable: boolean
  email: string | null
  scopes: string[]
  expiresAt: string | null
  connectedAt: string | null
}

export type DesktopBridgeApi = {
  isDesktop: true
  getSettings: () => Promise<DesktopSettings>
  updateSettings: (patch: DesktopSettingsPatch) => Promise<DesktopSettings>
  getUpdateState: () => Promise<DesktopUpdateInfo>
  checkForUpdates: () => Promise<DesktopUpdateInfo>
  downloadUpdate: () => Promise<DesktopUpdateInfo>
  installUpdate: () => Promise<{ blocked: boolean; reason: string | null }>
  installLaterOnQuit: () => Promise<DesktopUpdateInfo>
  dismissJustUpdated: () => Promise<DesktopUpdateInfo>
  openExternal: (url: string) => Promise<void>
  openHomeDir: () => Promise<void>
  retryBoot: () => Promise<void>
  openQuickCapture: () => Promise<void>
  hideQuickCapture: () => Promise<void>
  notifyNotesChanged: () => Promise<void>
  getGoogleVaultMeta: () => Promise<DesktopGoogleVaultMeta>
  clearGoogleVault: () => Promise<{ ok: boolean }>
  onUpdateState: (listener: (state: DesktopUpdateInfo) => void) => () => void
  onQuickNote: (listener: () => void) => () => void
  onOpenUpdateModal: (listener: () => void) => () => void
  notifyJiraSync: (payload: DesktopJiraNotifyPayload) => Promise<DesktopJiraNotifyResult>
  onOpenIssue: (listener: (issueKey: string) => void) => () => void
  onWindowVisibility: (listener: (visible: boolean) => void) => () => void
  onNotesChanged: (listener: () => void) => () => void
  onFocusQuickCapture: (listener: () => void) => () => void
}

const bridge: DesktopBridgeApi = {
  isDesktop: true,
  getSettings: () => ipcRenderer.invoke('desktop:get-settings'),
  updateSettings: (patch) => ipcRenderer.invoke('desktop:update-settings', patch),
  getUpdateState: () => ipcRenderer.invoke('desktop:get-update-state'),
  checkForUpdates: () => ipcRenderer.invoke('desktop:check-updates'),
  downloadUpdate: () => ipcRenderer.invoke('desktop:download-update'),
  installUpdate: () => ipcRenderer.invoke('desktop:install-update'),
  installLaterOnQuit: () => ipcRenderer.invoke('desktop:install-later'),
  dismissJustUpdated: () => ipcRenderer.invoke('desktop:dismiss-just-updated'),
  openExternal: (url) => ipcRenderer.invoke('desktop:open-external', url),
  openHomeDir: () => ipcRenderer.invoke('desktop:open-home-dir'),
  retryBoot: () => ipcRenderer.invoke('desktop:retry-boot'),
  openQuickCapture: () => ipcRenderer.invoke('desktop:open-quick-capture'),
  hideQuickCapture: () => ipcRenderer.invoke('desktop:hide-quick-capture'),
  notifyNotesChanged: () => ipcRenderer.invoke(NOTES_CHANGED_CHANNEL),
  getGoogleVaultMeta: () => ipcRenderer.invoke('desktop:google-vault-get-meta'),
  clearGoogleVault: () => ipcRenderer.invoke('desktop:google-vault-clear'),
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
  notifyJiraSync: (payload) => ipcRenderer.invoke(JIRA_NOTIFY_CHANNEL, payload),
  onOpenIssue: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, rawKey: unknown) => {
      if (typeof rawKey !== 'string') return
      const key = rawKey.trim().toUpperCase()
      if (key.length > MAX_ISSUE_KEY_LENGTH || !ISSUE_KEY_RE.test(key)) return
      listener(key)
    }
    ipcRenderer.on(OPEN_ISSUE_CHANNEL, handler)
    return () => ipcRenderer.removeListener(OPEN_ISSUE_CHANNEL, handler)
  },
  onWindowVisibility: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, visible: unknown) => {
      if (typeof visible !== 'boolean') return
      listener(visible)
    }
    ipcRenderer.on(WINDOW_VISIBILITY_CHANNEL, handler)
    return () => ipcRenderer.removeListener(WINDOW_VISIBILITY_CHANNEL, handler)
  },
  onNotesChanged: (listener) => {
    const handler = () => listener()
    ipcRenderer.on(NOTES_CHANGED_CHANNEL, handler)
    return () => ipcRenderer.removeListener(NOTES_CHANGED_CHANNEL, handler)
  },
  onFocusQuickCapture: (listener) => {
    const handler = () => listener()
    ipcRenderer.on(FOCUS_QUICK_CAPTURE_CHANNEL, handler)
    return () => ipcRenderer.removeListener(FOCUS_QUICK_CAPTURE_CHANNEL, handler)
  },
}

contextBridge.exposeInMainWorld('devOrchestratorDesktop', bridge)
