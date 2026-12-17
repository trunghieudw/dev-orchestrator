import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { DevNote } from '../types'
import {
  analyzePastedText,
  extractNoteAttachmentImages,
  extractWikiBacklinkKeys,
  findIssueBacklinks,
  formatChecklistMarkdown,
  formatStacktraceDebugTemplate,
  parseSlashAction,
  searchPlaybookNotes,
} from './smart-intake'

function makeNote(overrides: Partial<DevNote> & { id: string; title: string }): DevNote {
  return {
    body: '',
    category: 'todo',
    status: 'todo',
    scope: 'daybook',
    kind: 'note',
    pinned: false,
    linkedIssueKey: null,
    targetMemberUsername: null,
    tags: [],
    checklist: [],
    trackedSeconds: 0,
    runningSince: null,
    remindAt: null,
    reminderFired: false,
    targetDate: '2026-12-17',
    createdAt: '2026-12-17T08:00:00.000Z',
    updatedAt: '2026-12-17T09:00:00.000Z',
    completedAt: null,
    loggedToWorklog: false,
    queuedForWorklog: false,
    sortOrder: null,
    archived: false,
    gitContext: null,
    debugRecipe: null,
    secretWarnings: [],
    sensitiveRedacted: false,
    mdRelativePath: null,
    overdueDays: 0,
    displaySeconds: 0,
    running: false,
    ...overrides,
  }
}

