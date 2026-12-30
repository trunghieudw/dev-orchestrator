import fs from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, globalShortcut, ipcMain, Menu, Notification, screen, shell, type IpcMainInvokeEvent } from 'electron'
import { backupDataBeforeUpgrade } from './backup'
import {
  buildVisibilityRequest,
  decideJiraNotifications,
  JIRA_NOTIFY_CHANNEL,
  OPEN_ISSUE_CHANNEL,
  parseJiraNotifyPayload,
  WINDOW_VISIBILITY_CHANNEL,
  type JiraNotifyResult,
  type JiraToast,
} from './jira-notify'
import { EmbeddedServerRunner } from './server-runner'
import {
  defaultDesktopSettings,
  DesktopSchemaTooNewError,
  readDesktopSettings,
  resolveDesktopHomeDir,
  writeDesktopSettings,
  normalizeQuickCaptureHotkey,
  type DesktopSettings,
  type UpdateChannel,
} from './settings'
import { DesktopTrayController } from './tray'
import { DesktopUpdater } from './updater'

const RELEASES_URL = 'https://github.com/trunghieudw/dev-orchestrator/releases/latest'
// Trùng `appId` trong electron-builder.yml — Windows cần AppUserModelID để hiện toast và nhận click.
const APP_USER_MODEL_ID = 'io.github.trunghieudw.dev-orchestrator'
// Giữ tham chiếu mạnh tới toast đang hiển thị, nếu không Windows/GC có thể làm mất handler 'click'.
const MAX_TRACKED_NOTIFICATIONS = 10
const VISIBILITY_POST_TIMEOUT_MS = 3000

const singleInstanceLock = app.requestSingleInstanceLock()
if (!singleInstanceLock) {
  app.quit()
}

let mainWindow: BrowserWindow | null = null
let quickCaptureWindow: BrowserWindow | null = null
let trayController: DesktopTrayController | null = null
let registeredQuickCaptureHotkey: string | null = null
let updater: DesktopUpdater | null = null
let isQuitting = false
let desktopSettingsWritable = true
let activeRecoveryDataUrl: string | null = null
// Chỉ POST visibility sau khi embedded server đã qua health check.
let serverHealthy = false
let lastNotifiedVisible: boolean | null = null
let visibilityPostChain: Promise<void> = Promise.resolve()
const activeNotifications = new Set<Notification>()

if (process.platform === 'win32') {
  // Electron không có API đọc AUMID hiện tại; đặt sớm một lần trước khi app sẵn sàng.
  app.setAppUserModelId(APP_USER_MODEL_ID)
}

const homeDir = resolveDesktopHomeDir()
const serverRunner = new EmbeddedServerRunner(homeDir)

function isTrustedAppOrigin(rawUrl: string, port: number): boolean {
  try {
    const parsed = new URL(rawUrl)
    return parsed.origin === `http://127.0.0.1:${port}`
  } catch {
    return false
  }
}

function assertTrustedIpcSender(event: IpcMainInvokeEvent, port: number): void {
  const senderUrl = event.senderFrame?.url ?? ''
  if (isTrustedAppOrigin(senderUrl, port)) return
  if (activeRecoveryDataUrl && senderUrl === activeRecoveryDataUrl) return
  throw new Error('Untrusted IPC sender origin')
}

