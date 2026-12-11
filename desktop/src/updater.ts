import type { UpdateChannel } from './settings'
import { fetchEffectiveVersionFloor, type EffectiveVersionFloorResult } from './version-floor'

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

export interface AutoUpdaterLike {
  autoDownload: boolean
  autoInstallOnAppQuit: boolean
  channel: string | null
  allowPrerelease: boolean
  on(event: string, listener: (...args: any[]) => void): unknown
  checkForUpdates(): Promise<unknown>
  downloadUpdate(): Promise<unknown>
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void
}

export interface DesktopUpdaterOptions {
  initialChannel: UpdateChannel
  getPort: () => number
  stopServer: () => Promise<void>
  markQuitting: () => void
  onStateChange: (state: DesktopUpdateInfo) => void
  // Optional dependency overrides for unit testing without Electron runtime.
  autoUpdaterClient?: AutoUpdaterLike
  isPackaged?: boolean
  currentVersion?: string
  fetchImpl?: typeof fetch
  fetchVersionFloorImpl?: (port: number, currentVersion: string) => Promise<EffectiveVersionFloorResult | null>
}

function resolveDefaultAutoUpdater(): AutoUpdaterLike {
  const mod = require('electron-updater') as { autoUpdater: AutoUpdaterLike }
  return mod.autoUpdater
}

