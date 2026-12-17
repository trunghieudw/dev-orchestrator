import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { DevNote } from '../types'
import {
  MAX_ASSISTANT_CARDS,
  buildAssistantSuggestions,
  buildRedactedQaPayload,
} from './note-assistant'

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

describe('note-assistant Co-Pilot Engine (DO-042 / DO-045)', () => {
  it('returns at most 3 cards strictly ordered by priority (Breadcrumb -> QA/Pack -> Logwork 9h)', () => {
    const notes: DevNote[] = [
      makeNote({
        id: 'bc-1',
        title: 'Đang làm dở validate batch receipt',
        kind: 'breadcrumb',
        scope: 'task',
        pinned: true,
        linkedIssueKey: 'ACME-1042',
        gitContext: { branch: 'feat/ACME-1042-inventory-receipt', repoName: 'acme-core-api' },
      }),
      makeNote({
        id: 'task-qa',
        title: 'Checklist test idempotency',
        scope: 'task',
        linkedIssueKey: 'ACME-1042',
        checklist: [
          { id: 'c1', text: 'Replay request trả 200 không nhân đôi', done: true },
          { id: 'c2', text: 'Validate số lượng âm trả 400', done: true },
        ],
      }),
      makeNote({
        id: 'done-1',
        title: 'Fix migration index bảng receipt',
        status: 'done',
        completedAt: '2026-12-17T11:30:00.000Z',
        linkedIssueKey: 'ACME-1042',
      }),
      makeNote({
        id: 'done-2',
        title: 'Review PR #44 với QA',
        status: 'done',
        completedAt: '2026-12-17T14:00:00.000Z',
      }),
    ]

    const cards = buildAssistantSuggestions({
      activeIssueKey: 'ACME-1042',
      currentGitBranches: ['feat/ACME-1042-inventory-receipt'],
      notes,
      missingLogworkSeconds: 5400,
      today: '2026-12-17',
    })

    assert.equal(cards.length, MAX_ASSISTANT_CARDS)
    assert.deepEqual(
      cards.map((c) => c.priority),
      [1, 2, 3],
    )
    assert.equal(cards[0]?.kind, 'breadcrumb_recovery')
    assert.equal(cards[0]?.noteId, 'bc-1')
    assert.equal(cards[1]?.kind, 'push_checklist_qa')
    assert.equal(cards[1]?.noteId, 'task-qa')
    assert.equal(cards[2]?.kind, 'queue_daily_logwork')
    assert.ok((cards[2]?.noteIds?.length ?? 0) >= 2)
  })

  it('matches Breadcrumb by active Git branch even when activeIssueKey is null', () => {
    const notes: DevNote[] = [
      makeNote({
        id: 'bc-git',
        title: 'Tạm cất sửa deadlock kho',
        kind: 'breadcrumb',
        pinned: false,
        gitContext: { branch: 'bugfix/ACME-2001-deadlock', repoName: 'acme-core-api' },
      }),
    ]

    const cards = buildAssistantSuggestions({
      activeIssueKey: null,
      currentGitBranches: ['bugfix/ACME-2001-deadlock'],
      notes,
      missingLogworkSeconds: 0,
      today: '2026-12-17',
    })

    assert.equal(cards.length, 1)
    assert.equal(cards[0]?.kind, 'breadcrumb_recovery')
    assert.equal(cards[0]?.noteId, 'bc-git')
  })

  it('falls back to push_note_taskpack when active task note has body but no [x] checklist', () => {
    const notes: DevNote[] = [
      makeNote({
        id: 'n-body',
        title: 'Ghi chú spec nghiệp vụ nhập kho',
        scope: 'task',
        linkedIssueKey: 'ACME-1042',
        body: 'Cần check thêm điều kiện tồn kho âm khi kho đích đang bảo trì.',
      }),
    ]

    const cards = buildAssistantSuggestions({
      activeIssueKey: 'ACME-1042',
      currentGitBranches: [],
      notes,
      missingLogworkSeconds: 0,
      today: '2026-12-17',
    })

    assert.equal(cards.length, 1)
    assert.equal(cards[0]?.kind, 'push_note_taskpack')
    assert.equal(cards[0]?.issueKey, 'ACME-1042')
  })

  it('enforces Secret Guard redaction when building QA handoff payload', () => {
    const payload = buildRedactedQaPayload({
      title: 'Test API nhập kho',
      body: 'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload12345.sig987654\npassword=SuperSecret99',
      checklist: [{ id: '1', text: 'Đã verify 200 OK với token ghp_1234567890abcdefghij', done: true }],
    })

    assert.equal(payload.secretsRedacted, true)
    assert.equal(payload.text.includes('SuperSecret99'), false)
    assert.equal(payload.text.includes('ghp_1234567890abcdefghij'), false)
    assert.equal(payload.text.includes('eyJhbGciOiJIUzI1NiJ9'), false)
    assert.match(payload.text, /\[REDACTED/)
  })

  it('performs zero network calls (100% local Zero-Chat guarantee)', () => {
    const originalFetch = globalThis.fetch
    let fetchCalled = false
    globalThis.fetch = (async () => {
      fetchCalled = true
      throw new Error('Network call forbidden in note-assistant.ts')
    }) as typeof fetch

    try {
      const cards = buildAssistantSuggestions({
        activeIssueKey: 'ACME-1042',
        currentGitBranches: ['feat/ACME-1042-api'],
        notes: [
          makeNote({
            id: 'done-local',
            title: 'Hoàn tất unit test',
            status: 'done',
            completedAt: '2026-12-17T10:00:00.000Z',
            linkedIssueKey: 'ACME-1042',
          }),
        ],
        missingLogworkSeconds: 3600,
        today: '2026-12-17',
      })
      assert.equal(fetchCalled, false)
      assert.equal(cards.length, 1)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('omits dismissed cards and skips logwork card when daily 9h target is already met', () => {
    const notes: DevNote[] = [
      makeNote({
        id: 'bc-dismiss',
        title: 'WIP cũ',
        kind: 'breadcrumb',
        pinned: true,
        linkedIssueKey: 'ACME-1042',
      }),
      makeNote({
        id: 'done-logged',
        title: 'Task xong hôm nay',
        status: 'done',
        completedAt: '2026-12-17T10:00:00.000Z',
      }),
    ]

    const cards = buildAssistantSuggestions({
      activeIssueKey: 'ACME-1042',
      currentGitBranches: [],
      notes,
      missingLogworkSeconds: 0,
      today: '2026-12-17',
      dismissedIds: new Set(['breadcrumb:bc-dismiss']),
    })

    assert.equal(cards.length, 0)
  })
})