function parseSettingsPatch(raw: unknown): {
  autoLaunch?: boolean
  startHidden?: boolean
  updateChannel?: UpdateChannel
  quickCaptureEnabled?: boolean
  quickCaptureHotkey?: string
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid desktop settings payload')
  }
  const obj = raw as Record<string, unknown>
  const out: {
    autoLaunch?: boolean
    startHidden?: boolean
    updateChannel?: UpdateChannel
    quickCaptureEnabled?: boolean
    quickCaptureHotkey?: string
  } = {}
  if ('autoLaunch' in obj && obj.autoLaunch !== undefined) {
    if (typeof obj.autoLaunch !== 'boolean') throw new Error('Invalid autoLaunch value')
    out.autoLaunch = obj.autoLaunch
  }
  if ('startHidden' in obj && obj.startHidden !== undefined) {
    if (typeof obj.startHidden !== 'boolean') throw new Error('Invalid startHidden value')
    out.startHidden = obj.startHidden
  }
  if ('updateChannel' in obj && obj.updateChannel !== undefined) {
    if (obj.updateChannel !== 'stable' && obj.updateChannel !== 'beta') {
      throw new Error('Invalid updateChannel value')
    }
    out.updateChannel = obj.updateChannel
  }
  if ('quickCaptureEnabled' in obj && obj.quickCaptureEnabled !== undefined) {
    if (typeof obj.quickCaptureEnabled !== 'boolean') throw new Error('Invalid quickCaptureEnabled value')
    out.quickCaptureEnabled = obj.quickCaptureEnabled
  }
  if ('quickCaptureHotkey' in obj && obj.quickCaptureHotkey !== undefined) {
    if (typeof obj.quickCaptureHotkey !== 'string') throw new Error('Invalid quickCaptureHotkey value')
    out.quickCaptureHotkey = normalizeQuickCaptureHotkey(obj.quickCaptureHotkey)
  }
  return out
}

function resolveServerEntryPath(): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'server', 'index.cjs')
  }
  return path.resolve(__dirname, '../resources/server/index.cjs')
}

function resolveClientDistDir(): string {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'client-dist')
  }
  return path.resolve(__dirname, '../resources/client-dist')
}

