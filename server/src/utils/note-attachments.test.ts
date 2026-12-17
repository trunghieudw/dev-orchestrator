import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { createApp } from '../app'
import { reloadConfig, resetConfigCacheForTests } from '../config'
import {
  NOTE_ATTACHMENT_MAX_BYTES,
  assertSafeAttachmentFilename,
  parseNoteAttachmentPayload,
  resolveSafeAttachmentAbsPath,
} from './note-attachments'
import { auditStorageSchemas } from './storage-guard'
import {
  createNote,
  deferPendingRemindersToNextMorning,
  listNotes,
  readNoteAttachment,
  saveNoteAttachment,
  setNotesFileForTests,
} from '../services/notes.service'

// Minimal valid 1x1 PNG buffer
const TINY_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
)

// Minimal valid JPEG magic header (>= 12 bytes)
const TINY_JPEG_BUFFER = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
])

// Minimal valid WebP magic header (RIFF....WEBP)
const TINY_WEBP_BUFFER = Buffer.concat([
  Buffer.from('RIFF', 'ascii'),
  Buffer.from([0x10, 0x00, 0x00, 0x00]),
  Buffer.from('WEBP', 'ascii'),
  Buffer.from([0x56, 0x50, 0x38, 0x20]),
])

describe('note-attachments & defer-reminders (DO-046 / DO-047)', { concurrency: false }, () => {
  let tmpDir = ''

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dev-orch-note-attach-'))
    const dataDir = path.join(tmpDir, 'data')
    await fs.mkdir(dataDir, { recursive: true })
    setNotesFileForTests(path.join(dataDir, 'dev-notes.json'))
  })

  afterEach(async () => {
    setNotesFileForTests(null)
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  it('validates PNG, JPEG, WebP payloads and rejects unsupported MIME, spoofed bytes, and oversized files', () => {
    const pngParsed = parseNoteAttachmentPayload({
      noteId: 'note_abc',
      dataBase64: `data:image/png;base64,${TINY_PNG_BUFFER.toString('base64')}`,
      alt: 'Bug screenshot',
    })
    assert.equal(pngParsed.ext, 'png')
    assert.equal(pngParsed.mimeType, 'image/png')

    const jpgParsed = parseNoteAttachmentPayload({
      mimeType: 'image/jpeg',
      dataBase64: TINY_JPEG_BUFFER.toString('base64'),
    })
    assert.equal(jpgParsed.ext, 'jpg')

    const webpParsed = parseNoteAttachmentPayload({
      mimeType: 'image/webp',
      dataBase64: TINY_WEBP_BUFFER.toString('base64'),
    })
    assert.equal(webpParsed.ext, 'webp')

    // Reject SVG / HTML MIME
    assert.throws(
      () =>
        parseNoteAttachmentPayload({
          mimeType: 'image/svg+xml',
          dataBase64: Buffer.from('<svg></svg>').toString('base64'),
        }),
      /không được hỗ trợ/,
    )

    // Reject spoofed magic bytes claiming to be PNG
    assert.throws(
      () =>
        parseNoteAttachmentPayload({
          mimeType: 'image/png',
          dataBase64: Buffer.from('not-a-real-png-payload-12345').toString('base64'),
        }),
      /không phải ảnh PNG\/JPEG\/WebP hợp lệ/,
    )

    // Reject oversized (> 5MB) payload
    const oversized = Buffer.alloc(NOTE_ATTACHMENT_MAX_BYTES + 128, 0)
    TINY_PNG_BUFFER.copy(oversized, 0, 0, 8)
    assert.throws(
      () =>
        parseNoteAttachmentPayload({
          mimeType: 'image/png',
          dataBase64: oversized.toString('base64'),
        }),
      /5MB/,
    )
  })

  it('blocks path traversal attempts in attachment filenames', () => {
    const badNames = [
      '../dev-notes.json',
      '..\\dev-notes.json',
      'sub/note-1760000000000.png',
      'note-1760000000000.json',
      'note-1760000000000.png\0.txt',
      '',
    ]
    for (const bad of badNames) {
      assert.throws(() => assertSafeAttachmentFilename(bad))
      assert.throws(() => resolveSafeAttachmentAbsPath(path.join(tmpDir, 'data', 'notes', 'attachments'), bad))
    }
  })

  it('saves and reads attachments under data/notes/attachments/ without triggering storage-guard conflicts', async () => {
    const saved = await saveNoteAttachment(
      {
        noteId: 'note_test_1',
        mimeType: 'image/png',
        dataBase64: TINY_PNG_BUFFER.toString('base64'),
        alt: 'UI capture',
      },
      new Date('2026-12-17T15:00:00+07:00'),
    )

    assert.equal(saved.ok, true)
    assert.match(saved.filename, /^note_test_1-\d+\.png$/)
    assert.equal(saved.url, `/api/notes/attachments/${saved.filename}`)
    assert.equal(saved.markdown, `![UI capture](/api/notes/attachments/${saved.filename})`)

    const expectedAbs = path.join(tmpDir, 'data', 'notes', 'attachments', saved.filename)
    const stat = await fs.stat(expectedAbs)
    assert.equal(stat.size, TINY_PNG_BUFFER.length)

    const loaded = await readNoteAttachment(saved.filename)
    assert.equal(loaded.mimeType, 'image/png')
    assert.deepEqual(loaded.buffer, TINY_PNG_BUFFER)

    // Storage guard only audits data/*.json and must stay completely green
    const guard = auditStorageSchemas(tmpDir)
    assert.equal(guard.ok, true)
    assert.equal(guard.conflicts.length, 0)
  })

  it('defers today/overdue open reminders to 09:00 next workday without touching completed or future reminders', async () => {
    const now = new Date('2026-12-17T17:45:00+07:00') // Thursday -> next workday Friday 2026-12-18
    const dueToday = await createNote(
      {
        title: 'Nhắc gọi BA chốt spec',
        remindAt: '2026-12-17T16:30:00.000+0700',
        targetDate: '2026-12-17',
      },
      now,
    )
    const alreadyDone = await createNote(
      {
        title: 'Việc đã xong',
        status: 'done',
        remindAt: '2026-12-17T10:00:00.000+0700',
        targetDate: '2026-12-17',
      },
      now,
    )
    const futureNote = await createNote(
      {
        title: 'Việc tuần sau',
        remindAt: '2026-12-22T10:00:00.000+0700',
        targetDate: '2026-12-22',
      },
      now,
    )

    const res = await deferPendingRemindersToNextMorning({ workDays: [1, 2, 3, 4, 5], skipDates: [] }, now)
    assert.equal(res.ok, true)
    assert.equal(res.deferredCount, 1)
    assert.equal(res.nextWorkDay, '2026-12-18')
    assert.match(res.nextRemindAt, /^2026-12-18T09:00:00\.000/)
    assert.deepEqual(res.noteIds, [dueToday.id])

    const all = await listNotes({ includeClosed: true }, now)
    const updatedToday = all.notes.find((n) => n.id === dueToday.id)
    const untouchedDone = all.notes.find((n) => n.id === alreadyDone.id)
    const untouchedFuture = all.notes.find((n) => n.id === futureNote.id)

    assert.equal(updatedToday?.targetDate, '2026-12-18')
    assert.match(updatedToday?.remindAt ?? '', /^2026-12-18T09:00:00\.000/)
    assert.equal(updatedToday?.reminderFired, false)
    assert.equal(untouchedDone?.targetDate, '2026-12-17')
    assert.equal(untouchedFuture?.targetDate, '2026-12-22')
  })

  it('serves POST & GET /api/notes/attachments with exact Content-Type and X-Content-Type-Options: nosniff', async () => {
    const prevHome = process.env.DEV_ORCHESTRATOR_HOME
    const prevDemo = process.env.DEV_ORCHESTRATOR_DEMO_MODE
    process.env.DEV_ORCHESTRATOR_HOME = tmpDir
    delete process.env.DEV_ORCHESTRATOR_DEMO_MODE
    reloadConfig({ rootDir: tmpDir, homeDir: tmpDir, overrideEnv: true, migrateLegacy: false })

    const { app } = createApp({ clientDistDir: path.join(tmpDir, 'no-client') })
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const instance = app.listen(0, '127.0.0.1', () => resolve(instance))
    })

    try {
      const address = server.address() as AddressInfo
      const baseUrl = `http://127.0.0.1:${address.port}`

      const uploadRes = await fetch(`${baseUrl}/api/notes/attachments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          noteId: 'note_http',
          mimeType: 'image/webp',
          dataBase64: TINY_WEBP_BUFFER.toString('base64'),
          alt: 'WebP preview',
        }),
      })
      assert.equal(uploadRes.status, 200)
      const uploaded = (await uploadRes.json()) as { ok: boolean; url: string; filename: string }
      assert.equal(uploaded.ok, true)
      assert.match(uploaded.filename, /^note_http-\d+\.webp$/)

      const getRes = await fetch(`${baseUrl}${uploaded.url}`)
      assert.equal(getRes.status, 200)
      assert.equal(getRes.headers.get('content-type'), 'image/webp')
      assert.equal(getRes.headers.get('x-content-type-options'), 'nosniff')
      const bytes = Buffer.from(await getRes.arrayBuffer())
      assert.deepEqual(bytes, TINY_WEBP_BUFFER)

      const traversalRes = await fetch(`${baseUrl}/api/notes/attachments/..%2Fdev-notes.json`)
      assert.equal(traversalRes.status, 400)
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()))
      })
      if (prevHome === undefined) delete process.env.DEV_ORCHESTRATOR_HOME
      else process.env.DEV_ORCHESTRATOR_HOME = prevHome
      if (prevDemo === undefined) delete process.env.DEV_ORCHESTRATOR_DEMO_MODE
      else process.env.DEV_ORCHESTRATOR_DEMO_MODE = prevDemo
      resetConfigCacheForTests()
    }
  })
})
