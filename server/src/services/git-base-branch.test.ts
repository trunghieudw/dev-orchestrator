import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { reloadConfig, resetConfigCacheForTests } from '../config'
import { createBranches, inspectRepos, validateRepoPath } from './git.service'

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' },
  }).trim()
}

function commitFile(repo: string, file: string, message: string): void {
  fs.writeFileSync(path.join(repo, file), `${message}\n`)
  git(repo, 'add', file)
  git(repo, 'commit', '--quiet', '-m', message)
}

describe('per-repo base branch with a real git remote', () => {
  let root = ''
  let work = ''
  let developTip = ''
  let stagingTip = ''
  const prevHome = process.env.DEV_ORCHESTRATOR_HOME

  before(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'base-branch-test-'))
    const remote = path.join(root, 'remote.git')
    const seed = path.join(root, 'seed')
    work = path.join(root, 'work')

    git(root, 'init', '--quiet', '--bare', remote)
    git(root, 'init', '--quiet', seed)
    // Repo-level config so the test helper and git.service (which uses the user's global config) agree on line endings.
    git(seed, 'config', 'core.autocrlf', 'false')
    git(seed, 'checkout', '--quiet', '-b', 'main')
    commitFile(seed, 'a.txt', 'main')
    git(seed, 'checkout', '--quiet', '-b', 'develop')
    commitFile(seed, 'd.txt', 'develop')
    git(seed, 'checkout', '--quiet', '-b', 'staging', 'main')
    commitFile(seed, 's.txt', 'staging')
    git(seed, 'remote', 'add', 'origin', remote)
    git(seed, 'push', '--quiet', 'origin', 'main', 'develop', 'staging')
    git(remote, 'symbolic-ref', 'HEAD', 'refs/heads/main')
    git(root, 'clone', '--quiet', '--config', 'core.autocrlf=false', remote, work)

    developTip = git(work, 'rev-parse', 'origin/develop')
    stagingTip = git(work, 'rev-parse', 'origin/staging')

    process.env.DEV_ORCHESTRATOR_HOME = root
    fs.writeFileSync(path.join(root, '.env'), 'PORT=3456\n')
    fs.writeFileSync(
      path.join(root, 'workspace.config.json'),
      JSON.stringify({
        schemaVersion: 1,
        jiraBaseUrl: 'https://jira.example.com',
        confluenceBaseUrl: 'https://confluence.example.com',
        aiTasksRoot: path.join(root, 'tasks'),
        defaultBaseBranch: 'origin/staging',
        repos: [{ id: 'be', name: 'sample-be', path: work, matchKeywords: ['[BE]'], baseBranch: 'origin/develop' }],
      }),
    )
    reloadConfig({ rootDir: root, homeDir: root, migrateLegacy: false })
  })

  after(() => {
    if (prevHome === undefined) delete process.env.DEV_ORCHESTRATOR_HOME
    else process.env.DEV_ORCHESTRATOR_HOME = prevHome
    resetConfigCacheForTests()
    if (root) fs.rmSync(root, { recursive: true, force: true })
  })

  it('lists origin/* branches with common base branches first', async () => {
    const result = await validateRepoPath(work)
    assert.equal(result.isGitRepo, true)
    assert.deepEqual(result.remoteBranches.slice(0, 3), ['origin/develop', 'origin/staging', 'origin/main'])
    assert.equal(result.remoteBranches.includes('origin/HEAD'), false)
  })

  it('reports the repo base branch in inspectRepos', async () => {
    const [repo] = await inspectRepos()
    assert.equal(repo?.baseBranch, 'origin/develop')
  })

  it('creates the task branch from the repo base branch when the request has none', async () => {
    git(work, 'checkout', '--quiet', 'main')
    const [result] = await createBranches([{ repoId: 'be', branchName: 'feature/ACME-1-from-repo-base' }])
    assert.equal(result?.status, 'created', result?.message)
    assert.match(result?.message ?? '', /từ origin\/develop/)
    assert.equal(git(work, 'rev-parse', 'HEAD'), developTip)
  })

  it('uses the base branch chosen for this checkout over the repo default', async () => {
    git(work, 'checkout', '--quiet', 'main')
    const [result] = await createBranches([{ repoId: 'be', branchName: 'feature/ACME-2-from-override', baseBranch: 'origin/staging' }])
    assert.equal(result?.status, 'created', result?.message)
    assert.equal(git(work, 'rev-parse', 'HEAD'), stagingTip)
  })

  it('treats a bare name like develop as origin/develop when there is no local branch of that name', async () => {
    git(work, 'checkout', '--quiet', 'main')
    assert.equal(git(work, 'branch', '--list', 'develop'), '')
    const [result] = await createBranches([{ repoId: 'be', branchName: 'feature/ACME-5-bare-name', baseBranch: 'develop' }])
    assert.equal(result?.status, 'created', result?.message)
    assert.match(result?.message ?? '', /từ origin\/develop/)
    assert.equal(git(work, 'rev-parse', 'HEAD'), developTip)
  })

  it('returns a clear error and creates nothing when the base branch does not exist', async () => {
    git(work, 'checkout', '--quiet', 'main')
    const [result] = await createBranches([
      { repoId: 'be', branchName: 'feature/ACME-3-missing-base', baseBranch: 'origin/does-not-exist' },
    ])
    assert.equal(result?.status, 'error')
    assert.match(result?.message ?? '', /Không thấy nhánh gốc origin\/does-not-exist/)
    assert.equal(git(work, 'branch', '--list', 'feature/ACME-3-missing-base'), '')
    assert.equal(git(work, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main')
  })

  it('rejects an unsafe base branch before running any git command', async () => {
    git(work, 'checkout', '--quiet', 'main')
    const [result] = await createBranches([{ repoId: 'be', branchName: 'feature/ACME-4-unsafe-base', baseBranch: '--orphan' }])
    assert.equal(result?.status, 'error')
    assert.equal(result?.log.length, 0)
    assert.equal(git(work, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main')
  })
})