function resolveWindowIconPath(): string | undefined {
  const candidates = [
    path.resolve(__dirname, '../assets/icon.ico'),
    path.resolve(process.resourcesPath || '', 'assets/icon.ico'),
  ]
  return candidates.find((p) => fs.existsSync(p))
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function buildRecoveryDataUrl(errorMessage: string, logs: string[]): string {
  const logText = logs.length > 0 ? logs.join('\n') : '(Chưa ghi nhận stdout/stderr từ embedded server)'
  const html = `<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <title>Dev Orchestrator — Khôi phục khởi động</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #FFFFFF; color: #111111; display: flex; min-height: 100vh; align-items: center; justify-content: center; padding: 24px; }
    .card { width: 100%; max-width: 640px; border: 1px solid #EBEBEB; border-radius: 18px; padding: 24px; background: #FFFFFF; }
    .badge { display: inline-flex; align-items: center; padding: 3px 10px; border-radius: 999px; font-size: 11px; font-weight: 600; background: #FEF2F2; border: 1px solid #FECACA; color: #B91C1C; }
    h1 { margin: 12px 0 6px; font-size: 18px; font-weight: 600; letter-spacing: -0.01em; }
    p { margin: 0; font-size: 13px; line-height: 1.5; color: #52525B; }
    .err { margin-top: 14px; padding: 10px 12px; border-radius: 12px; background: #FEF2F2; border: 1px solid #FECACA; font-family: Consolas, monospace; font-size: 12px; color: #991B1B; }
    .log-wrap { margin-top: 14px; padding: 12px; border-radius: 14px; background: #F5F5F5; border: 1px solid #EBEBEB; }
    .log-title { font-size: 12px; font-weight: 600; color: #27272A; margin-bottom: 8px; }
    pre { margin: 0; max-height: 220px; overflow: auto; background: #FFFFFF; border: 1px solid #E4E4E7; border-radius: 10px; padding: 10px; font-family: Consolas, monospace; font-size: 11px; line-height: 1.5; color: #27272A; white-space: pre-wrap; word-break: break-word; }
    .actions { margin-top: 18px; padding-top: 16px; border-top: 1px solid #F4F4F5; display: flex; flex-wrap: wrap; gap: 8px; justify-content: space-between; }
    button, a { height: 34px; padding: 0 14px; border-radius: 999px; font-size: 12.5px; font-weight: 500; cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; }
    .btn-primary { border: none; background: #111111; color: #FFFFFF; }
    .btn-soft { border: 1px solid #E4E4E7; background: #FFFFFF; color: #111111; }
  </style>
</head>
<body>
  <div class="card">
    <span class="badge">Boot Health Watchdog</span>
    <h1>Không thể khởi động Embedded Server</h1>
    <p>Dev Orchestrator Desktop đã kiểm tra cổng cục bộ trong 15 giây nhưng chưa nhận được phản hồi <code>/api/health</code>. Log bên dưới đã tự động che PAT, email và đường dẫn cá nhân.</p>
    <div class="err">${escapeHtml(errorMessage)}</div>
    <div class="log-wrap">
      <div class="log-title">80 dòng log khởi động gần nhất</div>
      <pre>${escapeHtml(logText)}</pre>
    </div>
    <div class="actions">
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button class="btn-soft" onclick="window.devOrchestratorDesktop && window.devOrchestratorDesktop.openHomeDir()">Mở thư mục dữ liệu</button>
        <a class="btn-soft" href="${RELEASES_URL}" target="_blank" rel="noreferrer">GitHub Releases</a>
      </div>
      <button class="btn-primary" onclick="window.devOrchestratorDesktop && window.devOrchestratorDesktop.retryBoot()">Thử khởi động lại</button>
    </div>
  </div>
</body>
</html>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

function syncAutoLaunch(autoLaunch: boolean): void {
  if (!app.isPackaged) return
  app.setLoginItemSettings({
    openAtLogin: autoLaunch,
    args: ['--hidden'],
  })
}

function loadSafeDesktopSettings(): DesktopSettings {
  try {
    desktopSettingsWritable = true
    return readDesktopSettings(homeDir)
  } catch (error) {
    if (error instanceof DesktopSchemaTooNewError) {
      desktopSettingsWritable = false
      return defaultDesktopSettings()
    }
    throw error
  }
}

function showMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function readWindowState(): { focused: boolean; visible: boolean; minimized: boolean } {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return { focused: false, visible: false, minimized: false }
  }
  return {
    focused: mainWindow.isFocused(),
    visible: mainWindow.isVisible(),
    minimized: mainWindow.isMinimized(),
  }
}

function isWindowEffectivelyVisible(): boolean {
  const state = readWindowState()
  return state.visible && !state.minimized
}

/** Báo trực tiếp cho server từ main process vì renderer bị ẩn có thể bị throttle. Fire-and-forget. */
function postVisibilityToServer(visible: boolean): void {
  if (!serverHealthy) return
  let request: { url: string; body: string }
  try {
    request = buildVisibilityRequest(serverRunner.getPort(), visible)
  } catch {
    return
  }
  // Xếp hàng tuần tự để trạng thái cuối cùng server nhận được luôn là trạng thái mới nhất.
  visibilityPostChain = visibilityPostChain
    .then(async () => {
      if (!serverHealthy) return
      // Không gửi header Origin: server chấp nhận request loopback không có Origin.
      await fetch(request.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: request.body,
        signal: AbortSignal.timeout(VISIBILITY_POST_TIMEOUT_MS),
      })
    })
    .catch(() => {
      // Bỏ qua lỗi: server sẽ nhận trạng thái ở lần đổi kế tiếp.
    })
}

function reportWindowVisibility(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  const visible = isWindowEffectivelyVisible()
  if (visible === lastNotifiedVisible) return
  lastNotifiedVisible = visible
  mainWindow.webContents.send(WINDOW_VISIBILITY_CHANNEL, visible)
  postVisibilityToServer(visible)
}

function markServerHealthy(): void {
  serverHealthy = true
  // Đồng bộ trạng thái ban đầu (ví dụ khởi động ẩn xuống tray → visible=false).
  lastNotifiedVisible = isWindowEffectivelyVisible()
  postVisibilityToServer(lastNotifiedVisible)
}

function trackNotification(notification: Notification): void {
  if (activeNotifications.size >= MAX_TRACKED_NOTIFICATIONS) {
    const oldest = activeNotifications.values().next().value
    if (oldest) activeNotifications.delete(oldest)
  }
  activeNotifications.add(notification)
}

function showJiraToast(toast: JiraToast, icon: string | undefined): void {
  const notification = new Notification({
    title: toast.title,
    body: toast.body,
    silent: false,
    ...(icon ? { icon } : {}),
  })
  const release = () => {
    activeNotifications.delete(notification)
  }
  notification.on('click', () => {
    release()
    showMainWindow()
    if (toast.issueKey && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(OPEN_ISSUE_CHANNEL, toast.issueKey)
    }
  })
  notification.on('close', release)
  notification.on('failed', release)
  trackNotification(notification)
  notification.show()
}

function handleJiraNotify(rawPayload: unknown): JiraNotifyResult {
  const payload = parseJiraNotifyPayload(rawPayload)
  try {
    const decision = decideJiraNotifications(payload, readWindowState(), Notification.isSupported())
    if (decision.suppressed) return { shown: 0, suppressed: decision.suppressed }
    const icon = resolveWindowIconPath()
    let shown = 0
    for (const toast of decision.notifications) {
      showJiraToast(toast, icon)
      shown += 1
    }
    return { shown, suppressed: null }
  } catch {
    return { shown: 0, suppressed: 'unsupported' }
  }
}

function createWindow(startHidden: boolean): BrowserWindow {
  const win = new BrowserWindow({
    width: 1380,
    height: 880,
    minWidth: 1024,
    minHeight: 680,
    show: !startHidden,
    backgroundColor: '#FFFFFF',
    icon: resolveWindowIconPath(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  Menu.setApplicationMenu(null)

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  win.webContents.on('will-navigate', (event, url) => {
    const port = serverRunner.getPort()
    if (isTrustedAppOrigin(url, port)) return
    if (activeRecoveryDataUrl && url === activeRecoveryDataUrl) return
    event.preventDefault()
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url)
    }
  })

  win.on('close', (event) => {
    if (isQuitting) return
    event.preventDefault()
    win.hide()
  })

  // Adaptive tray visibility. 'blur' không phải thay đổi hiện/ẩn nên không lắng nghe.
  const scheduleVisibilityReport = () => {
    // Đợi một tick để isVisible()/isMinimized() phản ánh trạng thái sau sự kiện.
    setImmediate(reportWindowVisibility)
  }
  win.on('show', scheduleVisibilityReport)
  win.on('hide', scheduleVisibilityReport)
  win.on('minimize', scheduleVisibilityReport)
  win.on('restore', scheduleVisibilityReport)
  win.on('focus', scheduleVisibilityReport)

  return win
}

async function bootServerAndLoadWindow(): Promise<void> {
  if (!mainWindow || mainWindow.isDestroyed()) return
  const serverEntry = resolveServerEntryPath()
  const clientDistDir = resolveClientDistDir()

  if (!fs.existsSync(serverEntry)) {
    const msg = `Không tìm thấy embedded server tại ${serverEntry}. Hãy chạy npm run desktop:build.`
    activeRecoveryDataUrl = buildRecoveryDataUrl(msg, serverRunner.getBootLogs())
    await mainWindow.loadURL(activeRecoveryDataUrl)
    return
  }

  try {
    serverHealthy = false
    await serverRunner.stopServer()
    const port = serverRunner.start(serverEntry, clientDistDir)
    trayController?.refreshMenu()
    await serverRunner.waitForServerHealth(port, 15000)
    markServerHealthy()
    activeRecoveryDataUrl = null
    await mainWindow.loadURL(`http://127.0.0.1:${port}`)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    activeRecoveryDataUrl = buildRecoveryDataUrl(message, serverRunner.getBootLogs())
    await mainWindow.loadURL(activeRecoveryDataUrl)
    showMainWindow()
  }
}

