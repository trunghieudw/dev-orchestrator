import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import {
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
  it('trả về giá trị mặc định schemaVersion=1 khi file chưa tồn tại', () => {
    const home = makeTempHome()
    const settings = readDesktopSettings(home)
    assert.deepEqual(settings, defaultDesktopSettings())
    assert.equal(settings.schemaVersion, DESKTOP_SETTINGS_SCHEMA_VERSION)
  })

  it('ghi và đọc lại cấu hình hợp lệ với schemaVersion=1 trong thư mục tạm', () => {
    const home = makeTempHome()
    const saved = writeDesktopSettings(
      { autoLaunch: true, startHidden: true, updateChannel: 'beta', lastBootedVersion: '1.1.0' },
      home,
    )
    assert.equal(saved.schemaVersion, 1)
    assert.equal(saved.autoLaunch, true)
    assert.equal(saved.updateChannel, 'beta')
    assert.equal(saved.lastBootedVersion, '1.1.0')

    const reloaded = readDesktopSettings(home)
    assert.deepEqual(reloaded, saved)
    assert.equal(fs.existsSync(getDesktopSettingsPath(home)), true)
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
})
