import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { SuggestedRepo } from '../types'
import { baseBranchOptions, isValidBaseRef, mergeRepoForms, toRepoForm, type RepoForm } from './repo-form'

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
