import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import { parseVerificationReportMarkdown, readTaskAiArtifacts } from './verification-report'

describe('verification-report parser & reader', () => {
  it('parses PASS, PARTIAL, BLOCKED and MISSING verdicts cleanly and redacts secrets', () => {
    assert.equal(parseVerificationReportMarkdown('').verdict, 'MISSING')

    const pass = parseVerificationReportMarkdown(
      [
        '---',
        'status: PASS',
        '---',
        '## Build',
        '- [x] Build PASS',
        '## Unit Test',
        '- [x] Tests PASS',
        '## Runtime',
        '- [x] Healthcheck PASS',
        '## Edge Case',
        '- [x] Edge case PASS',
        'Token glpat-test00000000000 should be redacted',
      ].join('\n'),
    )
    assert.equal(pass.verdict, 'PASS')
    assert.equal(pass.checks.build, true)
    assert.equal(pass.checks.test, true)
    assert.equal(pass.checks.runtime, true)
    assert.equal(pass.checks.edgeCases, true)
    assert.equal(pass.summaryExcerpt?.includes('glpat-test00000000000'), false)

    const partial = parseVerificationReportMarkdown('---\nstatus: PARTIAL\n---\nChưa thử giao diện trên máy ảo.')
    assert.equal(partial.verdict, 'PARTIAL')
    assert.equal(partial.uiNotTested, true)

    const blocked = parseVerificationReportMarkdown('---\nstatus: BLOCKED\n---\nThiếu VPN')
    assert.equal(blocked.verdict, 'BLOCKED')

    // Truncated / partial frontmatter does not throw
    const truncated = parseVerificationReportMarkdown('---\nstatus: PAS')
    assert.ok(['PASS', 'PARTIAL', 'BLOCKED', 'MISSING'].includes(truncated.verdict))
  })

  it('counts level-1 images in screenshots/ & assets/, checks handover.md, and ignores ENOENT safely', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-reader-'))
    try {
      const missing = readTaskAiArtifacts('ACME-9999', { tasksRootOverride: tmpRoot })
      assert.equal(missing.hasVerificationReport, false)
      assert.equal(missing.verification.verdict, 'MISSING')
      assert.equal(missing.totalVisualProofCount, 0)
      assert.equal(missing.locked, false)

      const taskDir = path.join(tmpRoot, 'ACME-1042')
      fs.mkdirSync(path.join(taskDir, 'screenshots', 'nested'), { recursive: true })
      fs.mkdirSync(path.join(taskDir, 'assets'), { recursive: true })
      fs.writeFileSync(path.join(taskDir, 'verification-report.md'), '---\nstatus: PASS\n---\nAll checks OK\n', 'utf8')
      fs.writeFileSync(path.join(taskDir, 'handover.md'), '# Handover\n', 'utf8')
      fs.writeFileSync(path.join(taskDir, 'screenshots', '01-ok.png'), 'png')
      fs.writeFileSync(path.join(taskDir, 'screenshots', '02-ok.webp'), 'webp')
      fs.writeFileSync(path.join(taskDir, 'screenshots', 'notes.txt'), 'not an image')
      fs.writeFileSync(path.join(taskDir, 'screenshots', 'nested', 'ignored.png'), 'nested')
      fs.writeFileSync(path.join(taskDir, 'assets', 'design.jpg'), 'jpg')

      const snap = readTaskAiArtifacts('ACME-1042', { tasksRootOverride: tmpRoot })
      assert.equal(snap.hasVerificationReport, true)
      assert.equal(snap.hasHandover, true)
      assert.equal(snap.verification.verdict, 'PASS')
      assert.equal(snap.screenshotCount, 2)
      assert.equal(snap.assetCount, 1)
      assert.equal(snap.totalVisualProofCount, 3)

      // Path traversal blocked safely
      const traversal = readTaskAiArtifacts('../escape', { tasksRootOverride: tmpRoot })
      assert.equal(traversal.signature, 'invalid-path')
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })
})
