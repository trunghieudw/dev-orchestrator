import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { backupDataBeforeUpgrade } from './backup'

const tempDirs: string[] = []

function makeTempHome(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-orch-backup-'))
  tempDirs.push(dir)
  fs.mkdirSync(path.join(dir, 'data', 'api-tests'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'data', 'notes', 'tasks', 'ACME-101'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'data', 'dev-notes.json'), JSON.stringify({ schemaVersion: 2, notes: [] }), 'utf8')
  fs.writeFileSync(path.join(dir, 'data', 'notes', 'tasks', 'ACME-101', 'note--1.md'), '# Sample Note\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'data', 'timers.json.tmp'), '{"temp":true}', 'utf8')
  fs.writeFileSync(
    path.join(dir, 'data', 'api-tests', 'ACME-101.json'),
    JSON.stringify({ schemaVersion: 1, cases: [] }),
    'utf8',
  )
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('desktop backupDataBeforeUpgrade', () => {
  it('bỏ qua khi version không thay đổi hoặc thiếu version cũ', () => {
    const home = makeTempHome()
    assert.equal(backupDataBeforeUpgrade(home, '1.0.0', '1.0.0').created, false)
    assert.equal(backupDataBeforeUpgrade(home, '', '1.0.0').created, false)
    assert.equal(fs.existsSync(path.join(home, 'backups')), false)
  })

  it('sao lưu đầy đủ data/ trừ *.tmp khi chuyển sang version mới', () => {
    const home = makeTempHome()
    const result = backupDataBeforeUpgrade(home, '1.0.0', '1.1.0', {
      now: new Date('2026-12-03T10:15:30.000Z'),
    })

    assert.equal(result.created, true)
    assert.equal(result.reason, 'backed_up')
    assert.ok(result.backupDir)
    assert.equal(fs.existsSync(path.join(result.backupDir!, 'dev-notes.json')), true)
    assert.equal(fs.existsSync(path.join(result.backupDir!, 'api-tests', 'ACME-101.json')), true)
    assert.equal(fs.existsSync(path.join(result.backupDir!, 'notes', 'tasks', 'ACME-101', 'note--1.md')), true)
    assert.equal(fs.existsSync(path.join(result.backupDir!, 'timers.json.tmp')), false)
    assert.equal(fs.existsSync(path.join(result.backupDir!, 'backup-meta.json')), true)
  })

  it('giữ tối đa 5 thư mục backup gần nhất và tự xóa bản cũ hơn', () => {
    const home = makeTempHome()
    const createdDirs: string[] = []
    for (let i = 1; i <= 7; i += 1) {
      const stamp = new Date(Date.UTC(2026, 11, i, 12, 0, 0))
      const res = backupDataBeforeUpgrade(home, `1.0.${i - 1}`, `1.0.${i}`, { now: stamp, maxBackups: 5 })
      assert.equal(res.created, true)
      createdDirs.push(res.backupDir!)
      fs.utimesSync(res.backupDir!, stamp, stamp)
    }

    const remaining = fs.readdirSync(path.join(home, 'backups'))
    assert.equal(remaining.length, 5)
    assert.equal(fs.existsSync(createdDirs[0]!), false)
    assert.equal(fs.existsSync(createdDirs[1]!), false)
    assert.equal(fs.existsSync(createdDirs[6]!), true)
  })
})
