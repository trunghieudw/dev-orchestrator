import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { SuggestedRepo } from '../types'
import {
  applyBranchPreset,
  areAllRepoDraftsCollapsed,
  baseBranchOptions,
  buildBranchPresets,
  cleanRepoRuntimeDraft,
  extractAcceptanceCriteriaFromText,
  findDuplicateRepoIds,
  isBugLikeIssueClient,
  isValidBaseRef,
  isValidTaskBranchName,
  latchExpandedRepos,
  mergeRepoForms,
  nextUniqueRepoId,
  pruneCollapsedRepoDrafts,
  repoRowKey,
  repoRowStatus,
  repoRuntimeCompleteness,
  setAllRepoDraftsCollapsed,
  toRepoForm,
  toggleRepoDraftCollapsed,
  updateRepoFormAt,
  type RepoForm,
} from './repo-form'

function suggested(id: string, overrides: Partial<SuggestedRepo> = {}): SuggestedRepo {
  return {
    id,
    name: `${id}-name`,
    path: `/work/${id}`,
    selected: false,
    branchName: 'feature/ACME-1042-add-login',
    commitPrefix: '[ACME-1042]',
    dirty: false,
    dirtyFiles: [],
    currentBranch: null,
    exists: true,
    ...overrides,
  }
}

describe('mergeRepoForms', () => {
  it('adds a newly configured repo with suggested defaults', () => {
    const current = [toRepoForm(suggested('api'), 'feature', null)]
    const next = mergeRepoForms(current, [suggested('api'), suggested('web', { selected: true })], 'feature', null)

    assert.deepEqual(next.map((repo) => repo.id), ['api', 'web'])
    assert.equal(next[1].selected, true)
    assert.equal(next[1].branchName, 'feature/ACME-1042-add-login')
    assert.equal(next[1].allowDirty, false)
  })

  it('drops repos that were removed from the workspace config', () => {
    const current = [toRepoForm(suggested('api'), 'feature', null), toRepoForm(suggested('legacy'), 'feature', null)]
    const next = mergeRepoForms(current, [suggested('api')], 'feature', null)

    assert.deepEqual(next.map((repo) => repo.id), ['api'])
  })

  it('keeps user edits for existing repos, matched by id even when name and path change', () => {
    const edited: RepoForm = {
      ...toRepoForm(suggested('api'), 'feature', null),
      selected: true,
      branchType: 'hotfix',
      branchName: 'hotfix/ACME-1042-custom-name',
      commitPrefix: '[ACME-1042][BE]',
      allowDirty: true,
    }
    const renamed = suggested('api', { name: 'api-renamed', path: '/work/moved/api', selected: false })
    const [next] = mergeRepoForms([edited], [renamed], 'feature', null)

    assert.equal(next.name, 'api-renamed')
    assert.equal(next.path, '/work/moved/api')
    assert.equal(next.selected, true)
    assert.equal(next.branchType, 'hotfix')
    assert.equal(next.branchName, 'hotfix/ACME-1042-custom-name')
    assert.equal(next.commitPrefix, '[ACME-1042][BE]')
    assert.equal(next.allowDirty, true)
  })

  it('applies the suggested branch type only to newly added repos', () => {
    const existing = toRepoForm(suggested('api'), 'feature', null)
    const next = mergeRepoForms([existing], [suggested('api'), suggested('web')], 'feature', 'bugfix')

    assert.equal(next[0].branchName, 'feature/ACME-1042-add-login')
    assert.equal(next[1].branchType, 'bugfix')
    assert.equal(next[1].branchName, 'bugfix/ACME-1042-add-login')
  })

  it('starts with the repo base branch and offers remote branches as suggestions', () => {
    const form = toRepoForm(
      suggested('api', { baseBranch: 'origin/develop', remoteBranches: ['origin/develop', 'origin/staging'] }),
      'feature',
      null,
    )
    assert.equal(form.baseBranch, 'origin/develop')
    assert.deepEqual(baseBranchOptions(form), ['origin/develop', 'origin/staging'])
  })

  it('follows a new repo base branch only when the user has not changed it', () => {
    const untouched = toRepoForm(suggested('api', { baseBranch: 'origin/staging' }), 'feature', null)
    const changed: RepoForm = { ...toRepoForm(suggested('web', { baseBranch: 'origin/staging' }), 'feature', null), baseBranch: 'origin/hotfix' }
    const next = mergeRepoForms(
      [untouched, changed],
      [suggested('api', { baseBranch: 'origin/develop' }), suggested('web', { baseBranch: 'origin/develop' })],
      'feature',
      null,
    )
    assert.equal(next[0].baseBranch, 'origin/develop')
    assert.equal(next[1].baseBranch, 'origin/hotfix')
    assert.equal(next[1].defaultBaseBranch, 'origin/develop')
  })

  it('validates base refs the same way as the server', () => {
    assert.equal(isValidBaseRef('origin/release/2026.12'), true)
    assert.equal(isValidBaseRef('--orphan'), false)
    assert.equal(isValidBaseRef('origin/a..b'), false)
    assert.equal(isValidBaseRef('origin/a b'), false)
  })

  it('follows the server order for repos', () => {
    const current = [toRepoForm(suggested('a'), 'feature', null), toRepoForm(suggested('b'), 'feature', null)]
    const next = mergeRepoForms(current, [suggested('b'), suggested('a')], 'feature', null)

    assert.deepEqual(next.map((repo) => repo.id), ['b', 'a'])
  })
})

