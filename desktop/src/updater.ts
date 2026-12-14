import type { UpdateChannel } from './settings'
import { fetchEffectiveVersionFloor, type EffectiveVersionFloorResult } from './version-floor'

export const STATIC_PAGES_URL = 'https://trunghieudw.github.io/dev-orchestrator/'
export const STATIC_LATEST_RELEASE_URL = 'https://trunghieudw.github.io/dev-orchestrator/latest-release.json'

export type UpdateStatus =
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
  status: UpdateStatus
  channel: UpdateChannel
  currentVersion: string
  availableVersion: string | null
  latestVersion: string | null
  releaseNotes: string | null
  releaseDate: string | null
  downloadPercent: number
  percent: number
  transferredBytes: number
  totalBytes: number
  bytesPerSecond: number
  sha512Verified: boolean
  isVersionFloorBlocked: boolean
  minimumSupportedVersion: string | null
  activeSubmissionsCount: number
  floorStatus: 'ok' | 'manual_upgrade_required' | 'unsupported' | null
  floorReason: string | null
  downloadUrl: string | null
  blockedReason: string | null
  error: string | null
  checkedAt: string | null
  lastCheckedAt: string | null
  justUpdatedFromVersion: string | null
  deferredUntilQuit: boolean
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
  initialJustUpdatedFromVersion?: string | null
  getPort: () => number
  stopServer: () => Promise<void>
  markQuitting: () => void
  onStateChange: (state: DesktopUpdateInfo) => void
  onDismissJustUpdated?: () => void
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
    return (
      raw
        .replace(/<script[\s\S]*?<\/script>/gi, '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+\n/g, '\n')
        .trim() || null
    )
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

function nonNegativeNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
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
  private readonly onDismissJustUpdated?: () => void
  private timer: NodeJS.Timeout | null = null
  private interval: NodeJS.Timeout | null = null
  private busyPollTimer: NodeJS.Timeout | null = null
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
    this.onDismissJustUpdated = options.onDismissJustUpdated
    const justUpdatedFrom =
      typeof options.initialJustUpdatedFromVersion === 'string' && options.initialJustUpdatedFromVersion.trim()
        ? options.initialJustUpdatedFromVersion.trim()
        : null

    this.state = {
      status: 'idle',
      channel: options.initialChannel,
      currentVersion: options.currentVersion ?? defaultApp?.getVersion() ?? '0.0.0',
      availableVersion: null,
      latestVersion: null,
      releaseNotes: null,
      releaseDate: null,
      downloadPercent: 0,
      percent: 0,
      transferredBytes: 0,
      totalBytes: 0,
      bytesPerSecond: 0,
      sha512Verified: false,
      isVersionFloorBlocked: false,
      minimumSupportedVersion: null,
      activeSubmissionsCount: 0,
      floorStatus: null,
      floorReason: null,
      downloadUrl: STATIC_PAGES_URL,
      blockedReason: null,
      error: null,
      checkedAt: null,
      lastCheckedAt: null,
      justUpdatedFromVersion: justUpdatedFrom,
      deferredUntilQuit: false,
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
    if (this.state.status !== 'deferred-busy') {
      this.stopBusyWatch()
    }
    this.onStateChange(this.getState())
    return this.getState()
  }

  applyChannel(channel: UpdateChannel): void {
    const changed = this.state.channel !== channel
    this.client.channel = channel === 'beta' ? 'beta' : 'latest'
    this.client.allowPrerelease = channel === 'beta'
    if (
      changed &&
      this.state.status !== 'downloading' &&
      this.state.status !== 'downloaded' &&
      this.state.status !== 'deferred-busy'
    ) {
      this.emit({
        channel,
        status: 'idle',
        availableVersion: null,
        latestVersion: null,
        releaseNotes: null,
        releaseDate: null,
        downloadPercent: 0,
        percent: 0,
        transferredBytes: 0,
        totalBytes: 0,
        bytesPerSecond: 0,
        sha512Verified: false,
        isVersionFloorBlocked: false,
        minimumSupportedVersion: null,
        activeSubmissionsCount: 0,
        floorStatus: null,
        floorReason: null,
        blockedReason: null,
        error: null,
        deferredUntilQuit: false,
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
      const stamp = new Date().toISOString()
      this.emit({
        status: 'not-available',
        availableVersion: null,
        latestVersion: null,
        downloadPercent: 0,
        percent: 0,
        transferredBytes: 0,
        totalBytes: 0,
        bytesPerSecond: 0,
        sha512Verified: false,
        isVersionFloorBlocked: false,
        activeSubmissionsCount: 0,
        error: null,
        checkedAt: stamp,
        lastCheckedAt: stamp,
      })
    })

    this.client.on(
      'download-progress',
      (progress: { percent?: number; transferred?: number; total?: number; bytesPerSecond?: number }) => {
        const rawPercent =
          typeof progress?.percent === 'number' && Number.isFinite(progress.percent) ? progress.percent : 0
        const rounded = Math.min(100, Math.max(0, Math.round(rawPercent)))
        const totalBytes = nonNegativeNumber(progress?.total)
        const transferredBytes = nonNegativeNumber(progress?.transferred)
        const bytesPerSecond = nonNegativeNumber(progress?.bytesPerSecond)
        this.emit({
          status: 'downloading',
          downloadPercent: rounded,
          percent: rounded,
          transferredBytes,
          totalBytes,
          bytesPerSecond,
          error: null,
        })
      },
    )

    this.client.on('update-downloaded', (info: { version: string; releaseNotes?: unknown; sha512?: unknown }) => {
      const notes = sanitizeReleaseNotes(info.releaseNotes) ?? this.state.releaseNotes
      const finalTotal = this.state.totalBytes
      this.emit({
        status: 'downloaded',
        availableVersion: info.version,
        latestVersion: info.version,
        downloadPercent: 100,
        percent: 100,
        transferredBytes: finalTotal > 0 ? finalTotal : this.state.transferredBytes,
        bytesPerSecond: 0,
        sha512Verified: Boolean(info.sha512 ?? true),
        isVersionFloorBlocked: false,
        activeSubmissionsCount: 0,
        releaseNotes: notes,
        error: null,
      })
      void this.syncBusyLock()
    })

    this.client.on('error', (error: unknown) => {
      const stamp = new Date().toISOString()
      this.emit({
        status: 'error',
        bytesPerSecond: 0,
        error: error instanceof Error ? error.message : String(error),
        checkedAt: stamp,
        lastCheckedAt: stamp,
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

  private async readActiveSubmissionsCount(): Promise<number> {
    try {
      const res = await this.fetchFn(`http://127.0.0.1:${this.getPort()}/api/health?fast=1`, {
        signal: AbortSignal.timeout(3000),
      })
      if (!res.ok) return 0
      const health = (await res.json()) as { activeSubmissions?: unknown }
      return typeof health.activeSubmissions === 'number' && health.activeSubmissions > 0
        ? Math.floor(health.activeSubmissions)
        : 0
    } catch {
      return 0
    }
  }

  private stopBusyWatch(): void {
    if (this.busyPollTimer) {
      clearInterval(this.busyPollTimer)
      this.busyPollTimer = null
    }
  }

  private startBusyWatch(): void {
    if (this.busyPollTimer) return
    this.busyPollTimer = setInterval(() => {
      void this.syncBusyLock()
    }, 2000)
    if (typeof this.busyPollTimer.unref === 'function') this.busyPollTimer.unref()
  }

  async syncBusyLock(): Promise<DesktopUpdateInfo> {
    if (this.state.status !== 'downloaded' && this.state.status !== 'deferred-busy') {
      return this.getState()
    }
    const active = await this.readActiveSubmissionsCount()
    if (active > 0) {
      this.startBusyWatch()
      return this.emit({
        status: 'deferred-busy',
        activeSubmissionsCount: active,
        blockedReason: `Đang hoàn tất ${active} tác vụ Jira — sẽ tự mở khóa ngay sau đó.`,
      })
    }
    if (this.state.status === 'deferred-busy' || this.state.activeSubmissionsCount !== 0 || this.state.blockedReason) {
      return this.emit({
        status: 'downloaded',
        activeSubmissionsCount: 0,
        blockedReason: null,
      })
    }
    return this.getState()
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
    const stamp = new Date().toISOString()

    if (floor && (floor.status === 'manual_upgrade_required' || floor.status === 'unsupported')) {
      this.emit({
        status: 'floor-blocked',
        availableVersion: meta.version,
        latestVersion: meta.version,
        releaseNotes: meta.releaseNotes,
        releaseDate: meta.releaseDate,
        floorStatus: floor.status,
        floorReason: floor.reason,
        isVersionFloorBlocked: true,
        minimumSupportedVersion: floor.minAutoUpdateVersion || floor.minSupportedVersion || null,
        downloadUrl: floor.downloadUrl || fallbackUrl,
        checkedAt: stamp,
        lastCheckedAt: stamp,
      })
      return
    }

    this.emit({
      status: 'available',
      availableVersion: meta.version,
      latestVersion: meta.version,
      releaseNotes: meta.releaseNotes,
      releaseDate: meta.releaseDate,
      floorStatus: floor?.status ?? 'ok',
      floorReason: null,
      isVersionFloorBlocked: false,
      minimumSupportedVersion: floor?.minSupportedVersion ?? null,
      downloadUrl: fallbackUrl,
      checkedAt: stamp,
      lastCheckedAt: stamp,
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
    this.stopBusyWatch()
  }

  async checkForUpdates(): Promise<DesktopUpdateInfo> {
    if (
      this.state.status === 'downloading' ||
      this.state.status === 'downloaded' ||
      this.state.status === 'deferred-busy'
    ) {
      if (this.state.status !== 'downloading') {
        return this.syncBusyLock()
      }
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
      const stamp = new Date().toISOString()
      let latestTag: string | null = null
      let publishedAt: string | null = null
      try {
        const res = await this.fetchFn(STATIC_LATEST_RELEASE_URL, { signal: AbortSignal.timeout(2500) })
        if (res.ok) {
          const payload = (await res.json()) as { tag_name?: unknown; published_at?: unknown }
          if (typeof payload.tag_name === 'string' && payload.tag_name.trim()) {
            latestTag = payload.tag_name.trim().replace(/^v/i, '')
          }
          if (typeof payload.published_at === 'string' && payload.published_at.trim()) {
            publishedAt = payload.published_at.trim()
          }
        }
      } catch {
        // Static metadata probe is optional in dev mode.
      }
      return this.emit({
        status: 'not-available',
        latestVersion: latestTag,
        releaseDate: publishedAt ?? this.state.releaseDate,
        error: null,
        blockedReason: null,
        downloadUrl: fallbackUrl || STATIC_PAGES_URL,
        checkedAt: stamp,
        lastCheckedAt: stamp,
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
      const stamp = new Date().toISOString()
      if (this.state.status !== 'error' || this.state.error !== message) {
        this.emit({
          status: 'error',
          error: message,
          checkedAt: stamp,
          lastCheckedAt: stamp,
        })
      }
    }
    return this.getState()
  }

  async downloadUpdate(): Promise<DesktopUpdateInfo> {
    if (!this.isPackaged) {
      return this.getState()
    }
    if (
      this.state.status === 'downloading' ||
      this.state.status === 'downloaded' ||
      this.state.status === 'deferred-busy'
    ) {
      return this.getState()
    }
    const floor = await this.fetchVersionFloorFn(this.getPort(), this.state.currentVersion)
    if (floor && (floor.status === 'manual_upgrade_required' || floor.status === 'unsupported')) {
      return this.emit({
        status: 'floor-blocked',
        floorStatus: floor.status,
        floorReason: floor.reason,
        isVersionFloorBlocked: true,
        minimumSupportedVersion: floor.minAutoUpdateVersion || floor.minSupportedVersion || null,
        downloadUrl: floor.downloadUrl,
      })
    }
    this.emit({
      status: 'downloading',
      downloadPercent: 0,
      percent: 0,
      transferredBytes: 0,
      totalBytes: 0,
      bytesPerSecond: 0,
      sha512Verified: false,
      error: null,
      blockedReason: null,
    })
    try {
      await this.client.downloadUpdate()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const stamp = new Date().toISOString()
      if (this.state.status !== 'error' || this.state.error !== message) {
        this.emit({
          status: 'error',
          bytesPerSecond: 0,
          error: message,
          checkedAt: stamp,
          lastCheckedAt: stamp,
        })
      }
    }
    return this.getState()
  }

  installLaterOnQuit(): DesktopUpdateInfo {
    this.client.autoInstallOnAppQuit = true
    return this.emit({
      deferredUntilQuit: true,
      blockedReason: null,
    })
  }

  dismissJustUpdatedBanner(): DesktopUpdateInfo {
    if (this.state.justUpdatedFromVersion !== null) {
      this.onDismissJustUpdated?.()
      return this.emit({ justUpdatedFromVersion: null })
    }
    this.onDismissJustUpdated?.()
    return this.getState()
  }

  async safeQuitAndInstall(): Promise<{ blocked: boolean; reason: string | null }> {
    if (this.state.status !== 'downloaded' && this.state.status !== 'deferred-busy') {
      const reason = 'Chưa tải xong gói cập nhật để cài đặt.'
      this.emit({ blockedReason: reason })
      return { blocked: true, reason }
    }

    const active = await this.readActiveSubmissionsCount()
    if (active > 0) {
      const reason = `Đang hoàn tất ${active} tác vụ Jira — sẽ tự mở khóa ngay sau đó.`
      this.startBusyWatch()
      this.emit({
        status: 'deferred-busy',
        activeSubmissionsCount: active,
        blockedReason: reason,
      })
      return { blocked: true, reason }
    }

    if (this.state.status === 'deferred-busy') {
      this.emit({ status: 'downloaded', activeSubmissionsCount: 0, blockedReason: null })
    }

    this.markQuitting()
    this.stopSchedule()
    await this.stopServer()
    this.client.quitAndInstall(false, true)
    return { blocked: false, reason: null }
  }
}
