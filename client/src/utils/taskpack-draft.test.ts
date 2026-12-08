import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import type { SuggestedRepo, TaskContext } from '../types'
import {
  MAX_TASKPACK_DRAFTS,
  MAX_TASKPACK_DRAFT_IMAGE_BYTES,
  clearDraft,
  draftKeysForTests,
  hasDraft,
  isPristineDraft,
  loadDraft,
  mergeDraftOntoContext,
  nextPasteSeq,
  pristineDraft,
  resetDraftStoreForTests,
  saveDraft,
  type TaskPackDraft,
} from './taskpack-draft'

function repo(id: string, overrides: Partial<SuggestedRepo> = {}): SuggestedRepo {
  return {
    id,
    name: `${id}-name`,
    path: `/work/${id}`,
    selected: true,
    branchName: 'feature/ACME-1042-add-login',
    commitPrefix: '[ACME-1042]',
    dirty: false,
    dirtyFiles: [],
    currentBranch: null,
    exists: true,
    baseBranch: 'origin/develop',
    remoteBranches: ['origin/develop'],
    ...overrides,
  }
}

function context(key = 'ACME-1042', overrides: Partial<TaskContext> = {}): TaskContext {
  return {
    issue: {
      key,
      summary: 'Sửa form đăng nhập',
      status: 'In Progress',
      statusCategory: 'indeterminate',
      issueType: 'Task',
      subtask: false,
      priority: null,
      parentKey: null,
      parentSummary: null,
      estimate: null,
      updated: null,
      components: [],
      url: `https://jira.example.test/browse/${key}`,
      descriptionMarkdown: 'Mô tả gốc',
      attachments: [
        { id: 'a1', filename: 'a.png', mimeType: 'image/png', size: 10, contentUrl: '/a', thumbnailUrl: '/a?thumb=1' },
      ],
    },
    parent: null,
    folderKey: key,
    branchType: 'feature',
    suggestedBranch: 'feature/ACME-1042-add-login',
    suggestedRepos: [repo('api')],
    confluencePages: [
      { url: 'https://wiki.example.test/p/1', pageId: '1', title: 'Spec', markdown: '# Spec', spaceKey: 'DEV', error: null },
    ],
    figmaUrls: [],
    warnings: [],
    ...overrides,
  }
}

function edited(ctx: TaskContext, patch: Partial<TaskPackDraft> = {}): TaskPackDraft {
  return { ...pristineDraft(ctx, null), notes: `Ghi chú cho ${ctx.issue.key}`, ...patch }
}

