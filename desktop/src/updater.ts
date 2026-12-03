import { app } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { UpdateChannel } from './settings'
import { fetchEffectiveVersionFloor } from './version-floor'

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'floor-blocked'
  | 'error'

export type DesktopUpdateInfo = {
  status: UpdateStatus
  channel: UpdateChannel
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

type AboutResponse = {
  version?: string
  repositoryUrl?: string
  versionFloor?: {
    status: 'ok' | 'manual_upgrade_required' | 'unsupported'
    reason: string
    downloadUrl: string
  }
}

function sanitizeReleaseNotes(raw: unknown): string | null {
  if (!raw) return null
  if (typeof raw === 'string') {
    return raw
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+\n/g, '\n')
      .trim() || null
  }
  if (Array.isArray(raw)) {
    const joined = raw
      .map((item) => {
        if (!item || typeof item !== 'object') return ''
        const note = (item as { note?: unknown }).note
        return typeof note === 'string' ? sanitizeReleaseNotes(note) ?? '' : ''
      })
      .filter(Boolean)
      .join('\n\n')
    return joined || null
  }
  return null
}

export class DesktopUpdater {
  private readonly getPort: () => number
  private readonly stopServer: () => Promise<void>
  private readonly markQuitting: () => void
  private readonly onStateChange: (state: DesktopUpdateInfo) => void
  private timer: NodeJS.Timeout | null = null
  private interval: NodeJS.Timeout | null = null
  private state: DesktopUpdateInfo

  constructor(options: {
    initialChannel: UpdateChannel
    getPort: () => number
    stopServer: () => Promise<void>
    markQuitting: () => void
    onStateChange: (state: DesktopUpdateInfo) => void
  }) {
    this.getPort = options.getPort
    this.stopServer = options.stopServer
    this.markQuitting = options.markQuitting
    this.onStateChange = options.onStateChange
    this.state = {
      status: 'idle',
      channel: options.initialChannel,
      currentVersion: app.getVersion(),
      availableVersion: null,
      releaseNotes: null,
      releaseDate: null,
      downloadPercent: 0,
      floorStatus: null,
      floorReason: null,
      downloadUrl: null,
      blockedReason: null,
      error: null,
      checkedAt: null,
    }

    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = true
    this.applyChannel(options.initialChannel)
    this.wireEvents()
  }

  getState(): DesktopUpdateInfo {
    return { ...this.state }
  }

  private emit(patch: Partial<DesktopUpdateInfo>): DesktopUpdateInfo {
    this.state = { ...this.state, ...patch }
    this.onStateChange(this.getState())
    return this.getState()
  }

  applyChannel(channel: UpdateChannel): void {
    autoUpdater.channel = channel === 'beta' ? 'beta' : 'latest'
    autoUpdater.allowPrerelease = channel === 'beta'
    this.emit({ channel })
  }

  private wireEvents(): void {
    autoUpdater.on('checking-for-update', () => {
      this.emit({ status: 'checking', error: null, blockedReason: null })
    })

    autoUpdater.on('update-available', (info) => {
      const notes = sanitizeReleaseNotes(info.releaseNotes)
      void this.handleUpdateAvailable({
        version: info.version,
        releaseNotes: notes,
        releaseDate: info.releaseDate ?? null,
      })
    })

    autoUpdater.on('update-not-available', () => {
      this.emit({
        status: 'not-available',
        availableVersion: null,
        downloadPercent: 0,
        error: null,
        checkedAt: new Date().toISOString(),
      })
    })

    autoUpdater.on('download-progress', (progress) => {
      this.emit({
        status: 'downloading',
        downloadPercent: Math.min(100, Math.max(0, Math.round(progress.percent))),
      })
    })

    autoUpdater.on('update-downloaded', (info) => {
      this.emit({
        status: 'downloaded',
        availableVersion: info.version,
        downloadPercent: 100,
        releaseNotes: sanitizeReleaseNotes(info.releaseNotes) ?? this.state.releaseNotes,
        error: null,
      })
    })

    autoUpdater.on('error', (error) => {
      this.emit({
        status: 'error',
        error: error instanceof Error ? error.message : String(error),
        checkedAt: new Date().toISOString(),
      })
    })
  }

  private async fetchAbout(): Promise<AboutResponse | null> {
    try {
      const res = await fetch(`http://127.0.0.1:${this.getPort()}/api/about`)
      if (!res.ok) return null
      return (await res.json()) as AboutResponse
    } catch {
      return null
    }
  }

