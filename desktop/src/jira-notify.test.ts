import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  buildVisibilityRequest,
  decideJiraNotifications,
  JIRA_NOTIFY_CHANNEL,
  MAX_NOTIFY_EVENTS,
  MAX_TEXT_LENGTH,
  OPEN_ISSUE_CHANNEL,
  parseJiraNotifyPayload,
  WINDOW_VISIBILITY_CHANNEL,
  type DesktopWindowState,
  type JiraNotifyPayload,
} from './jira-notify'

const HIDDEN_TO_TRAY: DesktopWindowState = { focused: false, visible: false, minimized: false }
const MINIMIZED: DesktopWindowState = { focused: false, visible: true, minimized: true }
const VISIBLE_UNFOCUSED: DesktopWindowState = { focused: false, visible: true, minimized: false }
const FOCUSED: DesktopWindowState = { focused: true, visible: true, minimized: false }

function rawEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'status_changed',
    issueKey: 'ACME-1042',
    issueSummary: 'Sửa lỗi đăng nhập',
    message: 'In Progress -> In Review',
    ...overrides,
  }
}

function rawPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    desktopNotifications: true,
    dnd: false,
    coalesced: false,
    summary: null,
    events: [rawEvent()],
    ...overrides,
  }
}

function payload(overrides: Record<string, unknown> = {}): JiraNotifyPayload {
  return parseJiraNotifyPayload(rawPayload(overrides))
}

