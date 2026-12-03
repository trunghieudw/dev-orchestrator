import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { compareSemver, evaluateVersionFloor, loadVersionFloor } from './version-floor'

const tempFiles: string[] = []

afterEach(() => {
  while (tempFiles.length > 0) {
    const file = tempFiles.pop()!
    fs.rmSync(file, { recursive: true, force: true })
  }
})

describe('version-floor', () => {
  it('so sánh SemVer đúng cả pre-release và build metadata', () => {
    assert.equal(compareSemver('1.0.0', '1.0.0'), 0)
    assert.equal(compareSemver('v1.2.0+build.5', '1.2.0'), 0)
    assert.equal(compareSemver('1.0.1', '1.0.0'), 1)
    assert.equal(compareSemver('0.9.9', '1.0.0'), -1)
    assert.equal(compareSemver('1.0.0-alpha.1', '1.0.0'), -1)
    assert.equal(compareSemver('1.0.0-beta.2', '1.0.0-beta.10'), -1)
    assert.equal(compareSemver('1.0.0-rc.1', '1.0.0-beta.99'), 1)
  })

  it('đọc hợp đồng desktop-version-floor.json chuẩn ở thư mục gốc', () => {
    const contract = loadVersionFloor()
    assert.equal(contract.schemaVersion, 1)
    assert.equal(contract.minSupportedVersion, '1.0.0')
    assert.equal(contract.minAutoUpdateVersion, '1.0.0')
    assert.match(contract.downloadUrl, /^https:\/\/github\.com\//)
  })

  it('phân loại đúng ok, manual_upgrade_required và unsupported', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-orch-floor-'))
    tempFiles.push(dir)
    const floorPath = path.join(dir, 'desktop-version-floor.json')
    fs.writeFileSync(
      floorPath,
      JSON.stringify({
        schemaVersion: 1,
        minSupportedVersion: '1.1.0',
        minAutoUpdateVersion: '1.3.0',
        enforcedAt: '2026-12-03',
        reason: 'Bắt buộc chuẩn dữ liệu v1.1.0 và cơ chế delta mới từ v1.3.0.',
        downloadUrl: 'https://github.com/trunghieudw/dev-orchestrator/releases/latest',
      }),
      'utf8',
    )

    const floor = loadVersionFloor({ filePath: floorPath })
    assert.equal(evaluateVersionFloor('1.3.0', floor).status, 'ok')
    assert.equal(evaluateVersionFloor('1.2.5', floor).status, 'manual_upgrade_required')
    assert.equal(evaluateVersionFloor('1.0.9', floor).status, 'unsupported')
  })
})