describe('taskpack draft store', () => {
  beforeEach(() => resetDraftStoreForTests())

  it('saves, loads and clears a draft per issue key', () => {
    const ctx = context('ACME-1')
    assert.equal(saveDraft('ACME-1', edited(ctx), pristineDraft(ctx, null)), true)
    assert.equal(hasDraft('ACME-1'), true)
    assert.equal(loadDraft('ACME-1')?.notes, 'Ghi chú cho ACME-1')

    clearDraft('ACME-1')
    assert.equal(hasDraft('ACME-1'), false)
    assert.equal(loadDraft('ACME-1'), null)
  })

  it('restores A after switching A -> B -> A', () => {
    const a = context('ACME-1')
    const b = context('ACME-2')
    saveDraft('ACME-1', edited(a, { folderKey: 'ACME-900' }), pristineDraft(a, null))
    saveDraft('ACME-2', edited(b), pristineDraft(b, null))

    const restored = loadDraft('ACME-1')
    assert.equal(restored?.notes, 'Ghi chú cho ACME-1')
    assert.equal(restored?.folderKey, 'ACME-900')
    assert.equal(loadDraft('ACME-2')?.notes, 'Ghi chú cho ACME-2')
  })

  it('clearing one key leaves the other drafts alone', () => {
    const a = context('ACME-1')
    const b = context('ACME-2')
    saveDraft('ACME-1', edited(a), pristineDraft(a, null))
    saveDraft('ACME-2', edited(b), pristineDraft(b, null))

    clearDraft('ACME-1')
    assert.equal(hasDraft('ACME-1'), false)
    assert.equal(hasDraft('ACME-2'), true)
  })

  it('keeps only the most recently used keys', () => {
    for (let i = 0; i < MAX_TASKPACK_DRAFTS; i += 1) {
      const ctx = context(`ACME-${i}`)
      saveDraft(`ACME-${i}`, edited(ctx), pristineDraft(ctx, null))
    }
    // Đọc ACME-0 làm nó thành key dùng gần nhất, nên ACME-1 bị loại khi vượt giới hạn.
    assert.ok(loadDraft('ACME-0'))
    const extra = context('ACME-NEW')
    saveDraft('ACME-NEW', edited(extra), pristineDraft(extra, null))

    const keys = draftKeysForTests()
    assert.equal(keys.length, MAX_TASKPACK_DRAFTS)
    assert.equal(hasDraft('ACME-0'), true)
    assert.equal(hasDraft('ACME-1'), false)
    assert.equal(keys[keys.length - 1], 'ACME-NEW')
  })

  it('evicts the oldest drafts when pasted images exceed the byte budget, but never the draft being saved', () => {
    const image = (bytes: number) => ({ localId: `img-${bytes}`, filename: 'paste-01.png', caption: '', dataUrl: 'data:,', sizeBytes: bytes })
    const half = Math.floor(MAX_TASKPACK_DRAFT_IMAGE_BYTES / 2) + 1
    const a = context('ACME-1')
    const b = context('ACME-2')
    const c = context('ACME-3')
    saveDraft('ACME-1', edited(a, { pastedImages: [image(half)] }), pristineDraft(a, null))
    saveDraft('ACME-2', edited(b), pristineDraft(b, null))
    saveDraft('ACME-3', edited(c, { pastedImages: [image(half)] }), pristineDraft(c, null))
    assert.deepEqual(draftKeysForTests(), ['ACME-2', 'ACME-3'])

    const big = context('ACME-BIG')
    saveDraft('ACME-BIG', edited(big, { pastedImages: [image(MAX_TASKPACK_DRAFT_IMAGE_BYTES + 1)] }), pristineDraft(big, null))
    assert.deepEqual(draftKeysForTests(), ['ACME-BIG'])
  })

  it('does not store a draft equal to the pristine server state', () => {
    const ctx = context('ACME-1')
    const pristine = pristineDraft(ctx, null)
    assert.equal(saveDraft('ACME-1', pristineDraft(ctx, null), pristine), false)
    assert.equal(hasDraft('ACME-1'), false)
  })

  it('drops an existing draft once the user undoes every edit', () => {
    const ctx = context('ACME-1')
    const pristine = pristineDraft(ctx, null)
    saveDraft('ACME-1', edited(ctx), pristine)
    saveDraft('ACME-1', { ...edited(ctx), notes: '' }, pristine)
    assert.equal(hasDraft('ACME-1'), false)
  })

  it('treats each user-editable field as an edit', () => {
    const ctx = context('ACME-1')
    const pristine = pristineDraft(ctx, null)
    const base = pristineDraft(ctx, null)
    const variants: Partial<TaskPackDraft>[] = [
      { descriptionDraft: 'Mô tả đã sửa' },
      { specDraft: '# Spec tự viết' },
      { folderKey: 'ACME-9' },
      { figmaUrls: ['https://www.figma.com/design/abc'] },
      { docs: base.docs.map((doc) => ({ ...doc, selected: false })) },
      { jiraAttachmentSelection: { a1: false } },
      { pastedImages: [{ localId: 'img-1', filename: 'paste-01.png', caption: '', dataUrl: 'data:image/png;base64,AA', sizeBytes: 1 }] },
      { repos: base.repos.map((item) => ({ ...item, selected: false })) },
      { repos: base.repos.map((item) => ({ ...item, branchType: 'hotfix' as const })) },
      { repos: base.repos.map((item) => ({ ...item, commitPrefix: '[ACME-1][BE]' })) },
      { repos: base.repos.map((item) => ({ ...item, allowDirty: true })) },
      { repos: base.repos.map((item) => ({ ...item, baseBranch: 'origin/staging' })) },
    ]
    for (const patch of variants) {
      assert.equal(isPristineDraft({ ...base, ...patch }, pristine), false, JSON.stringify(Object.keys(patch)))
    }
    assert.equal(isPristineDraft(base, pristine), true)
  })

  it('ignores a Jira description change that the user did not make', () => {
    const before = context('ACME-1')
    const draft = pristineDraft(before, null)
    const after = context('ACME-1', {
      issue: { ...before.issue, descriptionMarkdown: 'Mô tả mới trên Jira' },
    })
    assert.equal(isPristineDraft(draft, pristineDraft(after, null)), true)
  })
})

