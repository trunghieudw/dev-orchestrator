import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { isValidBaseRef, parseRemoteBranchList, resolveRepoBaseBranch } from './git-ref'

describe('isValidBaseRef', () => {
  it('accepts common remote base branches', () => {
    for (const ref of ['origin/develop', 'origin/staging', 'origin/main', 'origin/release/2026.12', 'develop', 'origin/feat_x-1']) {
      assert.equal(isValidBaseRef(ref), true, ref)
    }
  })

  it('rejects option-like, range, revision and unsafe values', () => {
    for (const ref of [
      '',
      '-b',
      '--orphan',
      'origin/develop..HEAD',
      'origin/develop~1',
      'origin/develop^',
      'HEAD@{1}',
      'origin/dev elop',
      'origin/develop;calc',
      'origin/develop\norigin/staging',
      '/origin/develop',
      'origin/develop/',
      'origin//develop',
      'origin/.hidden',
      '.origin',
      'origin/develop.',
      'origin/develop.lock',
      `origin/${'a'.repeat(170)}`,
    ]) {
      assert.equal(isValidBaseRef(ref), false, JSON.stringify(ref))
    }
  })
})

describe('resolveRepoBaseBranch', () => {
  it('prefers the repo base branch and falls back to the workspace default', () => {
    assert.equal(resolveRepoBaseBranch({ baseBranch: 'origin/develop' }, 'origin/staging'), 'origin/develop')
    assert.equal(resolveRepoBaseBranch({ baseBranch: '  ' }, 'origin/staging'), 'origin/staging')
    assert.equal(resolveRepoBaseBranch({}, 'origin/staging'), 'origin/staging')
    assert.equal(resolveRepoBaseBranch({ baseBranch: null }, ' origin/staging '), 'origin/staging')
  })
})

describe('parseRemoteBranchList', () => {
  it('drops HEAD and foreign refs, dedupes, and ranks common base branches first', () => {
    const stdout = [
      'origin/feature/ACME-1042-login',
      'origin/HEAD',
      'origin',
      'origin/staging',
      'upstream/develop',
      'origin/release/2026.12',
      'origin/develop',
      'origin/main',
      'origin/staging',
      'origin/bad..ref',
      '',
    ].join('\r\n')

    assert.deepEqual(parseRemoteBranchList(stdout), [
      'origin/develop',
      'origin/staging',
      'origin/main',
      'origin/feature/ACME-1042-login',
      'origin/release/2026.12',
    ])
  })

  it('applies the limit after ranking', () => {
    const stdout = ['origin/a', 'origin/b', 'origin/develop'].join('\n')
    assert.deepEqual(parseRemoteBranchList(stdout, 'origin', 2), ['origin/develop', 'origin/a'])
  })
})