function resolveDefaultElectronApp(): { isPackaged: boolean; getVersion: () => string } {
  const mod = require('electron') as { app: { isPackaged: boolean; getVersion: () => string } }
  return mod.app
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
  private readonly client: AutoUpdaterLike
  private readonly isPackaged: boolean
  private readonly fetchFn: typeof fetch
  private readonly fetchVersionFloorFn: (port: number, currentVersion: string) => Promise<EffectiveVersionFloorResult | null>
  private readonly getPort: () => number
  private readonly stopServer: () => Promise<void>
  private readonly markQuitting: () => void
  private readonly onStateChange: (state: DesktopUpdateInfo) => void
  private timer: NodeJS.Timeout | null = null
  private interval: NodeJS.Timeout | null = null
  private pendingAvailableTask: Promise<void> | null = null
  private activeCheckPromise: Promise<DesktopUpdateInfo> | null = null
  private state: DesktopUpdateInfo

  constructor(options: DesktopUpdaterOptions) {
    const defaultApp =
      options.isPackaged === undefined || options.currentVersion === undefined
        ? resolveDefaultElectronApp()
        : null
    this.client = options.autoUpdaterClient ?? resolveDefaultAutoUpdater()
    this.isPackaged = options.isPackaged ?? Boolean(defaultApp?.isPackaged)
    this.fetchFn = options.fetchImpl ?? fetch
    this.fetchVersionFloorFn =
      options.fetchVersionFloorImpl ??
      ((port, version) => fetchEffectiveVersionFloor(port, version, { fetchImpl: this.fetchFn }))
    this.getPort = options.getPort
    this.stopServer = options.stopServer
    this.markQuitting = options.markQuitting
    this.onStateChange = options.onStateChange
    this.state = {
      status: 'idle',
      channel: options.initialChannel,
      currentVersion: options.currentVersion ?? defaultApp?.getVersion() ?? '0.0.0',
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

    this.client.autoDownload = false
    this.client.autoInstallOnAppQuit = true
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
    const changed = this.state.channel !== channel
    this.client.channel = channel === 'beta' ? 'beta' : 'latest'
    this.client.allowPrerelease = channel === 'beta'
    if (changed && this.state.status !== 'downloading') {
      this.emit({
        channel,
        status: 'idle',
        availableVersion: null,
        releaseNotes: null,
        releaseDate: null,
        downloadPercent: 0,
        floorStatus: null,
        floorReason: null,
        blockedReason: null,
        error: null,
      })
      return
    }
    this.emit({ channel })
  }

  private wireEvents(): void {
    this.client.on('checking-for-update', () => {
      this.emit({ status: 'checking', error: null, blockedReason: null })
    })

    this.client.on('update-available', (info: { version: string; releaseNotes?: unknown; releaseDate?: string }) => {
      const notes = sanitizeReleaseNotes(info.releaseNotes)
      const task = this.handleUpdateAvailable({
        version: info.version,
        releaseNotes: notes,
        releaseDate: info.releaseDate ?? null,
      }).finally(() => {
        if (this.pendingAvailableTask === task) {
          this.pendingAvailableTask = null
        }
      })
      this.pendingAvailableTask = task
    })

    this.client.on('update-not-available', () => {
      this.emit({
        status: 'not-available',
        availableVersion: null,
        downloadPercent: 0,
        error: null,
        checkedAt: new Date().toISOString(),
      })
    })

    this.client.on('download-progress', (progress: { percent?: number }) => {
      const percent = typeof progress?.percent === 'number' && Number.isFinite(progress.percent) ? progress.percent : 0
      this.emit({
        status: 'downloading',
        downloadPercent: Math.min(100, Math.max(0, Math.round(percent))),
      })
    })

    this.client.on('update-downloaded', (info: { version: string; releaseNotes?: unknown }) => {
      this.emit({
        status: 'downloaded',
        availableVersion: info.version,
        downloadPercent: 100,
        releaseNotes: sanitizeReleaseNotes(info.releaseNotes) ?? this.state.releaseNotes,
        error: null,
      })
    })

    this.client.on('error', (error: unknown) => {
      this.emit({
        status: 'error',
        error: error instanceof Error ? error.message : String(error),
        checkedAt: new Date().toISOString(),
      })
    })
  }

  private async fetchAbout(): Promise<AboutResponse | null> {
    try {
      const res = await this.fetchFn(`http://127.0.0.1:${this.getPort()}/api/about`)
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
    const defaultRepoUrl = 'https://github.com/trunghieudw/dev-orchestrator'
    let about: AboutResponse | null = null
    let floor: EffectiveVersionFloorResult | null = null
    try {
      ;[about, floor] = await Promise.all([
        this.fetchAbout(),
        this.fetchVersionFloorFn(this.getPort(), this.state.currentVersion),
      ])
    } catch {
      // Fall back to safe defaults so the update-available state is never stuck on 'checking'.
    }
    const fallbackUrl = `${(about?.repositoryUrl || defaultRepoUrl).replace(/\/+$/, '')}/releases/latest`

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
    if (!this.isPackaged) return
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
    if (this.state.status === 'downloading' || this.state.status === 'downloaded') {
      const current = this.getState()
      this.onStateChange(current)
      return current
    }
    if (this.activeCheckPromise) {
      return this.activeCheckPromise
    }

    const promise = this.runCheckForUpdates().finally(() => {
      if (this.activeCheckPromise === promise) {
        this.activeCheckPromise = null
      }
    })
    this.activeCheckPromise = promise
    return promise
  }

  private async runCheckForUpdates(): Promise<DesktopUpdateInfo> {
    if (!this.isPackaged) {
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
      await this.client.checkForUpdates()
      if (this.pendingAvailableTask) {
        await this.pendingAvailableTask
      }
    } catch (error) {
      if (this.pendingAvailableTask) {
        await this.pendingAvailableTask.catch(() => undefined)
      }
      const message = error instanceof Error ? error.message : String(error)
      if (this.state.status !== 'error' || this.state.error !== message) {
        this.emit({
          status: 'error',
          error: message,
          checkedAt: new Date().toISOString(),
        })
      }
    }
    return this.getState()
  }

  async downloadUpdate(): Promise<DesktopUpdateInfo> {
    if (!this.isPackaged) {
      return this.getState()
    }
    if (this.state.status === 'downloading' || this.state.status === 'downloaded') {
      return this.getState()
    }
    const floor = await this.fetchVersionFloorFn(this.getPort(), this.state.currentVersion)
    if (floor && (floor.status === 'manual_upgrade_required' || floor.status === 'unsupported')) {
      return this.emit({
        status: 'floor-blocked',
        floorStatus: floor.status,
        floorReason: floor.reason,
        downloadUrl: floor.downloadUrl,
      })
    }
    this.emit({ status: 'downloading', downloadPercent: 0, error: null })
    try {
      await this.client.downloadUpdate()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (this.state.status !== 'error' || this.state.error !== message) {
        this.emit({
          status: 'error',
          error: message,
          checkedAt: new Date().toISOString(),
        })
      }
    }
    return this.getState()
  }

  async safeQuitAndInstall(): Promise<{ blocked: boolean; reason: string | null }> {
    if (this.state.status !== 'downloaded') {
      const reason = 'Chưa tải xong gói cập nhật để cài đặt.'
      this.emit({ blockedReason: reason })
      return { blocked: true, reason }
    }
    try {
      const res = await this.fetchFn(`http://127.0.0.1:${this.getPort()}/api/health?fast=1`, {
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
    this.client.quitAndInstall(false, true)
    return { blocked: false, reason: null }
  }
}