describe('repoRowStatus', () => {
  const base = toRepoForm(suggested('api', { selected: true, baseBranch: 'origin/develop' }), 'feature', null)

  it('summarises a clean selected repo without forcing it open', () => {
    const status = repoRowStatus(base, false)
    assert.equal(status.baseLabel, 'origin/develop')
    assert.equal(status.baseChanged, false)
    assert.equal(status.invalidBranch, false)
    assert.equal(status.invalidBase, false)
    assert.equal(status.forceExpand, false)
  })

  it('marks a changed base branch', () => {
    assert.equal(repoRowStatus({ ...base, baseBranch: 'origin/staging' }, false).baseChanged, true)
    assert.equal(repoRowStatus({ ...base, baseBranch: '' }, false).baseChanged, false)
    assert.equal(repoRowStatus({ ...base, baseBranch: '' }, false).baseLabel, 'origin/develop')
  })

  it('forces a row open for validation errors on selected repos only', () => {
    assert.equal(repoRowStatus({ ...base, branchName: 'wip' }, false).forceExpand, true)
    assert.equal(repoRowStatus({ ...base, baseBranch: '--orphan' }, false).invalidBase, true)
    assert.equal(repoRowStatus({ ...base, baseBranch: '--orphan' }, false).forceExpand, true)
    assert.equal(repoRowStatus({ ...base, selected: false, branchName: 'wip' }, false).forceExpand, false)
  })

  it('keeps a dirty selected repo open until the user confirms', () => {
    assert.equal(repoRowStatus(base, true).forceExpand, true)
    assert.equal(repoRowStatus({ ...base, allowDirty: true }, true).forceExpand, false)
    assert.equal(repoRowStatus({ ...base, selected: false }, true).forceExpand, false)
    assert.equal(repoRowStatus({ ...base, selected: false }, true).dirty, true)
  })

  it('validates task branch names', () => {
    assert.equal(isValidTaskBranchName(' feature/ACME-1042-add-login '), true)
    assert.equal(isValidTaskBranchName('feature/acme-1042-add-login'), false)
  })
})

describe('latchExpandedRepos', () => {
  it('opens forced rows and returns the same object when nothing changes', () => {
    const current = { api: true }
    assert.equal(latchExpandedRepos(current, ['api']), current)
    assert.deepEqual(latchExpandedRepos(current, ['web']), { api: true, web: true })
  })
})

