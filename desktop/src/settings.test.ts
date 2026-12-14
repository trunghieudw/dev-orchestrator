import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import {
  DEFAULT_QUICK_CAPTURE_HOTKEY,
  defaultDesktopSettings,
  DESKTOP_SETTINGS_SCHEMA_VERSION,
  DesktopSchemaTooNewError,
  getDesktopSettingsPath,
  readDesktopSettings,
  writeDesktopSettings,
} from './settings'

const tempDirs: string[] = []

function makeTempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-orch-settings-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('desktop settings persistence', () => {
  it('trả về giá trị mặc định schemaVersion=2 (kèm CommandOrControl+Alt+N) khi file chưa tồn tại', () => {
    const home = makeTempHome()
    const settings = readDesktopSettings(home)
    assert.deepEqual(settings, defaultDesktopSettings())
    assert.equal(settings.schemaVersion, DESKTOP_SETTINGS_SCHEMA_VERSION)
    assert.equal(settings.quickCaptureEnabled, true)
    assert.equal(settings.quickCaptureHotkey, DEFAULT_QUICK_CAPTURE_HOTKEY)
  })

  it('tự migrate an toàn file schemaVersion=1 sang v2 và ghi/đọc lại phím tắt mới', () => {
    const home = makeTempHome()
    const settingsPath = getDesktopSettingsPath(home)
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
    fs.writeFileSync(
      settingsPath,
      JSON.stringify({ schemaVersion: 1, autoLaunch: true, updateChannel: 'stable', lastBootedVersion: '1.2.0' }),
      'utf8',
    )

    const migrated = readDesktopSettings(home)
    assert.equal(migrated.schemaVersion, 2)
    assert.equal(migrated.autoLaunch, true)
    assert.equal(migrated.quickCaptureEnabled, true)
    assert.equal(migrated.quickCaptureHotkey, DEFAULT_QUICK_CAPTURE_HOTKEY)

    const saved = writeDesktopSettings(
      {
        autoLaunch: true,
        startHidden: true,
        updateChannel: 'beta',
        lastBootedVersion: '1.2.5',
        quickCaptureEnabled: false,
        quickCaptureHotkey: 'Alt+Shift+N',
      },
      home,
    )
    assert.equal(saved.schemaVersion, 2)
    assert.equal(saved.quickCaptureEnabled, false)
    assert.equal(saved.quickCaptureHotkey, 'Alt+Shift+N')

    const reloaded = readDesktopSettings(home)
    assert.deepEqual(reloaded, saved)
    assert.equal(fs.existsSync(settingsPath), true)
  })

  it('từ chối đọc hoặc ghi đè khi schemaVersion lớn hơn bản hỗ trợ', () => {
    const home = makeTempHome()
    const settingsPath = getDesktopSettingsPath(home)
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true })
    const raw = `${JSON.stringify({ schemaVersion: 99, autoLaunch: true, updateChannel: 'beta' }, null, 2)}\n`
    fs.writeFileSync(settingsPath, raw, 'utf8')

    assert.throws(
      () => readDesktopSettings(home),
      (err: unknown) => err instanceof DesktopSchemaTooNewError && err.code === 'SCHEMA_VERSION_TOO_NEW',
    )
    assert.throws(
      () => writeDesktopSettings({ autoLaunch: false }, home),
      (err: unknown) => err instanceof DesktopSchemaTooNewError,
    )
    assert.equal(fs.readFileSync(settingsPath, 'utf8'), raw)
  })

  it('lưu và xóa justUpdatedFromVersion cho banner What’s New sau nâng cấp', () => {
    const home = makeTempHome()
    const afterUpgrade = writeDesktopSettings(
      { lastBootedVersion: '1.2.6', justUpdatedFromVersion: '1.2.5' },
      home,
    )
    assert.equal(afterUpgrade.justUpdatedFromVersion, '1.2.5')
    assert.equal(readDesktopSettings(home).justUpdatedFromVersion, '1.2.5')

    const dismissed = writeDesktopSettings({ justUpdatedFromVersion: null }, home)
    assert.equal(dismissed.justUpdatedFromVersion, null)
    assert.equal(readDesktopSettings(home).justUpdatedFromVersion, null)
  })
})