describe('mergeDraftOntoContext', () => {
  it('keeps user edits and follows fresh repo defaults', () => {
    const before = context('ACME-1')
    const draft: TaskPackDraft = {
      ...pristineDraft(before, null),
      specDraft: '# Spec tự viết',
      notes: 'Edge case: tài khoản bị khoá',
      repos: pristineDraft(before, null).repos.map((item) => ({
        ...item,
        branchName: 'feature/ACME-1-custom',
        commitPrefix: '[ACME-1][BE]',
      })),
    }
    const after = context('ACME-1', {
      suggestedRepos: [repo('api', { baseBranch: 'origin/main', remoteBranches: ['origin/main', 'origin/develop'] })],
    })

    const merged = mergeDraftOntoContext(draft, after, null)
    assert.equal(merged.specDraft, '# Spec tự viết')
    assert.equal(merged.notes, 'Edge case: tài khoản bị khoá')
    assert.equal(merged.repos[0].branchName, 'feature/ACME-1-custom')
    assert.equal(merged.repos[0].commitPrefix, '[ACME-1][BE]')
    // User chưa đổi nhánh gốc nên theo nhánh mặc định mới.
    assert.equal(merged.repos[0].baseBranch, 'origin/main')
    assert.equal(merged.repos[0].defaultBaseBranch, 'origin/main')
    assert.deepEqual(merged.repos[0].remoteBranches, ['origin/main', 'origin/develop'])
  })

  it('keeps a base branch override while the repo default changes', () => {
    const before = context('ACME-1')
    const base = pristineDraft(before, null)
    const draft = { ...base, repos: base.repos.map((item) => ({ ...item, baseBranch: 'origin/hotfix' })) }
    const after = context('ACME-1', { suggestedRepos: [repo('api', { baseBranch: 'origin/main' })] })

    const [merged] = mergeDraftOntoContext(draft, after, null).repos
    assert.equal(merged.baseBranch, 'origin/hotfix')
    assert.equal(merged.defaultBaseBranch, 'origin/main')
  })

  it('handles repos added to and removed from the workspace config', () => {
    const before = context('ACME-1', { suggestedRepos: [repo('api'), repo('legacy')] })
    const base = pristineDraft(before, null)
    const draft = { ...base, repos: base.repos.map((item) => ({ ...item, selected: false })) }
    const after = context('ACME-1', { suggestedRepos: [repo('api'), repo('web')] })

    const merged = mergeDraftOntoContext(draft, after, null).repos
    assert.deepEqual(merged.map((item) => item.id), ['api', 'web'])
    assert.equal(merged[0].selected, false)
    assert.equal(merged[1].selected, true)
  })

  it('keeps an edited description but follows Jira when the user did not edit it', () => {
    const before = context('ACME-1')
    const after = context('ACME-1', { issue: { ...before.issue, descriptionMarkdown: 'Mô tả mới' } })

    const untouched = mergeDraftOntoContext({ ...pristineDraft(before, null), notes: 'x' }, after, null)
    assert.equal(untouched.descriptionDraft, 'Mô tả mới')

    const editedDraft = { ...pristineDraft(before, null), descriptionDraft: 'Mô tả user sửa' }
    const kept = mergeDraftOntoContext(editedDraft, after, null)
    assert.equal(kept.descriptionDraft, 'Mô tả user sửa')
    assert.equal(kept.descriptionBase, 'Mô tả gốc')
  })

  it('keeps Jira attachment choices by id and selects new attachments', () => {
    const before = context('ACME-1')
    const draft = { ...pristineDraft(before, null), jiraAttachmentSelection: { a1: false } }
    const after = context('ACME-1', {
      issue: {
        ...before.issue,
        attachments: [
          ...(before.issue.attachments ?? []),
          { id: 'a2', filename: 'b.png', mimeType: 'image/png', size: 10, contentUrl: '/b', thumbnailUrl: '/b?thumb=1' },
        ],
      },
    })

    assert.deepEqual(mergeDraftOntoContext(draft, after, null).jiraAttachmentSelection, { a1: false, a2: true })
  })

  it('keeps the user doc list and selection', () => {
    const before = context('ACME-1')
    const base = pristineDraft(before, null)
    const draft: TaskPackDraft = {
      ...base,
      docs: [
        { ...base.docs[0], selected: false },
        { url: 'https://wiki.example.test/p/2', title: 'Thêm tay', markdown: '# Thêm', selected: true, error: null },
      ],
    }
    const merged = mergeDraftOntoContext(draft, before, null)
    assert.deepEqual(
      merged.docs.map((doc) => [doc.url, doc.selected]),
      [
        ['https://wiki.example.test/p/1', false],
        ['https://wiki.example.test/p/2', true],
      ],
    )
  })
})

describe('nextPasteSeq', () => {
  it('continues after the highest restored paste number', () => {
    assert.equal(nextPasteSeq([]), 0)
    assert.equal(nextPasteSeq([{ filename: 'paste-03.png' }, { filename: 'shot.png' }]), 3)
    assert.equal(nextPasteSeq([{ filename: 'a.png' }, { filename: 'b.png' }]), 2)
  })
})