describe('buildBranchPresets', () => {
  it('generates short, compact, and shared parent US branch presets when opening a Sub-task', () => {
    const presets = buildBranchPresets(
      {
        issue: {
          key: 'ACME-1051',
          summary: '[DEV][BE] Bổ sung chức năng kiểm tra và đồng bộ lại số lượng tồn kho theo lô cho màn hình nhập kho',
          status: 'In Progress',
          statusCategory: 'indeterminate',
          issueType: 'Sub-task',
          subtask: true,
          priority: 'High',
          parentKey: 'ACME-1042',
          parentSummary: '[US] Quản lý đồng bộ phiếu tồn kho theo lô',
          estimate: '4h',
          updated: null,
          components: [],
          url: 'https://jira.example.com/browse/ACME-1051',
          descriptionMarkdown: '',
        },
        parent: {
          key: 'ACME-1042',
          summary: '[US] Quản lý đồng bộ phiếu tồn kho theo lô',
          status: 'In Progress',
          statusCategory: 'indeterminate',
          issueType: 'Story',
          subtask: false,
          priority: 'High',
          parentKey: null,
          parentSummary: null,
          estimate: null,
          updated: null,
          components: [],
          url: 'https://jira.example.com/browse/ACME-1042',
          descriptionMarkdown: '',
        },
      },
      'feature',
    )

    assert.equal(presets.some((p) => p.id === 'short'), true)
    assert.equal(presets.some((p) => p.id === 'compact'), true)
    const parentPreset = presets.find((p) => p.id === 'parent')
    assert.ok(parentPreset)
    assert.equal(parentPreset.branchName.startsWith('feature/ACME-1042-'), true)
    assert.equal(presets.every((p) => isValidTaskBranchName(p.branchName)), true)
    assert.ok(presets.find((p) => p.id === 'short')!.branchName.length < presets.find((p) => p.id === 'compact')!.branchName.length)

    // Applying shared US parent branch MUST preserve the Sub-task's own commitPrefix for QA Handoff / Daily Report
    const subRepo = toRepoForm(
      suggested('api', {
        branchName: 'feature/ACME-1051-bo-sung-kiem-tra',
        commitPrefix: '[ACME-1051]',
      }),
      'feature',
      null,
    )
    const updated = applyBranchPreset(subRepo, parentPreset)
    assert.equal(updated.branchName, parentPreset.branchName)
    assert.equal(updated.commitPrefix, '[ACME-1051]')
  })

  it('falls back safely without trailing hyphens when issue and parent summaries contain only tags/punctuation', () => {
    const presets = buildBranchPresets(
      {
        issue: {
          key: 'ERP-5931',
          summary: '[DEV][BE] [ERP-5931] !!!',
          status: 'To Do',
          statusCategory: 'new',
          issueType: 'Sub-task',
          subtask: true,
          priority: null,
          parentKey: 'ERP-5928',
          parentSummary: '[US] [ERP-5928]',
          estimate: null,
          updated: null,
          components: [],
          url: 'https://jira.example.com/browse/ERP-5931',
          descriptionMarkdown: '',
        },
        parent: {
          key: 'ERP-5928',
          summary: '[US] [ERP-5928]',
          status: 'In Progress',
          statusCategory: 'indeterminate',
          issueType: 'Story',
          subtask: false,
          priority: null,
          parentKey: null,
          parentSummary: null,
          estimate: null,
          updated: null,
          components: [],
          url: 'https://jira.example.com/browse/ERP-5928',
          descriptionMarkdown: '',
        },
      },
      'feature',
    )

    assert.ok(presets.length >= 2)
    assert.equal(presets[0]!.branchName, 'feature/ERP-5931-task')
    const parentPreset = presets.find((p) => p.id === 'parent')
    assert.equal(parentPreset?.branchName, 'feature/ERP-5928-story')
    assert.equal(presets.every((p) => isValidTaskBranchName(p.branchName) && !p.branchName.endsWith('-')), true)
  })
})

