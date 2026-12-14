import fs from 'node:fs'
import path from 'node:path'
import { Menu, nativeImage, shell, Tray } from 'electron'

export type TrayControllerOptions = {
  getPort: () => number
  getAutoLaunch: () => boolean
  getQuickCaptureLabel?: () => string
  onShowWindow: () => void
  onQuickNote: () => void
  onToggleAutoLaunch: (enabled: boolean) => void
  onCheckUpdates: () => void
  onQuitApp: () => void
}

function resolveTrayIconPath(): string {
  const candidates = [
    path.resolve(__dirname, '../assets/tray-icon.png'),
    path.resolve(process.resourcesPath || '', 'assets/tray-icon.png'),
  ]
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) return candidate
  }
  return candidates[0]!
}

export class DesktopTrayController {
  private tray: Tray | null = null
  private readonly options: TrayControllerOptions

  constructor(options: TrayControllerOptions) {
    this.options = options
  }

  create(): Tray {
    const iconPath = resolveTrayIconPath()
    const icon = fs.existsSync(iconPath) ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty()
    this.tray = new Tray(icon)
    this.tray.setToolTip('Dev Orchestrator')
    this.tray.on('click', () => this.options.onShowWindow())
    this.tray.on('double-click', () => this.options.onShowWindow())
    this.refreshMenu()
    return this.tray
  }

  refreshMenu(): void {
    if (!this.tray) return
    const port = this.options.getPort()
    const menu = Menu.buildFromTemplate([
      {
        label: 'Mở Dev Orchestrator',
        click: () => this.options.onShowWindow(),
      },
      {
        label: this.options.getQuickCaptureLabel?.() || 'Ghi chú nhanh (Ctrl+Alt+N)',
        click: () => this.options.onQuickNote(),
      },
      {
        label: `Mở trên trình duyệt (127.0.0.1:${port})`,
        click: () => {
          void shell.openExternal(`http://127.0.0.1:${port}`)
        },
      },
      { type: 'separator' },
      {
        label: 'Khởi động cùng Windows',
        type: 'checkbox',
        checked: this.options.getAutoLaunch(),
        click: (menuItem) => {
          this.options.onToggleAutoLaunch(Boolean(menuItem.checked))
        },
      },
      {
        label: 'Kiểm tra cập nhật...',
        click: () => this.options.onCheckUpdates(),
      },
      { type: 'separator' },
      {
        label: 'Thoát hoàn toàn',
        click: () => this.options.onQuitApp(),
      },
    ])
    this.tray.setContextMenu(menu)
  }

  destroy(): void {
    this.tray?.destroy()
    this.tray = null
  }
}