describe('smart-intake & slash commands (DO-043 / DO-047)', () => {
  it('detects multi-line BA/PM message and converts to - [ ] checklist', () => {
    const pasted = [
      'BA Linh 10:15',
      '1. Kiểm tra lại làm tròn 2 chữ số thập phân ở phiếu nhập kho',
      '2. Bổ sung thông báo lỗi khi mã kho không tồn tại',
      '- Ẩn nút duyệt với user không có quyền WarehouseApprover',
    ].join('\n')

    const analysis = analyzePastedText(pasted)
    assert.equal(analysis.isStacktrace, false)
    assert.equal(analysis.shouldSuggestChecklist, true)
    assert.equal(analysis.checklistLines.length, 3)

    const md = formatChecklistMarkdown(analysis.checklistLines)
    assert.match(md, /^- \[ \] Kiểm tra lại làm tròn/m)
    assert.match(md, /^- \[ \] Ẩn nút duyệt/m)
  })

  it('detects Java, .NET, Node, and SQL stacktraces and wraps in Debug / Root Cause template', () => {
    const dotnetTrace = [
      'System.NullReferenceException: Object reference not set to an instance of an object.',
      '   at Acme.Inventory.ReceiptService.ValidateBatch(BatchDto dto) in ReceiptService.cs:line 142',
    ].join('\n')

    const sqlTrace = 'ERROR: deadlock detected\nPSQLException: Detail: Process 123 waits for ShareLock'

    const nodeTrace = [
      'TypeError: Cannot read properties of undefined (reading "items")',
      '    at handleReceipt (/app/src/receipt.ts:45:12)',
    ].join('\n')

    const dotnetRes = analyzePastedText(dotnetTrace)
    assert.equal(dotnetRes.isStacktrace, true)
    assert.equal(dotnetRes.stacktraceKind, 'dotnet')
    assert.equal(dotnetRes.shouldSuggestChecklist, false)

    const formatted = formatStacktraceDebugTemplate(dotnetTrace, dotnetRes.stacktraceKind)
    assert.match(formatted, /### Triệu chứng \/ Log lỗi/)
    assert.match(formatted, /```csharp/)
    assert.match(formatted, /### Nguyên nhân gốc \(Root Cause\)/)

    const javaTrace = [
      'Exception in thread "main" java.lang.IllegalStateException: Batch already posted',
      '    at com.acme.inventory.ReceiptService.post(ReceiptService.java:88)',
    ].join('\n')

    assert.equal(analyzePastedText(javaTrace).stacktraceKind, 'java')
    assert.equal(analyzePastedText(sqlTrace).stacktraceKind, 'sql')
    assert.equal(analyzePastedText(nodeTrace).stacktraceKind, 'node')
  })

  it('flags pasted secrets via Secret Guard and provides maskedText', () => {
    const pasted = 'Authorization: Bearer my-live-secret-token-9999\napi_key=ghp_1234567890abcdefghij'
    const analysis = analyzePastedText(pasted)
    assert.equal(analysis.hasSecrets, true)
    assert.ok(analysis.secrets.length >= 2)
    assert.equal(analysis.maskedText.includes('my-live-secret-token-9999'), false)
    assert.equal(analysis.maskedText.includes('ghp_1234567890abcdefghij'), false)
  })

  it('parses Slash Action Commands (/log, /qa, /pack, /find)', () => {
    assert.deepEqual(parseSlashAction('/log ACME-1042 Fix validate tồn kho'), {
      type: 'log',
      issueKey: 'ACME-1042',
      text: 'Fix validate tồn kho',
    })
    assert.deepEqual(parseSlashAction('/log Fix nhanh không có mã'), {
      type: 'log',
      issueKey: null,
      text: 'Fix nhanh không có mã',
    })
    assert.deepEqual(parseSlashAction('/qa #ACME-1048'), {
      type: 'qa',
      issueKey: 'ACME-1048',
      text: '',
    })
    assert.deepEqual(parseSlashAction('/pack kickoff ACME-1042 Ghi chú thêm'), {
      type: 'pack',
      targetFile: 'kickoff-prompt.md',
      issueKey: 'ACME-1042',
      text: 'Ghi chú thêm',
    })
    assert.deepEqual(parseSlashAction('/pack ACME-1042'), {
      type: 'pack',
      targetFile: 'spec.md',
      issueKey: 'ACME-1042',
      text: '',
    })
    assert.deepEqual(parseSlashAction('/find xử lý deadlock'), {
      type: 'find',
      query: 'xử lý deadlock',
    })
  })

  it('searches Playbook notes with Vietnamese accent-insensitive FTS for /find', () => {
    const notes: DevNote[] = [
      makeNote({
        id: 'pb-1',
        title: 'Xử lý Deadlock SQL Server khi batch insert',
        scope: 'playbook',
        category: 'tech',
        body: '```sql\nSET TRANSACTION ISOLATION LEVEL READ COMMITTED;\n```',
        tags: ['sql', 'deadlock'],
      }),
      makeNote({
        id: 'db-1',
        title: 'Họp đầu ngày',
        scope: 'daybook',
        category: 'todo',
      }),
    ]

    const hits = searchPlaybookNotes(notes, 'xu ly deadlock')
    assert.equal(hits.length, 1)
    assert.equal(hits[0]?.note.id, 'pb-1')
    assert.match(hits[0]?.insertText ?? '', /SET TRANSACTION ISOLATION LEVEL/)
  })

  it('finds reverse Backlinks [[KEY-123]] from Daybook and Playbook while excluding direct links and archived notes', () => {
    const notes: DevNote[] = [
      makeNote({
        id: 'direct',
        title: 'Note gắn trực tiếp',
        scope: 'task',
        linkedIssueKey: 'ACME-1042',
        body: 'Đang làm [[ACME-1042]]',
      }),
      makeNote({
        id: 'daybook-ref',
        title: 'Họp BA sáng nay',
        scope: 'daybook',
        body: 'Chốt lại edge case cho [[acme-1042]]',
        updatedAt: '2026-12-17T10:00:00.000Z',
      }),
      makeNote({
        id: 'playbook-ref',
        title: 'Root Cause Idempotency',
        scope: 'playbook',
        checklist: [{ id: 'c1', text: 'Áp dụng cho [[ACME-1042]]', done: false }],
        updatedAt: '2026-12-17T11:00:00.000Z',
      }),
      makeNote({
        id: 'archived-ref',
        title: 'Note đã lưu trữ',
        scope: 'daybook',
        archived: true,
        body: 'Nhắc tới [[ACME-1042]]',
      }),
    ]

    assert.deepEqual(extractWikiBacklinkKeys('Xem [[acme-1042]] và [[ACME-1048]] và [[ACME-1042]]'), [
      'ACME-1042',
      'ACME-1048',
    ])

    const backlinks = findIssueBacklinks(notes, 'ACME-1042')
    assert.deepEqual(
      backlinks.map((n) => n.id),
      ['playbook-ref', 'daybook-ref'],
    )
  })

  it('extracts valid local attachment image URLs from note Markdown', () => {
    const md = [
      'Xem ảnh lỗi:',
      '![error screen](/api/notes/attachments/note_123-1760000000000.png)',
      '![bad path](/api/notes/attachments/../../secret.png)',
    ].join('\n')

    const imgs = extractNoteAttachmentImages(md)
    assert.deepEqual(imgs, [
      { alt: 'error screen', url: '/api/notes/attachments/note_123-1760000000000.png' },
    ])
  })
})