describe('ConnectWizard repo draft collapse helpers', () => {
  it('toggles individual repo collapse state cleanly and handles collapse-all / expand-all', () => {
    const drafts = [{ clientKey: 'k1' }, { clientKey: 'k2' }, { clientKey: 'k3' }]
    assert.equal(areAllRepoDraftsCollapsed(drafts, {}), false)

    const collapsedOne = toggleRepoDraftCollapsed({}, 'k1')
    assert.deepEqual(collapsedOne, { k1: true })
    assert.equal(areAllRepoDraftsCollapsed(drafts, collapsedOne), false)

    const collapsedAll = setAllRepoDraftsCollapsed(drafts, true)
    assert.deepEqual(collapsedAll, { k1: true, k2: true, k3: true })
    assert.equal(areAllRepoDraftsCollapsed(drafts, collapsedAll), true)

    const reopenedOne = toggleRepoDraftCollapsed(collapsedAll, 'k2')
    assert.equal(Boolean(reopenedOne.k2), false)
    assert.equal(areAllRepoDraftsCollapsed(drafts, reopenedOne), false)

    assert.deepEqual(setAllRepoDraftsCollapsed(drafts, false), {})
  })

  it('keeps newly added repo expanded while preserving existing collapsed items and pruning deleted keys', () => {
    const collapsed = { k1: true, k2: true, deletedKey: true }
    const next = pruneCollapsedRepoDrafts(collapsed, ['k1', 'k2', 'kNew'], 'kNew')
    assert.deepEqual(next, { k1: true, k2: true })
  })

  it('generates collision-free default repo IDs and flags duplicate IDs', () => {
    assert.equal(nextUniqueRepoId([{ id: 'repo-2' }]), 'repo-3')
    assert.equal(nextUniqueRepoId([{ id: 'be' }, { id: 'REPO-3' }]), 'repo-4')

    const dups = findDuplicateRepoIds([{ id: 'be' }, { id: 'fe' }, { id: ' BE ' }])
    assert.equal(dups.has('be'), true)
    assert.equal(dups.has('fe'), false)
  })

  it('isolates TaskPackBuilder repo row updates by index even when legacy drafts share an ID', () => {
    const forms: RepoForm[] = [
      toRepoForm(suggested('dup', { path: '/work/a', selected: false }), 'feature', null),
      toRepoForm(suggested('dup', { path: '/work/b', selected: false }), 'feature', null),
    ]
    assert.notEqual(repoRowKey(forms[0]!, 0), repoRowKey(forms[1]!, 1))

    const updated = updateRepoFormAt(forms, 0, (item) => ({ ...item, selected: true }))
    assert.equal(updated[0]!.selected, true)
    assert.equal(updated[1]!.selected, false)
  })

  it('evaluates runtime completeness, cleans drafts, detects Bug issues, and extracts checklist criteria', () => {
    assert.equal(repoRuntimeCompleteness(undefined), 'missing')
    assert.equal(repoRuntimeCompleteness({ role: 'backend' }), 'partial')
    assert.equal(
      repoRuntimeCompleteness({ buildCmd: 'npm run build', testCmd: 'npm test', startCmd: 'npm run dev' }),
      'complete',
    )

    assert.equal(cleanRepoRuntimeDraft({ buildCmd: '  ', testCmd: '' }), undefined)
    assert.deepEqual(cleanRepoRuntimeDraft({ role: 'backend', buildCmd: ' dotnet build ', readyTimeoutSec: 999 }), {
      role: 'backend',
      buildCmd: 'dotnet build',
      readyTimeoutSec: 999,
    })
    assert.deepEqual(
      cleanRepoRuntimeDraft({
        role: 'mobile',
        stack: 'flutter',
        mobile: {
          platform: 'android',
          avdName: ' Pixel_7_API_34 ',
          appId: ' com.acme.app ',
          uiTestTool: 'integration_test',
          reversePorts: [5000, 5000, 3456, 99999],
        },
      }),
      {
        role: 'mobile',
        stack: 'flutter',
        mobile: {
          platform: 'android',
          avdName: 'Pixel_7_API_34',
          appId: 'com.acme.app',
          uiTestTool: 'integration_test',
          reversePorts: [5000, 3456],
        },
      },
    )

    assert.equal(isBugLikeIssueClient({ issueType: 'Bug', status: 'To Do', summary: 'Oops' }), true)
    assert.equal(isBugLikeIssueClient({ issueType: 'Task', status: 'Re-open', summary: 'Check' }), true)
    assert.equal(isBugLikeIssueClient({ issueType: 'Story', status: 'In Progress', summary: 'Add screen' }), false)

    const extracted = extractAcceptanceCriteriaFromText([
      'Mô tả:\n- [ ] Gửi trùng key trả 200\n- **Số lượng âm:** trả 400 Bad Request\n- [ ] Gửi trùng key trả 200',
      '1. Bấm đúp không tạo 2 bản ghi',
    ])
    assert.deepEqual(extracted, [
      'Gửi trùng key trả 200',
      'Số lượng âm: trả 400 Bad Request',
      'Bấm đúp không tạo 2 bản ghi',
    ])
  })

  it('uses "Chung <PARENT-KEY>" when parent issue is a Task instead of Story, keeping commitPrefix intact', () => {
    const presets = buildBranchPresets(
      {
        issue: {
          key: 'ACME-1061',
          summary: 'Implement BE API',
          status: 'To Do',
          statusCategory: 'new',
          issueType: 'Sub-task',
          subtask: true,
          priority: 'Medium',
          parentKey: 'ACME-1060',
          parentSummary: 'Refactor invoice pipeline',
          estimate: '3h',
          updated: null,
          components: [],
          url: 'https://jira.example.com/browse/ACME-1061',
          descriptionMarkdown: '',
        },
        parent: {
          key: 'ACME-1060',
          summary: 'Refactor invoice pipeline',
          status: 'In Progress',
          statusCategory: 'indeterminate',
          issueType: 'Task',
          subtask: false,
          priority: 'Medium',
          parentKey: null,
          parentSummary: null,
          estimate: null,
          updated: null,
          components: [],
          url: 'https://jira.example.com/browse/ACME-1060',
          descriptionMarkdown: '',
        },
      },
      'feature',
    )
    const parentPreset = presets.find((p) => p.id === 'parent')
    assert.ok(parentPreset)
    assert.equal(parentPreset.label, 'Chung ACME-1060')

    const subRepo = toRepoForm(
      suggested('api', { branchName: 'feature/ACME-1061-api', commitPrefix: '[ACME-1061]' }),
      'feature',
      null,
    )
    const applied = applyBranchPreset(subRepo, parentPreset)
    assert.equal(applied.branchName, parentPreset.branchName)
    assert.equal(applied.commitPrefix, '[ACME-1061]')
  })
})
