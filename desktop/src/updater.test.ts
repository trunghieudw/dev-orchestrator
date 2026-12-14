import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { describe, it } from 'node:test'
import { DesktopUpdater, type AutoUpdaterLike, type DesktopUpdateInfo } from './updater'
import type { EffectiveVersionFloorResult } from './version-floor'

class FakeAutoUpdater extends EventEmitter implements AutoUpdaterLike {
  autoDownload = true
  autoInstallOnAppQuit = false
  channel: string | null = null
  allowPrerelease = false
  checkCalls = 0
  downloadCalls = 0
  quitAndInstallCalls: Array<{ isSilent?: boolean; isForceRunAfter?: boolean }> = []
  onCheckImpl: () => Promise<unknown> = async () => undefined
  onDownloadImpl: () => Promise<unknown> = async () => undefined

  async checkForUpdates(): Promise<unknown> {
    this.checkCalls += 1
    return this.onCheckImpl()
  }

  async downloadUpdate(): Promise<unknown> {
    this.downloadCalls += 1
    return this.onDownloadImpl()
  }

  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void {
    this.quitAndInstallCalls.push({ isSilent, isForceRunAfter })
  }
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

describe('DesktopUpdater', () => {
  it('awaits async version-floor check so checkForUpdates returns available instead of checking', async () => {
    const fake = new FakeAutoUpdater()
    const states: DesktopUpdateInfo[] = []

    fake.onCheckImpl = async () => {
      fake.emit('checking-for-update')
      // Mirrors electron-updater: emits update-available synchronously right before resolving.
      fake.emit('update-available', {
        version: '1.0.3',
        releaseNotes: '<p>Fix auto-update race condition</p>',
        releaseDate: '2026-12-11T09:45:13.031Z',
      })
      return { isUpdateAvailable: true }
    }

    const updater = new DesktopUpdater({
      initialChannel: 'stable',
      getPort: () => 3456,
      stopServer: async () => undefined,
      markQuitting: () => undefined,
      onStateChange: (state) => states.push(state),
      autoUpdaterClient: fake,
      isPackaged: true,
      currentVersion: '1.0.2',
      fetchImpl: (async () => {
        await delay(25)
        return jsonResponse(200, { repositoryUrl: 'https://github.com/trunghieudw/dev-orchestrator' })
      }) as typeof fetch,
      fetchVersionFloorImpl: async () => {
        await delay(40)
        return {
          source: 'remote',
          status: 'ok',
          currentVersion: '1.0.2',
          minSupportedVersion: '1.0.0',
          minAutoUpdateVersion: '1.0.0',
          reason: '',
          downloadUrl: 'https://github.com/trunghieudw/dev-orchestrator/releases/latest',
        }
      },
    })

    const result = await updater.checkForUpdates()
    assert.equal(result.status, 'available')
    assert.equal(result.availableVersion, '1.0.3')
    assert.equal(result.releaseNotes, 'Fix auto-update race condition')
    assert.equal(result.floorStatus, 'ok')
    assert.equal(states.at(-1)?.status, 'available')
  })

  it('returns floor-blocked cleanly when version floor requires manual upgrade', async () => {
    const fake = new FakeAutoUpdater()
    fake.onCheckImpl = async () => {
      fake.emit('checking-for-update')
      fake.emit('update-available', { version: '2.0.0', releaseNotes: 'Breaking schema' })
    }

    const floorResult: EffectiveVersionFloorResult = {
      source: 'remote',
      status: 'manual_upgrade_required',
      currentVersion: '1.0.2',
      minSupportedVersion: '1.0.0',
      minAutoUpdateVersion: '1.5.0',
      reason: 'Vui lòng tải bộ cài mới.',
      downloadUrl: 'https://github.com/trunghieudw/dev-orchestrator/releases/latest',
    }

    const updater = new DesktopUpdater({
      initialChannel: 'stable',
      getPort: () => 3456,
      stopServer: async () => undefined,
      markQuitting: () => undefined,
      onStateChange: () => undefined,
      autoUpdaterClient: fake,
      isPackaged: true,
      currentVersion: '1.0.2',
      fetchImpl: (async () => jsonResponse(200, {})) as typeof fetch,
      fetchVersionFloorImpl: async () => {
        await delay(20)
        return floorResult
      },
    })

    const result = await updater.checkForUpdates()
    assert.equal(result.status, 'floor-blocked')
    assert.equal(result.floorStatus, 'manual_upgrade_required')
    assert.equal(result.isVersionFloorBlocked, true)
    assert.equal(result.minimumSupportedVersion, '1.5.0')
    assert.equal(result.floorReason, 'Vui lòng tải bộ cài mới.')
  })

  it('coalesces concurrent checkForUpdates calls and preserves downloaded state', async () => {
    const fake = new FakeAutoUpdater()
    fake.onCheckImpl = async () => {
      fake.emit('checking-for-update')
      await delay(15)
      fake.emit('update-available', { version: '1.0.3' })
    }
    fake.onDownloadImpl = async () => {
      fake.emit('download-progress', { percent: 55.4 })
      fake.emit('update-downloaded', { version: '1.0.3' })
    }

    const updater = new DesktopUpdater({
      initialChannel: 'stable',
      getPort: () => 3456,
      stopServer: async () => undefined,
      markQuitting: () => undefined,
      onStateChange: () => undefined,
      autoUpdaterClient: fake,
      isPackaged: true,
      currentVersion: '1.0.2',
      fetchImpl: (async () => jsonResponse(200, {})) as typeof fetch,
      fetchVersionFloorImpl: async () => {
        await delay(20)
        return null
      },
    })

    const [first, second] = await Promise.all([updater.checkForUpdates(), updater.checkForUpdates()])
    assert.equal(fake.checkCalls, 1)
    assert.equal(first.status, 'available')
    assert.equal(second.status, 'available')

    const downloaded = await updater.downloadUpdate()
    assert.equal(downloaded.status, 'downloaded')
    assert.equal(downloaded.downloadPercent, 100)

    // Subsequent checkForUpdates must NOT overwrite downloaded state back to checking.
    const afterCheck = await updater.checkForUpdates()
    assert.equal(fake.checkCalls, 1)
    assert.equal(afterCheck.status, 'downloaded')
  })

  it('captures downloadUpdate errors cleanly without unhandled rejection', async () => {
    const fake = new FakeAutoUpdater()
    fake.onDownloadImpl = async () => {
      throw new Error('ERR_UPDATER_NETWORK_TIMEOUT')
    }

    const updater = new DesktopUpdater({
      initialChannel: 'stable',
      getPort: () => 3456,
      stopServer: async () => undefined,
      markQuitting: () => undefined,
      onStateChange: () => undefined,
      autoUpdaterClient: fake,
      isPackaged: true,
      currentVersion: '1.0.2',
      fetchImpl: (async () => jsonResponse(200, {})) as typeof fetch,
      fetchVersionFloorImpl: async () => null,
    })

    const result = await updater.downloadUpdate()
    assert.equal(result.status, 'error')
    assert.equal(result.error, 'ERR_UPDATER_NETWORK_TIMEOUT')
  })

  it('blocks safeQuitAndInstall when not downloaded or activeSubmissions > 0, installs when clear', async () => {
    const fake = new FakeAutoUpdater()
    let activeSubmissions = 1
    let stopServerCount = 0
    let markQuittingCount = 0

    fake.onDownloadImpl = async () => {
      fake.emit('update-downloaded', { version: '1.0.3' })
    }

    const updater = new DesktopUpdater({
      initialChannel: 'stable',
      getPort: () => 3456,
      stopServer: async () => {
        stopServerCount += 1
      },
      markQuitting: () => {
        markQuittingCount += 1
      },
      onStateChange: () => undefined,
      autoUpdaterClient: fake,
      isPackaged: true,
      currentVersion: '1.0.2',
      fetchImpl: (async () => jsonResponse(200, { activeSubmissions })) as typeof fetch,
      fetchVersionFloorImpl: async () => null,
    })

    const beforeDownload = await updater.safeQuitAndInstall()
    assert.equal(beforeDownload.blocked, true)
    assert.equal(fake.quitAndInstallCalls.length, 0)

    await updater.downloadUpdate()

    const blockedBySubmission = await updater.safeQuitAndInstall()
    assert.equal(blockedBySubmission.blocked, true)
    assert.equal(fake.quitAndInstallCalls.length, 0)

    activeSubmissions = 0
    const allowed = await updater.safeQuitAndInstall()
    assert.equal(allowed.blocked, false)
    assert.equal(markQuittingCount, 1)
    assert.equal(stopServerCount, 1)
    assert.deepEqual(fake.quitAndInstallCalls, [{ isSilent: false, isForceRunAfter: true }])
  })

  it('resets stale available update state when switching update channel', async () => {
    const fake = new FakeAutoUpdater()
    fake.onCheckImpl = async () => {
      fake.emit('checking-for-update')
      fake.emit('update-available', { version: '1.0.3' })
    }

    const updater = new DesktopUpdater({
      initialChannel: 'stable',
      getPort: () => 3456,
      stopServer: async () => undefined,
      markQuitting: () => undefined,
      onStateChange: () => undefined,
      autoUpdaterClient: fake,
      isPackaged: true,
      currentVersion: '1.0.2',
      fetchImpl: (async () => jsonResponse(200, {})) as typeof fetch,
      fetchVersionFloorImpl: async () => null,
    })

    await updater.checkForUpdates()
    assert.equal(updater.getState().status, 'available')

    updater.applyChannel('beta')
    assert.equal(fake.channel, 'beta')
    assert.equal(fake.allowPrerelease, true)
    assert.equal(updater.getState().status, 'idle')
    assert.equal(updater.getState().availableVersion, null)
  })

  it('tracks download bytes/speed, deferred-busy activeSubmissions lock/unlock, installLaterOnQuit, and justUpdatedFromVersion', async () => {
    const fake = new FakeAutoUpdater()
    let activeSubmissions = 2
    let dismissCallbackCount = 0

    fake.onDownloadImpl = async () => {
      fake.emit('download-progress', {
        percent: 48.6,
        transferred: 25 * 1024 * 1024,
        total: 50 * 1024 * 1024,
        bytesPerSecond: 4 * 1024 * 1024,
      })
      assert.equal(updater.getState().status, 'downloading')
      assert.equal(updater.getState().percent, 49)
      assert.equal(updater.getState().transferredBytes, 25 * 1024 * 1024)
      assert.equal(updater.getState().totalBytes, 50 * 1024 * 1024)
      assert.equal(updater.getState().bytesPerSecond, 4 * 1024 * 1024)

      fake.emit('update-downloaded', {
        version: '1.2.6',
        releaseNotes: '## Tính năng\n- Thêm UX cập nhật mới',
        sha512: 'deadbeef',
      })
    }

    const updater = new DesktopUpdater({
      initialChannel: 'beta',
      initialJustUpdatedFromVersion: '1.2.0',
      getPort: () => 3456,
      stopServer: async () => undefined,
      markQuitting: () => undefined,
      onStateChange: () => undefined,
      onDismissJustUpdated: () => {
        dismissCallbackCount += 1
      },
      autoUpdaterClient: fake,
      isPackaged: true,
      currentVersion: '1.2.5',
      fetchImpl: (async () => jsonResponse(200, { activeSubmissions })) as typeof fetch,
      fetchVersionFloorImpl: async () => null,
    })

    assert.equal(updater.getState().justUpdatedFromVersion, '1.2.0')
    updater.dismissJustUpdatedBanner()
    assert.equal(updater.getState().justUpdatedFromVersion, null)
    assert.equal(dismissCallbackCount, 1)

    await updater.downloadUpdate()
    await delay(15)
    assert.equal(updater.getState().status, 'deferred-busy')
    assert.equal(updater.getState().activeSubmissionsCount, 2)
    assert.equal(updater.getState().sha512Verified, true)
    assert.equal(updater.getState().latestVersion, '1.2.6')

    const blocked = await updater.safeQuitAndInstall()
    assert.equal(blocked.blocked, true)
    assert.equal(updater.getState().status, 'deferred-busy')

    const later = updater.installLaterOnQuit()
    assert.equal(later.deferredUntilQuit, true)
    assert.equal(fake.autoInstallOnAppQuit, true)

    activeSubmissions = 0
    await updater.syncBusyLock()
    assert.equal(updater.getState().status, 'downloaded')
    assert.equal(updater.getState().activeSubmissionsCount, 0)
    assert.equal(updater.getState().blockedReason, null)

    const allowed = await updater.safeQuitAndInstall()
    assert.equal(allowed.blocked, false)
    assert.equal(fake.quitAndInstallCalls.length, 1)
    updater.stopSchedule()
  })
})