function formatHotkeyForDisplay(accelerator: string): string {
  return accelerator.replace(/CommandOrControl/gi, 'Ctrl').replace(/CmdOrCtrl/gi, 'Ctrl')
}

function positionQuickCaptureWindow(win: BrowserWindow): void {
  const width = 560
  const height = 340
  try {
    const cursor = screen.getCursorScreenPoint()
    const display = screen.getDisplayNearestPoint(cursor)
    const { x, y, width: areaW, height: areaH } = display.workArea
    const left = Math.round(x + Math.max(0, (areaW - width) / 2))
    const top = Math.round(y + Math.max(24, areaH * 0.22))
    win.setBounds({ x: left, y: top, width, height })
  } catch {
    win.setSize(width, height)
    win.center()
  }
}

function createQuickCaptureWindow(port: number): BrowserWindow {
  const win = new BrowserWindow({
    width: 560,
    height: 340,
    frame: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    backgroundColor: '#FFFDF8',
    icon: resolveWindowIconPath(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })

  win.setAlwaysOnTop(true, 'floating')

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  win.webContents.on('will-navigate', (event, url) => {
    const activePort = serverRunner.getPort()
    if (isTrustedAppOrigin(url, activePort)) return
    event.preventDefault()
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url)
    }
  })

  win.on('close', (event) => {
    if (isQuitting) return
    event.preventDefault()
    win.hide()
  })

  void win.loadURL(`http://127.0.0.1:${port}/?mode=quick-capture`)
  return win
}

