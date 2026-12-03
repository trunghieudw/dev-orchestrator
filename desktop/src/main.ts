import fs from 'node:fs'
import path from 'node:path'
import { app, BrowserWindow, ipcMain, Menu, shell } from 'electron'
import { backupDataBeforeUpgrade } from './backup'
import { EmbeddedServerRunner } from './server-runner'
import {
  defaultDesktopSettings,
  DesktopSchemaTooNewError,
  readDesktopSettings,
  resolveDesktopHomeDir,
  writeDesktopSettings,
  type DesktopSettings,
} from './settings'
import { DesktopTrayController } from './tray'
import { DesktopUpdater } from './updater'

const RELEASES_URL = 'https://github.com/trunghieudw/dev-orchestrator/releases/latest'

const singleInstanceLock = app.requestSingleInstanceLock()
if (!singleInstanceLock) {
  app.quit()
}

let mainWindow: BrowserWindow | null = null
let trayController: DesktopTrayController | null = null
let updater: DesktopUpdater | null = null
let isQuitting = false
let desktopSettingsWritable = true

const homeDir = resolveDesktopHomeDir()
const serverRunner = new EmbeddedServerRunner(homeDir)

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
      sandbox: false,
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
    const allowedPrefix = `http://127.0.0.1:${port}`
    if (url.startsWith(allowedPrefix) || url.startsWith('data:text/html')) return
    if (/^https?:\/\//i.test(url)) {
      event.preventDefault()
      void shell.openExternal(url)
    }
  })

  win.on('close', (event) => {
    if (isQuitting) return
    event.preventDefault()
    win.hide()
  })

  return win
}

async function bootServerAndLoadWindow(): Promise<void> {
  if (!mainWindow || mainWindow.isDestroyed()) return
  const serverEntry = resolveServerEntryPath()
  const clientDistDir = resolveClientDistDir()

  if (!fs.existsSync(serverEntry)) {
    const msg = `Không tìm thấy embedded server tại ${serverEntry}. Hãy chạy npm run desktop:build.`
    await mainWindow.loadURL(buildRecoveryDataUrl(msg, serverRunner.getBootLogs()))
    return
  }

  try {
    await serverRunner.stopServer()
    const port = serverRunner.start(serverEntry, clientDistDir)
    trayController?.refreshMenu()
    await serverRunner.waitForServerHealth(port, 15000)
    await mainWindow.loadURL(`http://127.0.0.1:${port}`)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await mainWindow.loadURL(buildRecoveryDataUrl(message, serverRunner.getBootLogs()))
    showMainWindow()
  }
}

async function shutdownApp(): Promise<void> {
  if (isQuitting) return
  isQuitting = true
  updater?.stopSchedule()
  await serverRunner.stopServer()
  trayController?.destroy()
  app.quit()
}

if (singleInstanceLock) {
  app.on('second-instance', () => {
    showMainWindow()
  })

  app.on('before-quit', () => {
    isQuitting = true
  })

  app.on('window-all-closed', () => {
    // Giữ app chạy nền ở System Tray trừ khi Thoát hoàn toàn.
  })

  void app.whenReady().then(async () => {
    const currentVersion = app.getVersion()
    let settings = loadSafeDesktopSettings()

    if (desktopSettingsWritable) {
      if (settings.lastBootedVersion && settings.lastBootedVersion !== currentVersion) {
        try {
          backupDataBeforeUpgrade(homeDir, settings.lastBootedVersion, currentVersion)
        } catch {
          // Backup failure should not block startup cleanly.
        }
      }
      if (settings.lastBootedVersion !== currentVersion) {
        settings = writeDesktopSettings({ lastBootedVersion: currentVersion }, homeDir)
      }
    }

    syncAutoLaunch(settings.autoLaunch)

    const launchedHidden = process.argv.includes('--hidden')
    mainWindow = createWindow(launchedHidden)

    updater = new DesktopUpdater({
      initialChannel: settings.updateChannel,
      getPort: () => serverRunner.getPort(),
      stopServer: () => serverRunner.stopServer(),
      markQuitting: () => {
        isQuitting = true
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
      onShowWindow: () => showMainWindow(),
      onQuickNote: () => {
        showMainWindow()
        mainWindow?.webContents.send('desktop:quick-note')
      },
      onToggleAutoLaunch: (enabled) => {
        if (!desktopSettingsWritable) return
        const next = writeDesktopSettings({ autoLaunch: enabled }, homeDir)
        syncAutoLaunch(next.autoLaunch)
        trayController?.refreshMenu()
      },
      onCheckUpdates: () => {
        void updater?.checkForUpdates().then((state) => {
          if (state.status === 'available' || state.status === 'floor-blocked' || state.status === 'downloaded') {
            showMainWindow()
            mainWindow?.webContents.send('desktop:open-update-modal')
          }
        })
      },
      onQuitApp: () => {
        void shutdownApp()
      },
    })
    trayController.create()

    ipcMain.handle('desktop:get-settings', () => loadSafeDesktopSettings())
    ipcMain.handle(
      'desktop:update-settings',
      (_event, patch: { autoLaunch?: boolean; startHidden?: boolean; updateChannel?: 'stable' | 'beta' }) => {
        if (!desktopSettingsWritable) {
          return loadSafeDesktopSettings()
        }
        const next = writeDesktopSettings(patch, homeDir)
        if (patch.autoLaunch !== undefined) {
          syncAutoLaunch(next.autoLaunch)
          trayController?.refreshMenu()
        }
        if (patch.updateChannel) {
          updater?.applyChannel(next.updateChannel)
        }
        return next
      },
    )
    ipcMain.handle('desktop:get-update-state', () => updater!.getState())
    ipcMain.handle('desktop:check-updates', () => updater!.checkForUpdates())
    ipcMain.handle('desktop:download-update', () => updater!.downloadUpdate())
    ipcMain.handle('desktop:install-update', () => updater!.safeQuitAndInstall())
    ipcMain.handle('desktop:open-external', async (_event, url: string) => {
      if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
        await shell.openExternal(url)
      }
    })
    ipcMain.handle('desktop:open-home-dir', async () => {
      await shell.openPath(homeDir)
    })
    ipcMain.handle('desktop:retry-boot', async () => {
      await bootServerAndLoadWindow()
    })

    await bootServerAndLoadWindow()
    updater.startSchedule()
  })
}