describe('parseJiraNotifyPayload', () => {
  it('chấp nhận payload hợp lệ và chuẩn hoá issueKey', () => {
    const parsed = parseJiraNotifyPayload(rawPayload({ events: [rawEvent({ issueKey: '  acme-7 ' })] }))
    assert.deepEqual(parsed, {
      desktopNotifications: true,
      dnd: false,
      coalesced: false,
      summary: null,
      events: [
        {
          type: 'status_changed',
          issueKey: 'ACME-7',
          issueSummary: 'Sửa lỗi đăng nhập',
          message: 'In Progress -> In Review',
        },
      ],
    })
  })

  it('từ chối payload không phải plain object', () => {
    for (const bad of [null, undefined, 'x', 42, true, [], [rawPayload()], new Date(), new Map()]) {
      assert.throws(() => parseJiraNotifyPayload(bad), /Invalid Jira notify payload/)
    }
  })

  it('từ chối khi các cờ boolean sai kiểu', () => {
    for (const field of ['desktopNotifications', 'dnd', 'coalesced']) {
      for (const bad of ['true', 1, 0, null, undefined]) {
        assert.throws(() => parseJiraNotifyPayload(rawPayload({ [field]: bad })), new RegExp(`Invalid ${field}`))
      }
    }
  })

  it('từ chối summary và events sai kiểu', () => {
    assert.throws(() => parseJiraNotifyPayload(rawPayload({ summary: 5 })), /Invalid summary/)
    assert.throws(() => parseJiraNotifyPayload(rawPayload({ summary: undefined })), /Invalid summary/)
    assert.throws(() => parseJiraNotifyPayload(rawPayload({ events: {} })), /Invalid events/)
    assert.throws(() => parseJiraNotifyPayload(rawPayload({ events: 'ACME-1' })), /Invalid events/)
  })

  it('bỏ qua event không hợp lệ nhưng giữ event hợp lệ', () => {
    const parsed = parseJiraNotifyPayload(
      rawPayload({
        events: [
          null,
          'ACME-1',
          [],
          rawEvent({ type: 'deleted' }),
          rawEvent({ type: 'STATUS_CHANGED' }),
          rawEvent({ issueKey: 'not a key' }),
          rawEvent({ issueKey: '1ACME-1' }),
          rawEvent({ issueKey: 'A-1' }),
          rawEvent({ issueKey: 'ACME-' }),
          rawEvent({ issueKey: 'ACME-1; rm -rf' }),
          rawEvent({ issueKey: `ACME${'X'.repeat(30)}-1` }),
          rawEvent({ issueKey: 1042 }),
          rawEvent({ issueSummary: 7 }),
          rawEvent({ message: null }),
          rawEvent({ issueKey: 'ACME-2', type: 'comment_added' }),
        ],
      }),
    )
    assert.deepEqual(
      parsed.events.map((event) => `${event.issueKey}:${event.type}`),
      ['ACME-2:comment_added'],
    )
  })

  it('giới hạn số event và độ dài chuỗi', () => {
    const events = Array.from({ length: 50 }, (_, i) => rawEvent({ issueKey: `ACME-${i + 1}` }))
    const parsed = parseJiraNotifyPayload(
      rawPayload({
        events: [rawEvent({ issueSummary: 'a'.repeat(500), message: 'b'.repeat(500) }), ...events],
        summary: 'c'.repeat(500),
      }),
    )
    assert.equal(parsed.events.length, MAX_NOTIFY_EVENTS)
    assert.ok(parsed.events[0].issueSummary.length <= MAX_TEXT_LENGTH)
    assert.ok(parsed.events[0].message.length <= MAX_TEXT_LENGTH)
    assert.ok(parsed.summary !== null && parsed.summary.length <= MAX_TEXT_LENGTH)
    assert.ok(parsed.summary.endsWith('…'))
  })

  it('loại bỏ ký tự điều khiển và gom khoảng trắng', () => {
    const nul = String.fromCharCode(0)
    const bell = String.fromCharCode(7)
    const esc = String.fromCharCode(27)
    const del = String.fromCharCode(0x7f)
    const c1 = String.fromCharCode(0x85)
    const lineSep = String.fromCharCode(0x2028)
    const parsed = parseJiraNotifyPayload(
      rawPayload({
        summary: `  Có${nul}4${bell} cập nhật${lineSep}mới  `,
        events: [rawEvent({ issueSummary: `Dòng 1\r\nDòng 2${esc}[31m`, message: `A${del}B${c1}C\tD` })],
      }),
    )
    assert.equal(parsed.summary, 'Có 4 cập nhật mới')
    assert.equal(parsed.events[0].issueSummary, 'Dòng 1 Dòng 2 [31m')
    assert.equal(parsed.events[0].message, 'A B C D')
    for (const text of [parsed.summary, parsed.events[0].issueSummary, parsed.events[0].message]) {
      for (const char of text ?? '') {
        const code = char.charCodeAt(0)
        assert.ok(code > 0x1f && !(code >= 0x7f && code <= 0x9f) && code !== 0x2028, `còn ký tự điều khiển ${code}`)
      }
    }
  })

  it('summary rỗng sau khi làm sạch trở thành null', () => {
    assert.equal(parseJiraNotifyPayload(rawPayload({ summary: '   ' })).summary, null)
  })
})

describe('decideJiraNotifications — suppression', () => {
  it('không có event → empty', () => {
    assert.deepEqual(decideJiraNotifications(payload({ events: [] }), HIDDEN_TO_TRAY, true), {
      notifications: [],
      suppressed: 'empty',
    })
  })

  it('tắt thông báo desktop → disabled', () => {
    const decision = decideJiraNotifications(payload({ desktopNotifications: false }), HIDDEN_TO_TRAY, true)
    assert.deepEqual(decision, { notifications: [], suppressed: 'disabled' })
  })

  it('đang bật Im lặng (DND) → dnd', () => {
    const decision = decideJiraNotifications(payload({ dnd: true }), HIDDEN_TO_TRAY, true)
    assert.deepEqual(decision, { notifications: [], suppressed: 'dnd' })
  })

  it('cửa sổ đang focus và hiển thị → focused', () => {
    const decision = decideJiraNotifications(payload(), FOCUSED, true)
    assert.deepEqual(decision, { notifications: [], suppressed: 'focused' })
  })

  it('Notification không được hỗ trợ → unsupported', () => {
    const decision = decideJiraNotifications(payload(), HIDDEN_TO_TRAY, false)
    assert.deepEqual(decision, { notifications: [], suppressed: 'unsupported' })
  })

  it('thứ tự ưu tiên: empty > disabled > dnd > focused > unsupported', () => {
    assert.equal(
      decideJiraNotifications(payload({ events: [], desktopNotifications: false, dnd: true }), FOCUSED, false).suppressed,
      'empty',
    )
    assert.equal(decideJiraNotifications(payload({ desktopNotifications: false, dnd: true }), FOCUSED, false).suppressed, 'disabled')
    assert.equal(decideJiraNotifications(payload({ dnd: true }), FOCUSED, false).suppressed, 'dnd')
    assert.equal(decideJiraNotifications(payload(), FOCUSED, false).suppressed, 'focused')
  })
})