async function showQuickCaptureWindow(): Promise<void> {
  if (!serverHealthy) {
    showMainWindow()
    mainWindow?.webContents.send('desktop:quick-note')
    return
  }
  const port = serverRunner.getPort()
  if (!quickCaptureWindow || quickCaptureWindow.isDestroyed()) {
    quickCaptureWindow = createQuickCaptureWindow(port)
    quickCaptureWindow.once('ready-to-show', () => {
      if (!quickCaptureWindow || quickCaptureWindow.isDestroyed()) return
      positionQuickCaptureWindow(quickCaptureWindow)
      quickCaptureWindow.show()
      quickCaptureWindow.focus()
      quickCaptureWindow.webContents.send('desktop:focus-quick-capture')
    })
    return
  }
  if (quickCaptureWindow.isVisible()) {
    hideQuickCaptureWindow()
    return
  }
  positionQuickCaptureWindow(quickCaptureWindow)
  quickCaptureWindow.show()
  quickCaptureWindow.focus()
  quickCaptureWindow.webContents.send('desktop:focus-quick-capture')
}

function hideQuickCaptureWindow(): void {
  if (!quickCaptureWindow || quickCaptureWindow.isDestroyed()) return
  if (quickCaptureWindow.isVisible()) {
    quickCaptureWindow.hide()
  }
}

function broadcastNotesChanged(senderWebContentsId?: number): void {
  for (const win of [mainWindow, quickCaptureWindow]) {
    if (!win || win.isDestroyed()) continue
    if (senderWebContentsId !== undefined && win.webContents.id === senderWebContentsId) continue
    win.webContents.send('desktop:notes-changed')
  }
}

function syncQuickCaptureShortcut(settings: DesktopSettings): void {
  if (registeredQuickCaptureHotkey) {
    try {
      globalShortcut.unregister(registeredQuickCaptureHotkey)
    } catch {
      // Ignore unregister failure
    }
    registeredQuickCaptureHotkey = null
  }
  if (!settings.quickCaptureEnabled) return
  const candidate = normalizeQuickCaptureHotkey(settings.quickCaptureHotkey)
  try {
    const ok = globalShortcut.register(candidate, () => {
      void showQuickCaptureWindow()
    })
    if (ok) {
      registeredQuickCaptureHotkey = candidate
    }
  } catch {
    registeredQuickCaptureHotkey = null
  }
}

