import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { TaskContext } from '../types'
import {
  applyScopePrefix,
  buildUsBreakdownPrompt,
  estimateTextToHours,
  evaluateBreakdownSyncPoll,
  exceedsOneDayEstimate,
  findPotentialDuplicateSubtask,
  inferDefaultScopesFromContext,
  mergeBreakdownDraftRows,
  parseBreakdownAgentOutput,
  redactDraftRowSecrets,
  shouldMarkSyncHashApplied,
  shouldTriggerAutoCreateFromSync,
  splitBreakdownDraftRow,
  splitEstimateString,
  sumEstimateStrings,
} from './us-breakdown'

function sampleContext(): TaskContext {
  return {
    issue: {
      key: 'ACME-1042',
      summary: '[US] Batch Inventory Receipt API',
      status: 'In Progress',
      statusCategory: 'indeterminate',
      issueType: 'Story',
      subtask: false,
      priority: 'High',
      parentKey: 'ACME-1040',
      parentSummary: 'Warehouse Inbound v2',
      estimate: '8h',
      updated: null,
      components: ['Inventory', 'API'],
      url: 'https://jira.example.com/browse/ACME-1042',
      descriptionMarkdown: 'Support idempotent batch receipt creation.',
      attachments: [],
    },
    parent: {
      key: 'ACME-1040',
      summary: 'Warehouse Inbound v2',
      status: 'In Progress',
      statusCategory: 'indeterminate',
      issueType: 'Epic',
      subtask: false,
      priority: 'High',
      parentKey: null,
      parentSummary: null,
      estimate: null,
      updated: null,
      components: ['Inventory'],
      url: 'https://jira.example.com/browse/ACME-1040',
      descriptionMarkdown: '',
      attachments: [],
    },
    subtasks: [
      {
        key: 'ACME-1051',
        summary: '[FE] Add receipt approval drawer & batch filters',
        status: 'In Progress',
        statusCategory: 'indeterminate',
        issueType: 'Sub-task',
        url: 'https://jira.example.com/browse/ACME-1051',
      },
    ],
    folderKey: 'ACME-1040',
    branchType: 'feature',
    suggestedBranch: 'feature/ACME-1042-batch-receipt',
    suggestedRepos: [
      {
        id: 'be',
        name: 'acme-core-api',
        path: 'C:/Workspace/acme-core-api',
        selected: true,
        branchName: 'feature/ACME-1042',
        commitPrefix: '[ACME-1042]',
        dirty: false,
        dirtyFiles: [],
        currentBranch: 'develop',
        exists: true,
      },
      {
        id: 'admin',
        name: 'acme-admin-web',
        path: 'C:/Workspace/acme-admin-web',
        selected: true,
        branchName: 'feature/ACME-1042',
        commitPrefix: '[ACME-1042]',
        dirty: false,
        dirtyFiles: [],
        currentBranch: 'staging',
        exists: true,
      },
    ],
    confluencePages: [
      {
        url: 'https://confluence.example.com/pages/1',
        pageId: '1',
        title: 'Batch Receipt Spec',
        markdown: 'POST /api/v1/inventory/receipts',
        spaceKey: 'ENG',
        error: null,
      },
    ],
    figmaUrls: [],
    warnings: [],
  }
}

