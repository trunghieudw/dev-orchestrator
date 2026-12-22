import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import {
  MAX_RELATED_CONTEXT_BYTES,
  buildRelatedContextMarkdown,
  ensureTaskGraphBootstrapped,
  findRelatedAiTasks,
  parseHandoverMarkdown,
  readHandoverMarkdown,
  readTaskGraphIndex,
  readTaskGraphLedger,
  rebuildTaskGraphIndex,
  safeDossierPath,
  safeTaskDir,
  setTaskGraphFileForTests,
  syncTaskKnowledgeForFolder,
  type TaskGraphEntry,
} from './task-graph'

describe('task-graph (Local Task Knowledge Graph)', () => {
  const dirs: string[] = []

  const makeAiRoot = async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'task-graph-test-'))
    const aiRoot = path.join(root, '.ai')
    const tasksRoot = path.join(aiRoot, 'tasks')
    const ledgerPath = path.join(root, 'data', 'task-graph.json')
    await fs.mkdir(tasksRoot, { recursive: true })
    await fs.mkdir(path.dirname(ledgerPath), { recursive: true })
    setTaskGraphFileForTests(ledgerPath)
    dirs.push(root)
    return { root, aiRoot, tasksRoot, ledgerPath }
  }

  afterEach(async () => {
    setTaskGraphFileForTests(null)
    while (dirs.length > 0) {
      await fs.rm(dirs.pop()!, { recursive: true, force: true })
    }
  })

  it('scores and ranks related tasks accurately across parent, Jira link, backlink, component/file, and accent-insensitive keywords', () => {
    const entries: TaskGraphEntry[] = [
      {
        folderKey: 'ERP-5929',
        issueKey: 'ERP-5929',
        summary: '[DEV][BE] API thanh toán đơn hàng',
        issueType: 'Sub-task',
        parentKey: 'ERP-5928',
        jiraLinks: [{ type: 'blocks', key: 'ERP-5931' }],
        components: ['Billing'],
        touchedFiles: ['server/src/services/checkout.service.ts'],
        apiEndpoints: ['POST /api/checkout'],
        keywords: ['thanh', 'toan', 'checkout'],
        status: 'verified',
        hasHandover: true,
        hasVerification: true,
        updatedAt: '2026-12-20T10:00:00.000Z',
      },
      {
        folderKey: 'ERP-5930',
        issueKey: 'ERP-5930',
        summary: 'Màn hình xác nhận thanh toán',
        issueType: 'Task',
        components: ['Billing'],
        keywords: ['thanh', 'toan'],
        status: 'active',
        hasHandover: false,
        hasVerification: false,
        updatedAt: '2026-12-19T10:00:00.000Z',
      },
      {
        folderKey: 'ERP-5931',
        issueKey: 'ERP-5931',
        summary: 'Self task should be excluded',
        issueType: 'Sub-task',
        parentKey: 'ERP-5928',
        status: 'draft',
        hasHandover: false,
        hasVerification: false,
        updatedAt: '2026-12-21T10:00:00.000Z',
      },
      {
        folderKey: 'ERP-5999',
        issueKey: 'ERP-5999',
        summary: 'Báo cáo nghỉ phép phòng nhân sự',
        issueType: 'Task',
        components: ['Payroll'],
        keywords: ['luong', 'nhan', 'su'],
        status: 'verified',
        hasHandover: true,
        hasVerification: true,
        updatedAt: '2026-12-20T11:00:00.000Z',
      },
    ]

    const matches = findRelatedAiTasks(
      {
        folderKey: 'ERP-5931',
        issueKey: 'ERP-5931',
        parentKey: 'ERP-5928',
        summary: 'UI trang checkout thanh toan',
        description: 'Kế thừa hợp đồng từ [[ERP-5929]]',
        jiraLinks: [{ type: 'is blocked by', key: 'ERP-5929' }],
        components: ['Billing'],
        touchedFiles: ['server/src/services/other.service.ts'],
        apiEndpoints: ['POST /api/checkout'],
      },
      entries,
    )

    assert.equal(matches.some((m) => m.entry.folderKey === 'ERP-5931'), false)
    assert.equal(matches.some((m) => m.entry.folderKey === 'ERP-5999'), false)
    assert.equal(matches[0]?.entry.folderKey, 'ERP-5929')
    // +100 parent + +80 jiraLink + +60 mention/backlink + +40 component/api/dir + +20 keyword = 300
    assert.equal(matches[0]?.score, 300)
    assert.ok(matches[0]!.reasons.some((r) => /Cùng US ERP-5928/.test(r)))
    assert.ok(matches[0]!.reasons.some((r) => /Jira Link/.test(r)))
    assert.ok(matches[0]!.reasons.some((r) => /\[\[ERP-5929\]\]/.test(r)))
    assert.ok(matches[0]!.reasons.some((r) => /Trùng Component: Billing/.test(r)))
    assert.ok(matches[0]!.reasons.some((r) => /Khớp từ khóa/.test(r)))

    assert.equal(matches[1]?.entry.folderKey, 'ERP-5930')
    // +40 component + +20 accent-insensitive keyword = 60
    assert.equal(matches[1]?.score, 60)
  })

  it('stores primary ledger in data/task-graph.json, bootstraps read-only without changing old mtimes, and compiles dossiers', async () => {
    const { aiRoot, tasksRoot, ledgerPath } = await makeAiRoot()

    const legacyDir = path.join(tasksRoot, 'ERP-5920')
    await fs.mkdir(legacyDir, { recursive: true })
    const legacySpecPath = path.join(legacyDir, 'spec.md')
    const legacySpecContent =
      '# Đồng bộ đơn hàng\n\n## Nguồn\n- **Jira:** [ERP-5920](https://jira.example.com/browse/ERP-5920)\n- **Loại:** Story\n'
    await fs.writeFile(legacySpecPath, legacySpecContent, 'utf8')
    // Pin an older mtime to prove strictly read-only bootstrap/rebuild never touches legacy files
    const oldTime = new Date('2025-06-01T08:00:00.000Z')
    await fs.utimes(legacySpecPath, oldTime, oldTime)
    const beforeStat = await fs.stat(legacySpecPath)

    const verifiedDir = path.join(tasksRoot, 'ERP-5929')
    await fs.mkdir(verifiedDir, { recursive: true })
    await fs.writeFile(
      path.join(verifiedDir, 'handover.md'),
      [
        '---',
        'issueKey: ERP-5929',
        'parentKey: ERP-5928',
        'status: verified',
        'touchedFiles:',
        '  - server/src/services/order.service.ts',
        'apiEndpoints:',
        '  - POST /api/orders',
        'keywords: [order, checkout]',
        '---',
        '',
        '# Handover — ERP-5929',
        '',
        '## Đã triển khai',
        '- Xong API với header Authorization: Bearer secret-handover-token-888',
      ].join('\n'),
      'utf8',
    )
    await fs.writeFile(
      path.join(verifiedDir, 'verification-report.md'),
      '---\nstatus: PASS\n---\n\n# Verification\n',
      'utf8',
    )

    // 1. Read-only automatic bootstrap populates data/task-graph.json and writes ZERO files inside .ai/
    const bootstrapped = await ensureTaskGraphBootstrapped(tasksRoot, ledgerPath)
    assert.equal(bootstrapped.entries.length, 2)
    assert.equal(bootstrapped.entries.find((e) => e.folderKey === 'ERP-5920')?.status, 'legacy')
    await assert.rejects(() => fs.access(path.join(aiRoot, 'index.json')))
    await assert.rejects(() => fs.access(path.join(aiRoot, 'dossiers')))

    // 2. Explicit rebuild updates data/task-graph.json AND exports one-way dossiers without touching old spec.md
    const rebuilt = await rebuildTaskGraphIndex(tasksRoot, { ledgerPathOverride: ledgerPath })
    assert.equal(rebuilt.ok, true)
    assert.equal(rebuilt.totalEntries, 2)
    assert.equal(rebuilt.indexPath, ledgerPath)
    await assert.rejects(() => fs.access(path.join(aiRoot, 'index.json')))

    const afterStat = await fs.stat(legacySpecPath)
    assert.equal(afterStat.mtimeMs, beforeStat.mtimeMs)
    assert.equal(await fs.readFile(legacySpecPath, 'utf8'), legacySpecContent)

    const ledger = readTaskGraphLedger(ledgerPath)
    assert.equal(ledger.schemaVersion, 1)
    assert.ok(ledger.workspaces[rebuilt.workspaceRootHash])

    const index = readTaskGraphIndex(tasksRoot, ledgerPath)
    const legacy = index.entries.find((e) => e.folderKey === 'ERP-5920')
    const verified = index.entries.find((e) => e.folderKey === 'ERP-5929')
    assert.equal(legacy?.summary, 'Đồng bộ đơn hàng')
    assert.equal(legacy?.status, 'legacy')
    assert.equal(legacy?.hasHandover, false)
    assert.equal(verified?.status, 'verified')
    assert.equal(verified?.hasHandover, true)
    assert.equal(verified?.hasVerification, true)
    assert.deepEqual(verified?.apiEndpoints, ['POST /api/orders'])

    // Dossier compiled and secret redacted
    const dossierPath = path.join(aiRoot, 'dossiers', 'ERP-5928-dossier.md')
    const dossierText = await fs.readFile(dossierPath, 'utf8')
    assert.match(dossierText, /# Dossier — ERP-5928/)
    assert.match(dossierText, /POST \/api\/orders/)
    assert.equal(dossierText.includes('secret-handover-token-888'), false)
    assert.match(dossierText, /\[REDACTED\]/)

    // Sync single folder updates existing ledger cleanly
    const synced = await syncTaskKnowledgeForFolder('ERP-5929', tasksRoot, ledgerPath)
    assert.equal(synced.entry?.status, 'verified')
    assert.equal(synced.dossiersUpdated.length, 1)

    const handover = readHandoverMarkdown('ERP-5929', tasksRoot)
    assert.equal(handover.exists, true)
    assert.equal(handover.markdown?.includes('secret-handover-token-888'), false)
  })

  it('caps related-context.md at ~16 KB, redacts secrets, embeds Tier 1 + Tier 2, and blocks path traversal', async () => {
    const { tasksRoot } = await makeAiRoot()

    assert.throws(() => safeTaskDir(tasksRoot, '../etc'), /không hợp lệ/)
    assert.throws(() => safeDossierPath(path.join(tasksRoot, 'dossiers'), '..\\ERP-1'), /không hợp lệ/)

    const hugeHandover = `---\nissueKey: ERP-1001\n---\n\n# Handover\n\nBearer leaked-secret-123456\n\n${'A'.repeat(24000)}`
    const parsed = parseHandoverMarkdown(hugeHandover, [])
    assert.equal(parsed.cleanMarkdown.includes('leaked-secret-123456'), false)

    const entry1: TaskGraphEntry = {
      folderKey: 'ERP-1001',
      issueKey: 'ERP-1001',
      summary: 'Huge BE handover',
      issueType: 'Sub-task',
      status: 'verified',
      hasHandover: true,
      hasVerification: true,
      updatedAt: '2026-12-20T00:00:00.000Z',
    }
    const entry2: TaskGraphEntry = {
      folderKey: 'ERP-1002',
      issueKey: 'ERP-1002',
      summary: 'Second related task',
      issueType: 'Task',
      status: 'active',
      hasHandover: false,
      hasVerification: false,
      updatedAt: '2026-12-19T00:00:00.000Z',
    }

    const md = buildRelatedContextMarkdown({
      folderKey: 'ERP-1003',
      selectedMatches: [{ entry: entry1, score: 180, reasons: ['Cùng US ERP-1000'], handoverPath: '../ERP-1001/handover.md', specPath: '../ERP-1001/spec.md' }],
      otherMatches: [{ entry: entry2, score: 40, reasons: ['Trùng Component: Billing'], handoverPath: null, specPath: '../ERP-1002/spec.md' }],
      tasksRootOverride: tasksRoot,
      handoverOverrides: new Map([['ERP-1001', hugeHandover]]),
      relatedNotes: [{ id: 'n1', title: 'Fix API timeout', body: 'Use retry token=my_secret_note_999', kind: 'debug_recipe', scope: 'playbook', linkedIssueKey: 'ERP-1001' }],
      dossierGroupKey: 'ERP-1000',
      runtimeSecretsOverride: [],
    })

    assert.ok(Buffer.byteLength(md, 'utf8') <= MAX_RELATED_CONTEXT_BYTES)
    assert.equal(md.includes('leaked-secret-123456'), false)
    assert.equal(md.includes('my_secret_note_999'), false)
    assert.match(md, /đã cắt gọn tại giới hạn ~16 KB/)
    assert.match(md, /Source of Truth cao nhất/)
    assert.match(md, /\.\.\/\.\.\/dossiers\/ERP-1000-dossier\.md/)
  })

  it('isolates distinct workspaceRootHash buckets inside the same ledger, reads breakdown JSON read-only, and caps notes to 2 & matches to 10', async () => {
    const wsA = await makeAiRoot()
    const wsB = await fs.mkdtemp(path.join(os.tmpdir(), 'task-graph-wsb-'))
    dirs.push(wsB)
    const tasksRootB = path.join(wsB, '.ai', 'tasks')
    await fs.mkdir(path.join(tasksRootB, 'PROJ-10'), { recursive: true })
    await fs.writeFile(path.join(tasksRootB, 'PROJ-10', 'spec.md'), '# Project B Spec\n', 'utf8')

    const bdDir = path.join(wsA.tasksRoot, 'ERP-7000')
    await fs.mkdir(bdDir, { recursive: true })
    const bdPath = path.join(bdDir, 'ERP-7000-breakdown-subtasks.json')
    await fs.writeFile(
      bdPath,
      JSON.stringify({ parentKey: 'ERP-6999', subtasks: [{ summary: 'Export invoice PDF' }] }),
      'utf8',
    )
    const oldTime = new Date('2025-05-01T08:00:00.000Z')
    await fs.utimes(bdPath, oldTime, oldTime)
    const beforeBd = await fs.stat(bdPath)

    const rebA = await rebuildTaskGraphIndex(wsA.tasksRoot, { ledgerPathOverride: wsA.ledgerPath, exportDossiers: false })
    const rebB = await rebuildTaskGraphIndex(tasksRootB, { ledgerPathOverride: wsA.ledgerPath, exportDossiers: false })
    assert.notEqual(rebA.workspaceRootHash, rebB.workspaceRootHash)
    assert.equal(rebA.entries.find((e) => e.folderKey === 'ERP-7000')?.parentKey, 'ERP-6999')
    assert.equal((await fs.stat(bdPath)).mtimeMs, beforeBd.mtimeMs)

    const idxA = readTaskGraphIndex(wsA.tasksRoot, wsA.ledgerPath)
    const idxB = readTaskGraphIndex(tasksRootB, wsA.ledgerPath)
    assert.equal(idxA.entries.some((e) => e.folderKey === 'PROJ-10'), false)
    assert.equal(idxB.entries.some((e) => e.folderKey === 'ERP-7000'), false)

    // Verify top-10 cap in findRelatedAiTasks
    const manyEntries: TaskGraphEntry[] = Array.from({ length: 15 }, (_, idx) => ({
      folderKey: `ERP-${8000 + idx}`,
      issueKey: `ERP-${8000 + idx}`,
      summary: `Billing invoice item ${idx}`,
      issueType: 'Task',
      components: ['Billing'],
      status: 'legacy',
      hasHandover: false,
      hasVerification: false,
      updatedAt: `2026-12-${String(idx + 1).padStart(2, '0')}T00:00:00.000Z`,
    }))
    const topMatches = findRelatedAiTasks({ issueKey: 'ERP-9999', components: ['Billing'] }, manyEntries)
    assert.equal(topMatches.length, 10)

    // Verify Tier 1 Dev Notes cap = 2
    const md = buildRelatedContextMarkdown({
      folderKey: 'ERP-9999',
      selectedMatches: [{ entry: manyEntries[0]!, score: 40, reasons: ['Trùng Component: Billing'], handoverPath: null, specPath: '../ERP-8000/spec.md' }],
      otherMatches: [],
      tasksRootOverride: wsA.tasksRoot,
      relatedNotes: [
        { id: '1', title: 'Recipe One', body: 'Body 1', kind: 'debug_recipe', scope: 'playbook', linkedIssueKey: 'ERP-8000' },
        { id: '2', title: 'Recipe Two', body: 'Body 2', kind: 'debug_recipe', scope: 'playbook', linkedIssueKey: 'ERP-8000' },
        { id: '3', title: 'Recipe Three', body: 'Body 3', kind: 'debug_recipe', scope: 'playbook', linkedIssueKey: 'ERP-8000' },
      ],
      runtimeSecretsOverride: [],
    })
    assert.match(md, /Recipe One/)
    assert.match(md, /Recipe Two/)
    assert.equal(md.includes('Recipe Three'), false)
  })
})