describe('decideJiraNotifications — hiển thị', () => {
  it('hiện toast khi ẩn xuống tray, thu nhỏ hoặc hiển thị nhưng không focus', () => {
    // focused=true nhưng đang minimized/ẩn vẫn phải bắn toast.
    const focusedButMinimized: DesktopWindowState = { focused: true, visible: true, minimized: true }
    const focusedButHidden: DesktopWindowState = { focused: true, visible: false, minimized: false }
    for (const state of [HIDDEN_TO_TRAY, MINIMIZED, VISIBLE_UNFOCUSED, focusedButMinimized, focusedButHidden]) {
      const decision = decideJiraNotifications(payload(), state, true)
      assert.equal(decision.suppressed, null)
      assert.equal(decision.notifications.length, 1)
    }
  })

  it('toast đơn lẻ có tiêu đề "<KEY> • <Loại thay đổi>"', () => {
    const decision = decideJiraNotifications(
      payload({
        events: [
          rawEvent({ type: 'status_changed', issueKey: 'ACME-1' }),
          rawEvent({ type: 'assigned_to_me', issueKey: 'ACME-2', message: 'Bạn vừa được giao task' }),
          rawEvent({ type: 'comment_added', issueKey: 'ACME-3', message: 'Có 1 bình luận mới', issueSummary: '' }),
        ],
      }),
      HIDDEN_TO_TRAY,
      true,
    )
    assert.deepEqual(decision.notifications, [
      { title: 'ACME-1 • Đổi trạng thái', body: 'In Progress -> In Review — Sửa lỗi đăng nhập', issueKey: 'ACME-1' },
      { title: 'ACME-2 • Được giao task', body: 'Bạn vừa được giao task — Sửa lỗi đăng nhập', issueKey: 'ACME-2' },
      { title: 'ACME-3 • Bình luận mới', body: 'Có 1 bình luận mới', issueKey: 'ACME-3' },
    ])
  })

  it('issue_updated dùng nhãn "Cập nhật"; message rỗng thì dùng nhãn làm body', () => {
    const decision = decideJiraNotifications(
      payload({ events: [rawEvent({ type: 'issue_updated', message: '', issueSummary: '' })] }),
      HIDDEN_TO_TRAY,
      true,
    )
    assert.deepEqual(decision.notifications, [{ title: 'ACME-1042 • Cập nhật', body: 'Cập nhật', issueKey: 'ACME-1042' }])
  })

  it('không gộp thì tối đa 3 toast đơn lẻ', () => {
    const events = Array.from({ length: 6 }, (_, i) => rawEvent({ issueKey: `ACME-${i + 1}` }))
    const decision = decideJiraNotifications(payload({ events }), HIDDEN_TO_TRAY, true)
    assert.deepEqual(
      decision.notifications.map((toast) => toast.issueKey),
      ['ACME-1', 'ACME-2', 'ACME-3'],
    )
  })

  it('coalesced → đúng 1 toast dùng summary, nhiều key thì issueKey = null', () => {
    const events = Array.from({ length: 4 }, (_, i) => rawEvent({ issueKey: `ACME-${i + 1}` }))
    const decision = decideJiraNotifications(
      payload({ coalesced: true, summary: 'Có 4 cập nhật mới trên Jira', events }),
      MINIMIZED,
      true,
    )
    assert.deepEqual(decision, {
      notifications: [{ title: 'Jira • 4 cập nhật', body: 'Có 4 cập nhật mới trên Jira', issueKey: null }],
      suppressed: null,
    })
  })

  it('coalesced không có summary → body mặc định theo số event', () => {
    const events = Array.from({ length: 5 }, (_, i) => rawEvent({ issueKey: `ACME-${i + 1}` }))
    const decision = decideJiraNotifications(payload({ coalesced: true, summary: null, events }), HIDDEN_TO_TRAY, true)
    assert.equal(decision.notifications.length, 1)
    assert.equal(decision.notifications[0].body, 'Có 5 cập nhật mới trên Jira')
  })

  it('coalesced mà mọi event cùng 1 issue → issueKey là key đó', () => {
    const events = [
      rawEvent({ type: 'status_changed' }),
      rawEvent({ type: 'comment_added', issueKey: 'acme-1042' }),
      rawEvent({ type: 'issue_updated' }),
      rawEvent({ type: 'assigned_to_me' }),
    ]
    const decision = decideJiraNotifications(payload({ coalesced: true, events }), HIDDEN_TO_TRAY, true)
    assert.equal(decision.notifications.length, 1)
    assert.equal(decision.notifications[0].issueKey, 'ACME-1042')
  })

  it('coalesced vẫn bị chặn khi DND', () => {
    const decision = decideJiraNotifications(payload({ coalesced: true, dnd: true }), HIDDEN_TO_TRAY, true)
    assert.deepEqual(decision, { notifications: [], suppressed: 'dnd' })
  })
})