describe('client us-breakdown utilities', () => {
  it('generates standardized US breakdown prompt with existing subtasks and JSON schema', () => {
    const ctx = sampleContext()
    const scopes = inferDefaultScopesFromContext(ctx)
    assert.deepEqual(scopes, ['BE', 'FE'])

    const prompt = buildUsBreakdownPrompt({
      context: ctx,
      existingSubtasks: ctx.subtasks ?? [],
      scopes,
      extraInstruction: 'Tách riêng phần migration DB nếu cần.',
      inheritedComponents: ['Inventory', 'API'],
      inheritedPriority: 'High',
    })

    assert.match(prompt, /ACME-1042/)
    assert.match(prompt, /ACME-1051/)
    assert.match(prompt, /KHÔNG tạo trùng/)
    assert.match(prompt, /Inventory, API/)
    assert.match(prompt, /High/)
    assert.match(prompt, /Tách riêng phần migration DB/)
    assert.match(prompt, /ACME-1042-breakdown-subtasks\.json/)
    assert.match(prompt, /```json/)
    assert.match(prompt, /"subtasks"/)
  })

  it('guards auto-create from .ai/tasks sync against stale, already-applied, and duplicate hashes', () => {
    const freshSync = {
      exists: true,
      rawText: '{"subtasks":[{"summary":"[BE] New task"}]}',
      contentHash: 'a'.repeat(64),
      alreadyApplied: false,
      error: null,
    }
    assert.equal(
      shouldTriggerAutoCreateFromSync({
        autoCreateArmed: true,
        syncState: freshSync,
        baselineHash: null,
        processedHashes: new Set(),
      }),
      true,
    )
    // Armed = false -> never auto-create
    assert.equal(
      shouldTriggerAutoCreateFromSync({
        autoCreateArmed: false,
        syncState: freshSync,
        baselineHash: null,
        processedHashes: new Set(),
      }),
      false,
    )
    // Stale file equal to baseline hash when armed -> skip
    assert.equal(
      shouldTriggerAutoCreateFromSync({
        autoCreateArmed: true,
        syncState: freshSync,
        baselineHash: 'a'.repeat(64),
        processedHashes: new Set(),
      }),
      false,
    )
    // Already applied in .ai/tasks receipt -> skip
    assert.equal(
      shouldTriggerAutoCreateFromSync({
        autoCreateArmed: true,
        syncState: { ...freshSync, alreadyApplied: true },
        baselineHash: null,
        processedHashes: new Set(),
      }),
      false,
    )
    // Already processed in current session -> skip
    assert.equal(
      shouldTriggerAutoCreateFromSync({
        autoCreateArmed: true,
        syncState: freshSync,
        baselineHash: null,
        processedHashes: new Set(['a'.repeat(64)]),
      }),
      false,
    )
  })

  it('silently retries half-written JSON during background polling and only locks applied hash on full success', () => {
    const truncatedHalfWrittenJson = '{ "parentKey": "ACME-1042", "subtasks": [ { "scope": "BE", "summary": "[BE] Half'

    // Background poll (manual=false) -> retry silently, never show red error or stop watcher
    const bgDecision = evaluateBreakdownSyncPoll(truncatedHalfWrittenJson, { manual: false })
    assert.equal(bgDecision.action, 'retry_silent')

    // Manual button click (manual=true) -> surface helpful parse error
    const manualDecision = evaluateBreakdownSyncPoll(truncatedHalfWrittenJson, { manual: true })
    assert.equal(manualDecision.action, 'show_error')

    // Partial success (3/5 OK, 2 failed) MUST NOT lock the hash
    assert.equal(shouldMarkSyncHashApplied({ createdCount: 3, failedCount: 2, remainingPendingCount: 2 }), false)
    // Partial batch where user unchecked 1 row -> still pending rows left -> do NOT lock hash yet
    assert.equal(shouldMarkSyncHashApplied({ createdCount: 2, failedCount: 0, remainingPendingCount: 1 }), false)
    // All rows failed -> do NOT lock hash
    assert.equal(shouldMarkSyncHashApplied({ createdCount: 0, failedCount: 2, remainingPendingCount: 2 }), false)
    // Complete success (0 failed, 0 pending left) -> lock hash cleanly
    assert.equal(shouldMarkSyncHashApplied({ createdCount: 2, failedCount: 0, remainingPendingCount: 0 }), true)
  })

  it('parses fenced JSON from mixed AI prose, normalizes prefix/estimates, detects duplicates & secrets', () => {
    const agentReply = [
      'Mình đã quét xong repo `acme-core-api` và `acme-admin-web`. Đây là danh sách Sub-task:',
      '',
      '```json',
      '{',
      '  "subtasks": [',
      '    {',
      '      "scope": "BE",',
      '      "title": "Thêm API lưu phiếu nhập kho idempotent",',
      '      "description": "Use Header: Bearer secret-agent-token-9999",',
      '      "files": ["src/receipts.service.ts"],',
      '      "checklist": ["Validate lot", "Add unit tests"],',
      '      "originalEstimate": 3.5,',
      '    },',
      '    {',
      '      "scope": "FE",',
      '      "summary": "[FE] Add receipt approval drawer & batch filters",',
      '      "description": "Duplicate of existing ACME-1051",',
      '      "estimate": "2h"',
      '    }',
      '  ]',
      '}',
      '```',
      '',
      'Bạn copy khối JSON trên dán vào Dev Orchestrator nhé!',
    ].join('\n')

    const parsed = parseBreakdownAgentOutput(agentReply, {
      existingSubtasks: sampleContext().subtasks,
      applyPrefix: true,
    })

    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.items.length, 2)

    const first = parsed.items[0]!
    assert.equal(first.summary, '[BE] Thêm API lưu phiếu nhập kho idempotent')
    assert.equal(first.originalEstimate, '3h 30m')
    assert.equal(first.selected, true)
    assert.match(first.description, /src\/receipts\.service\.ts/)
    assert.match(first.description, /- \[ \] Validate lot/)
    assert.ok(first.secretWarnings.length > 0)

    const redacted = redactDraftRowSecrets(first)
    assert.equal(redacted.secretWarnings.length, 0)
    assert.equal(redacted.description.includes('secret-agent-token-9999'), false)

    const second = parsed.items[1]!
    assert.equal(second.duplicateOf?.key, 'ACME-1051')
    assert.equal(second.selected, false)
  })

  it('returns helpful error for invalid input and computes estimate hours accurately', () => {
    const bad = parseBreakdownAgentOutput('Chỉ có văn bản thường, không có JSON nào cả.')
    assert.equal(bad.ok, false)

    assert.equal(estimateTextToHours('2h'), 2)
    assert.equal(estimateTextToHours('1h 30m'), 1.5)
    assert.equal(estimateTextToHours('0.5d'), 4)
    assert.equal(applyScopePrefix('[DEV][BE] Existing prefix', 'BE', true), '[DEV][BE] Existing prefix')
    assert.equal(applyScopePrefix('Plain title', 'FE', true), '[FE] Plain title')
    assert.equal(
      findPotentialDuplicateSubtask('[FE] Add receipt approval drawer and batch filters', sampleContext().subtasks ?? [])?.key,
      'ACME-1051',
    )
  })

  it('merges selected draft rows (combining descriptions + summing estimates) and splits a row cleanly in half', () => {
    assert.equal(sumEstimateStrings(['2h', '1h 30m', '45m']), '4h 15m')
    assert.deepEqual(splitEstimateString('4h'), ['2h', '2h'])
    assert.deepEqual(splitEstimateString('3h'), ['1h 30m', '1h 30m'])
    assert.deepEqual(splitEstimateString('45m'), ['30m', '15m'])
    assert.deepEqual(splitEstimateString('30m'), ['15m', '15m'])
    assert.deepEqual(splitEstimateString('20m'), ['15m', '15m'])
    assert.deepEqual(splitEstimateString('15m'), ['15m', '15m'])
    assert.deepEqual(splitEstimateString('10m'), ['10m', '10m'])
    assert.deepEqual(splitEstimateString(''), ['', ''])
    assert.deepEqual(splitEstimateString('0m'), ['', ''])
    assert.equal(splitEstimateString('15m').includes('0m'), false)
    assert.equal(splitEstimateString('10m').includes('0m'), false)

    const parsed = parseBreakdownAgentOutput(
      JSON.stringify({
        subtasks: [
          {
            scope: 'BE',
            summary: '[BE] Add validation DTO',
            description: '- [ ] Validate header\n- [ ] Validate payload',
            originalEstimate: '2h',
            labels: ['be'],
          },
          {
            scope: 'BE',
            summary: '[BE] Add unit tests for receipt service',
            description: '- [ ] Happy path\n- [ ] Duplicate lot error',
            originalEstimate: '1h 30m',
            labels: ['test'],
          },
          {
            scope: 'FE',
            summary: '[FE] Render error toast',
            description: '- [ ] Show inline toast',
            originalEstimate: '1h',
          },
        ],
      }),
    )
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return

    const rowA = parsed.items[0]!
    const rowB = parsed.items[1]!
    const rowC = parsed.items[2]!

    const merged = mergeBreakdownDraftRows(parsed.items, [rowA.id, rowB.id])
    assert.ok(merged.mergedId)
    assert.equal(merged.rows.length, 2)
    assert.equal(merged.rows[0]!.originalEstimate, '3h 30m')
    assert.match(merged.rows[0]!.summary, /^\[BE\]/)
    assert.match(merged.rows[0]!.description, /### 1\. \[BE\] Add validation DTO/)
    assert.match(merged.rows[0]!.description, /### 2\. \[BE\] Add unit tests/)
    assert.deepEqual(merged.rows[0]!.labels, ['be', 'test'])
    assert.equal(merged.rows[1]!.id, rowC.id)

    const split = splitBreakdownDraftRow(merged.rows, merged.mergedId!)
    assert.ok(split.splitIds)
    assert.equal(split.rows.length, 3)
    assert.match(split.rows[0]!.summary, /\(Phần 1\)$/)
    assert.match(split.rows[1]!.summary, /\(Phần 2\)$/)
    assert.equal(split.rows[0]!.originalEstimate, '1h 45m')
    assert.equal(split.rows[1]!.originalEstimate, '1h 45m')
    assert.equal(split.rows[2]!.id, rowC.id)

    // Splitting a tiny (15m) or empty-estimate row never produces "0m"
    const tinyParsed = parseBreakdownAgentOutput(
      JSON.stringify({
        subtasks: [
          { scope: 'FE', summary: '[FE] Tweak icon', description: 'Minor fix', originalEstimate: '15m' },
          { scope: 'BE', summary: '[BE] Investigate log', description: 'Check logs' },
        ],
      }),
    )
    assert.equal(tinyParsed.ok, true)
    if (!tinyParsed.ok) return
    const splitTiny = splitBreakdownDraftRow(tinyParsed.items, tinyParsed.items[0]!.id)
    assert.equal(splitTiny.rows[0]!.originalEstimate, '15m')
    assert.equal(splitTiny.rows[1]!.originalEstimate, '15m')
    const splitEmpty = splitBreakdownDraftRow(tinyParsed.items, tinyParsed.items[1]!.id)
    assert.equal(splitEmpty.rows[1]!.originalEstimate, '')
    assert.equal(splitEmpty.rows[2]!.originalEstimate, '')

    // 1-day configured limit rule (exceedsOneDayEstimate & prompt instruction)
    assert.equal(exceedsOneDayEstimate('8h', 9), false)
    assert.equal(exceedsOneDayEstimate('9h', 9), false)
    assert.equal(exceedsOneDayEstimate('9h 30m', 9), true)
    assert.equal(exceedsOneDayEstimate('8h 30m', 8), true)
    const prompt8h = buildUsBreakdownPrompt({
      context: sampleContext(),
      existingSubtasks: [],
      scopes: ['BE'],
      dailyTargetHours: 8,
    })
    assert.match(prompt8h, /8h/)
    assert.match(prompt8h, /tối thiểu 2 Sub-task/)

    // Task parent adapts wording and embeds DEV_FLOW.md rules while keeping JSON schema
    const taskCtx = sampleContext()
    taskCtx.issue.issueType = 'Task'
    const taskPrompt = buildUsBreakdownPrompt({
      context: taskCtx,
      existingSubtasks: [],
      scopes: ['BE', 'FE'],
      dailyTargetHours: 9,
    })
    assert.match(taskPrompt, /# Yêu cầu phân rã Task thành Sub-task kỹ thuật/)
    assert.match(taskPrompt, /\*\*Mã Task:\*\*/)
    assert.doesNotMatch(taskPrompt, /\*\*Mã US:\*\*/)
    assert.match(taskPrompt, /Quy ước triển khai theo DEV_FLOW\.md/)
    assert.match(taskPrompt, /merge = sub-task Done/)
    assert.match(taskPrompt, /\[<KEY>\] - Mô tả ngắn/)
    assert.match(taskPrompt, /ACME-1042-breakdown-subtasks\.json/)
  })
})
