import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { SchemaVersionTooNewError } from './storage-guard'
import {
  buildAllowedBranchRegex,
  createDefaultWorkflowPolicy,
  isBranchAllowedByPolicy,
  isPastStagingCutoff,
  isValidProdTag,
  isValidQcTag,
  validateWorkflowPolicy,
} from './workflow-policy'
import {
  readWorkflowPolicy,
  resetWorkflowPolicy,
  saveWorkflowPolicy,
  setWorkflowPolicyFileForTests,
} from '../services/workflow-policy.service'

const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-orch-wf-policy-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  setWorkflowPolicyFileForTests(null)
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('workflow-policy & workflow-policy.service', () => {
  it('mặc định tắt (Progressive Disclosure) với dữ liệu trung lập chuẩn Zero-Leak', () => {
    const policy = createDefaultWorkflowPolicy()
    assert.equal(policy.schemaVersion, 1)
    assert.equal(policy.enabled, false)
    assert.equal(policy.branches.staging, 'staging')
    assert.equal(policy.branches.develop, 'develop')
    assert.equal(policy.jiraStatuses.story.inReview, 'In Review')
    assert.equal(policy.jiraStatuses.story.readyForProd, 'Ready for Prod')
    assert.equal(policy.gitlab.baseUrl, 'https://gitlab.example.com')
  })

  it('validateWorkflowPolicy chấp nhận patch hợp lệ và chặn ref/regex/url sai', () => {
    const valid = validateWorkflowPolicy({
      enabled: true,
      branches: { defaultFeaturePrefix: 'feat', conflictSuffix: '-develop', cleanRebuildSuffix: '-v2' },
    })
    assert.equal(valid.enabled, true)
    assert.ok(valid.branches.allowedPrefixes.includes('feat'))

    assert.throws(() => validateWorkflowPolicy({ branches: { staging: '-bad-ref' } }))
    assert.throws(() => validateWorkflowPolicy({ branches: { conflictSuffix: '-v2', cleanRebuildSuffix: '-v2' } }))
    assert.throws(() => validateWorkflowPolicy({ tags: { qcPattern: '[unclosed(' } }))
    assert.throws(() => validateWorkflowPolicy({ gitlab: { baseUrl: 'ftp://gitlab.example.com' } }))
    assert.throws(() => validateWorkflowPolicy({ schedule: { timezone: 'Invalid/Timezone_999' } }))
  })

  it('buildAllowedBranchRegex chấp nhận feat/fix/feature/bugfix/hotfix và hậu tố -develop/-v2', () => {
    const policy = createDefaultWorkflowPolicy()
    const regex = buildAllowedBranchRegex(policy)
    assert.equal(regex.test('feat/ACME-1042-inventory-receipt'), true)
    assert.equal(regex.test('fix/ACME-1042-round-amount'), true)
    assert.equal(regex.test('feature/ACME-1042-legacy-compatible'), true)
    assert.equal(regex.test('hotfix/ACME-999-urgent-patch'), true)
    assert.equal(regex.test('feat/ACME-1042-inventory-receipt-develop'), true)
    assert.equal(regex.test('feat/ACME-1042-inventory-receipt-v2'), true)
    assert.equal(isBranchAllowedByPolicy('random/ACME-1042-test', policy), false)
    assert.equal(isBranchAllowedByPolicy('feat/bad_key-test', policy), false)
  })

  it('kiểm tra QC tag, Prod tag và lịch cutoff Staging theo timezone', () => {
    const policy = createDefaultWorkflowPolicy()
    assert.equal(isValidQcTag('qc-v1.4.2', policy), true)
    assert.equal(isValidQcTag('qc-1.4.2', policy), false)
    assert.equal(isValidProdTag('v2026.12.22', policy), true)
    assert.equal(isValidProdTag('v2026.12.22.1', policy), true)
    assert.equal(isValidProdTag('release-2026', policy), false)

    // Tuesday 16:30 ICT -> 09:30 UTC (before Tuesday 17:00 ICT cutoff)
    const beforeCutoff = new Date('2026-12-22T09:30:00.000Z')
    assert.equal(isPastStagingCutoff(policy, beforeCutoff).isPastCutoff, false)

    // Tuesday 18:00 ICT -> 11:00 UTC (after Tuesday 17:00 ICT cutoff)
    const afterCutoff = new Date('2026-12-22T11:00:00.000Z')
    const evalAfter = isPastStagingCutoff(policy, afterCutoff)
    assert.equal(evalAfter.isPastCutoff, true)
    assert.equal(evalAfter.shouldBlock, false)

    const strictCutoff = validateWorkflowPolicy({ schedule: { blockOnStagingCutoff: true } }, policy)
    assert.equal(isPastStagingCutoff(strictCutoff, afterCutoff).shouldBlock, true)
  })

  it('lưu nguyên tử data/workflow-policy.json và chặn schemaVersion mới hơn', async () => {
    const dir = makeTempDir()
    const filePath = path.join(dir, 'data', 'workflow-policy.json')
    setWorkflowPolicyFileForTests(filePath)

    assert.equal(readWorkflowPolicy().enabled, false)
    const saved = await saveWorkflowPolicy({ enabled: true, profileName: 'ACME Policy' })
    assert.equal(saved.enabled, true)
    assert.equal(saved.profileName, 'ACME Policy')
    assert.equal(fs.existsSync(filePath), true)

    const reset = await resetWorkflowPolicy()
    assert.equal(reset.enabled, false)

    fs.writeFileSync(filePath, JSON.stringify({ schemaVersion: 99, enabled: true }))
    assert.throws(() => readWorkflowPolicy(), SchemaVersionTooNewError)
  })

  it('giữ schemaVersion: 1 cho automationLevel, radar clamp và keywords mở rộng', () => {
    const defaults = createDefaultWorkflowPolicy()
    assert.equal(defaults.schemaVersion, 1)
    assert.equal(defaults.automationLevel, 'copilot')
    assert.equal(defaults.radar?.artifactPollIntervalMs, 2500)
    assert.equal(defaults.radar?.autoFetchOnStatusChange, false)

    const updated = validateWorkflowPolicy(
      {
        automationLevel: 'smart_auto',
        radar: {
          artifactPollIntervalMs: 3000,
          staleDraftWarningDays: 7,
          autoFetchOnStatusChange: true,
        },
      },
      defaults,
    )
    assert.equal(updated.automationLevel, 'smart_auto')
    assert.equal(updated.radar?.artifactPollIntervalMs, 3000)
    assert.equal(updated.radar?.staleDraftWarningDays, 7)
    assert.throws(() => validateWorkflowPolicy({ radar: { artifactPollIntervalMs: 500 } }, defaults))
  })
})