describe('buildVisibilityRequest', () => {
  it('chỉ trỏ tới loopback 127.0.0.1', () => {
    assert.deepEqual(buildVisibilityRequest(4317, false), {
      url: 'http://127.0.0.1:4317/api/sync/jira/visibility',
      body: '{"visible":false}',
    })
    assert.deepEqual(JSON.parse(buildVisibilityRequest(1, true).body), { visible: true })
    assert.equal(new URL(buildVisibilityRequest(65535, true).url).hostname, '127.0.0.1')
  })

  it('từ chối port không hợp lệ', () => {
    for (const bad of [0, -1, 65536, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(() => buildVisibilityRequest(bad, true), /Invalid server port/)
    }
    assert.throws(() => buildVisibilityRequest('4317' as unknown as number, true), /Invalid server port/)
  })

  it('từ chối visible không phải boolean', () => {
    assert.throws(() => buildVisibilityRequest(4317, 'true' as unknown as boolean), /Invalid visible/)
  })
})

describe('preload.ts channel drift', () => {
  const preloadSource = fs.readFileSync(path.join(__dirname, 'preload.ts'), 'utf8')

  it('preload dùng đúng tên kênh IPC như jira-notify.ts', () => {
    assert.equal(JIRA_NOTIFY_CHANNEL, 'desktop:jira-sync-notify')
    assert.equal(OPEN_ISSUE_CHANNEL, 'desktop:open-issue')
    assert.equal(WINDOW_VISIBILITY_CHANNEL, 'desktop:window-visibility')
    for (const channel of [JIRA_NOTIFY_CHANNEL, OPEN_ISSUE_CHANNEL, WINDOW_VISIBILITY_CHANNEL]) {
      assert.ok(preloadSource.includes(`'${channel}'`), `preload.ts thiếu kênh ${channel}`)
    }
  })

  it('preload validate issueKey bằng cùng quy tắc với jira-notify.ts', () => {
    assert.ok(preloadSource.includes('const MAX_ISSUE_KEY_LENGTH = 32'))
    const match = /const ISSUE_KEY_RE = \/(.+)\/\s*$/m.exec(preloadSource)
    assert.ok(match, 'preload.ts thiếu ISSUE_KEY_RE')
    const preloadRe = new RegExp(match[1])
    for (const key of ['ACME-1042', 'AB-1', 'A1B2-99']) assert.ok(preloadRe.test(key), key)
    for (const key of ['A-1', 'acme-1', 'ACME-', '1ACME-1', 'ACME-1x', 'ACME-d']) assert.ok(!preloadRe.test(key), key)
  })
})