async function shutdownApp(): Promise<void> {
  if (isQuitting) return
  isQuitting = true
  serverHealthy = false
  updater?.stopSchedule()
  globalShortcut.unregisterAll()
  if (quickCaptureWindow && !quickCaptureWindow.isDestroyed()) {
    quickCaptureWindow.destroy()
    quickCaptureWindow = null
  }
  await serverRunner.stopServer()
  trayController?.destroy()
  app.quit()
}

if (singleInstanceLock) {
  app.on('second-instance', () => {
    showMainWindow()
  })

  app.on('activate', () => {
    showMainWindow()
  })

  app.on('before-quit', () => {
    isQuitting = true
  })

  app.on('will-quit', () => {
    globalShortcut.unregisterAll()
  })

  app.on('window-all-closed', () => {
    // Giữ app chạy nền ở System Tray trừ khi Thoát hoàn toàn.
  })

  void app.whenReady().then(async () => {
    const currentVersion = app.getVersion()
    let settings = loadSafeDesktopSettings()
    let bootedJustUpdatedFromVersion = settings.justUpdatedFromVersion ?? null

    if (desktopSettingsWritable) {
      let upgradedFrom: string | null = null
      if (settings.lastBootedVersion && settings.lastBootedVersion !== currentVersion) {
        upgradedFrom = settings.lastBootedVersion
        bootedJustUpdatedFromVersion = upgradedFrom
        try {
          backupDataBeforeUpgrade(homeDir, settings.lastBootedVersion, currentVersion)
        } catch {
          // Backup failure should not block startup cleanly.
        }
      }
      if (settings.lastBootedVersion !== currentVersion) {
        settings = writeDesktopSettings(
          {
            lastBootedVersion: currentVersion,
            ...(upgradedFrom ? { justUpdatedFromVersion: upgradedFrom } : {}),
          },
          homeDir,
        )
      }
    }

    syncAutoLaunch(settings.autoLaunch)

    const shouldStartHidden = process.argv.includes('--hidden') || (app.isPackaged && settings.startHidden)
    mainWindow = createWindow(shouldStartHidden)

    updater = new DesktopUpdater({
      initialChannel: settings.updateChannel,
      initialJustUpdatedFromVersion: bootedJustUpdatedFromVersion,
      getPort: () => serverRunner.getPort(),
      stopServer: () => serverRunner.stopServer(),
      markQuitting: () => {
        isQuitting = true
      },
      onDismissJustUpdated: () => {
        if (desktopSettingsWritable) {
          writeDesktopSettings({ justUpdatedFromVersion: null }, homeDir)
        }
      },
      onStateChange: (state) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('desktop:update-state', state)
        }
      },
    })

    trayController = new DesktopTrayController({
      getPort: () => serverRunner.getPort(),
      getAutoLaunch: () => loadSafeDesktopSettings().autoLaunch,
      getQuickCaptureLabel: () => {
        const s = loadSafeDesktopSettings()
        return s.quickCaptureEnabled
          ? `Ghi chú nhanh (${formatHotkeyForDisplay(s.quickCaptureHotkey)})`
          : 'Ghi chú nhanh'
      },
      onShowWindow: () => showMainWindow(),
      onQuickNote: () => {
        void showQuickCaptureWindow()
      },
      onToggleAutoLaunch: (enabled) => {
        if (!desktopSettingsWritable) return
        const next = writeDesktopSettings({ autoLaunch: enabled }, homeDir)
        syncAutoLaunch(next.autoLaunch)
        trayController?.refreshMenu()
      },
      onCheckUpdates: () => {
        showMainWindow()
        mainWindow?.webContents.send('desktop:open-update-modal')
        void updater?.checkForUpdates()
      },
      onQuitApp: () => {
        void shutdownApp()
      },
    })
    trayController.create()
    syncQuickCaptureShortcut(settings)

    ipcMain.handle('desktop:get-settings', (event) => {
      assertTrustedIpcSender(event, serverRunner.getPort())
      return loadSafeDesktopSettings()
    })
    ipcMain.handle('desktop:update-settings', (event, rawPatch: unknown) => {
      assertTrustedIpcSender(event, serverRunner.getPort())
      const patch = parseSettingsPatch(rawPatch)
      if (!desktopSettingsWritable) {
        if (patch.updateChannel) {
          updater?.applyChannel(patch.updateChannel)
        }
        const safe = loadSafeDesktopSettings()
        return patch.updateChannel ? { ...safe, updateChannel: patch.updateChannel } : safe
      }
      const next = writeDesktopSettings(patch, homeDir)
      if (patch.autoLaunch !== undefined) {
        syncAutoLaunch(next.autoLaunch)
        trayController?.refreshMenu()
      }
      if (patch.updateChannel) {
        updater?.applyChannel(next.updateChannel)
      }
      if (patch.quickCaptureEnabled !== undefined || patch.quickCaptureHotkey !== undefined) {
        syncQuickCaptureShortcut(next)
        trayController?.refreshMenu()
      }
      return next
    })
    ipcMain.handle('desktop:open-quick-capture', async (event) => {
      assertTrustedIpcSender(event, serverRunner.getPort())
      await showQuickCaptureWindow()
    })
    ipcMain.handle('desktop:hide-quick-capture', (event) => {
      assertTrustedIpcSender(event, serverRunner.getPort())
      hideQuickCaptureWindow()
    })
    ipcMain.handle('desktop:notes-changed', (event) => {
      assertTrustedIpcSender(event, serverRunner.getPort())
      broadcastNotesChanged(event.sender.id)
    })
    ipcMain.handle('desktop:get-update-state', (event) => {
      assertTrustedIpcSender(event, serverRunner.getPort())
      return updater!.getState()
    })
    ipcMain.handle('desktop:check-updates', (event) => {
      assertTrustedIpcSender(event, serverRunner.getPort())
      return updater!.checkForUpdates()
    })
    ipcMain.handle('desktop:download-update', (event) => {
      assertTrustedIpcSender(event, serverRunner.getPort())
      return updater!.downloadUpdate()
    })
    ipcMain.handle('desktop:install-update', (event) => {
      assertTrustedIpcSender(event, serverRunner.getPort())
      return updater!.safeQuitAndInstall()
    })
    ipcMain.handle('desktop:install-later', (event) => {
      assertTrustedIpcSender(event, serverRunner.getPort())
      return updater!.installLaterOnQuit()
    })
    ipcMain.handle('desktop:dismiss-just-updated', (event) => {
      assertTrustedIpcSender(event, serverRunner.getPort())
      return updater!.dismissJustUpdatedBanner()
    })
    ipcMain.handle('desktop:open-external', async (event, url: unknown) => {
      assertTrustedIpcSender(event, serverRunner.getPort())
      if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
        await shell.openExternal(url)
      }
    })
    ipcMain.handle('desktop:open-home-dir', async (event) => {
      assertTrustedIpcSender(event, serverRunner.getPort())
      await shell.openPath(homeDir)
    })
    ipcMain.handle(JIRA_NOTIFY_CHANNEL, (event, rawPayload: unknown) => {
      assertTrustedIpcSender(event, serverRunner.getPort())
      return handleJiraNotify(rawPayload)
    })
    ipcMain.handle('desktop:retry-boot', async (event) => {
      assertTrustedIpcSender(event, serverRunner.getPort())
      await bootServerAndLoadWindow()
    })
    ipcMain.handle('desktop:google-vault-get-meta', (event) => {
      assertTrustedIpcSender(event, serverRunner.getPort())
      return serverRunner.getGoogleVault().getPublicMeta()
    })
    ipcMain.handle('desktop:google-vault-clear', async (event) => {
      assertTrustedIpcSender(event, serverRunner.getPort())
      await serverRunner.clearGoogleVaultSession()
      return { ok: true }
    })

    await bootServerAndLoadWindow()
    updater.startSchedule()
  })
}