  private async handleUpdateAvailable(meta: {
    version: string
    releaseNotes: string | null
    releaseDate: string | null
  }): Promise<void> {
    const [about, floor] = await Promise.all([
      this.fetchAbout(),
      fetchEffectiveVersionFloor(this.getPort(), this.state.currentVersion),
    ])
    const fallbackUrl = `${(about?.repositoryUrl || 'https://github.com/trunghieudw/dev-orchestrator').replace(/\/+$/, '')}/releases/latest`

    if (floor && (floor.status === 'manual_upgrade_required' || floor.status === 'unsupported')) {
      this.emit({
        status: 'floor-blocked',
        availableVersion: meta.version,
        releaseNotes: meta.releaseNotes,
        releaseDate: meta.releaseDate,
        floorStatus: floor.status,
        floorReason: floor.reason,
        downloadUrl: floor.downloadUrl || fallbackUrl,
        checkedAt: new Date().toISOString(),
      })
      return
    }

    this.emit({
      status: 'available',
      availableVersion: meta.version,
      releaseNotes: meta.releaseNotes,
      releaseDate: meta.releaseDate,
      floorStatus: floor?.status ?? 'ok',
      floorReason: null,
      downloadUrl: fallbackUrl,
      checkedAt: new Date().toISOString(),
    })
  }

  startSchedule(): void {
    if (!app.isPackaged) return
    this.timer = setTimeout(() => {
      void this.checkForUpdates()
    }, 15_000)
    if (typeof this.timer.unref === 'function') this.timer.unref()

    this.interval = setInterval(() => {
      void this.checkForUpdates()
    }, 4 * 60 * 60 * 1000)
    if (typeof this.interval.unref === 'function') this.interval.unref()
  }

  stopSchedule(): void {
    if (this.timer) clearTimeout(this.timer)
    if (this.interval) clearInterval(this.interval)
    this.timer = null
    this.interval = null
  }

  async checkForUpdates(): Promise<DesktopUpdateInfo> {
    if (!app.isPackaged) {
      const about = await this.fetchAbout()
      const fallbackUrl = `${(about?.repositoryUrl || 'https://github.com/trunghieudw/dev-orchestrator').replace(/\/+$/, '')}/releases/latest`
      return this.emit({
        status: 'not-available',
        error: null,
        blockedReason: null,
        downloadUrl: fallbackUrl,
        checkedAt: new Date().toISOString(),
      })
    }

    try {
      await autoUpdater.checkForUpdates()
    } catch (error) {
      this.emit({
        status: 'error',
        error: error instanceof Error ? error.message : String(error),
        checkedAt: new Date().toISOString(),
      })
    }
    return this.getState()
  }

  async downloadUpdate(): Promise<DesktopUpdateInfo> {
    if (!app.isPackaged) {
      return this.getState()
    }
    const floor = await fetchEffectiveVersionFloor(this.getPort(), this.state.currentVersion)
    if (floor && (floor.status === 'manual_upgrade_required' || floor.status === 'unsupported')) {
      return this.emit({
        status: 'floor-blocked',
        floorStatus: floor.status,
        floorReason: floor.reason,
        downloadUrl: floor.downloadUrl,
      })
    }
    this.emit({ status: 'downloading', downloadPercent: 0, error: null })
    await autoUpdater.downloadUpdate()
    return this.getState()
  }

  async safeQuitAndInstall(): Promise<{ blocked: boolean; reason: string | null }> {
    try {
      const res = await fetch(`http://127.0.0.1:${this.getPort()}/api/health?fast=1`, {
        signal: AbortSignal.timeout(3000),
      })
      if (res.ok) {
        const health = (await res.json()) as { activeSubmissions?: number }
        if ((health.activeSubmissions ?? 0) > 0) {
          const reason = 'Đang gửi batch logwork lên Jira, vui lòng đợi hoàn tất rồi thử lại.'
          this.emit({ blockedReason: reason })
          return { blocked: true, reason }
        }
      }
    } catch {
      // If health check cannot be reached, allow restart cleanly.
    }

    this.markQuitting()
    this.stopSchedule()
    await this.stopServer()
    autoUpdater.quitAndInstall(false, true)
    return { blocked: false, reason: null }
  }
}
