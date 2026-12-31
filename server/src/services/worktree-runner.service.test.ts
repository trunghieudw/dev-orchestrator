import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import {
  assertNoForbiddenAutonomousAction,
  canonicalizePath,
  isSameOrInsidePath,
  listManagedWorktrees,
  prepareIsolatedWorktree,
  removeCleanWorktree,
} from './worktree-runner.service'

function gitSync(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

describe('worktree-runner.service (DO-030 / R-23)', () => {
  const tempDirs: string[] = []

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  function setupTempGitRepo(): { homeDir: string; repoDir: string; baseWorktreeDir: string } {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'wt-runner-')))
    tempDirs.push(root)
    const homeDir = path.join(root, 'home')
    const repoDir = path.join(root, 'demo-repo')
    const baseWorktreeDir = path.join(homeDir, 'worktrees')
    fs.mkdirSync(homeDir, { recursive: true })
    fs.mkdirSync(repoDir, { recursive: true })

    gitSync(repoDir, ['init'])
    gitSync(repoDir, ['config', 'user.email', 'test@example.com'])
    gitSync(repoDir, ['config', 'user.name', 'Test User'])
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# Demo Repo\n', 'utf8')
    gitSync(repoDir, ['add', 'README.md'])
    gitSync(repoDir, ['commit', '-m', 'chore: initial commit'])

    return { homeDir, repoDir, baseWorktreeDir }
  }

  it('tạo, liệt kê và dọn worktree cô lập ngoài repo chính, kèm runtimeHints PORT=0 & DEMO_MODE', async () => {
    const { homeDir, repoDir, baseWorktreeDir } = setupTempGitRepo()
    const repos = [{ id: 'be', name: 'demo-repo', path: repoDir, matchKeywords: [] }]

    const prepared = await prepareIsolatedWorktree({
      taskId: 'ACME-001',
      title: 'Tối ưu chỉ mục FTS',
      homeDirOverride: homeDir,
      worktreeBaseDirOverride: baseWorktreeDir,
      reposOverride: repos,
    })

    assert.equal(prepared.taskId, 'ACME-001')
    assert.equal(prepared.branchName.startsWith('feat/ACME-001-'), true)
    assert.equal(fs.existsSync(prepared.worktreePath), true)
    assert.equal(prepared.runtimeHints.recommendedPort, 0)
    assert.equal(prepared.runtimeHints.demoMode, true)
    assert.equal(prepared.runtimeHints.isolatedHomeDir, path.join(prepared.worktreePath, '.tmp-demo-home'))

    const listed = await listManagedWorktrees({
      homeDirOverride: homeDir,
      worktreeBaseDirOverride: baseWorktreeDir,
      reposOverride: repos,
    })
    assert.equal(listed.length, 1)
    assert.equal(listed[0]?.taskId, 'ACME-001')
    assert.equal(listed[0]?.dirty, false)

    // Bẩn worktree -> cấm xóa (không dùng --force)
    fs.writeFileSync(path.join(prepared.worktreePath, 'untracked.txt'), 'wip', 'utf8')
    await assert.rejects(
      () =>
        removeCleanWorktree({
          taskId: 'ACME-001',
          homeDirOverride: homeDir,
          worktreeBaseDirOverride: baseWorktreeDir,
          reposOverride: repos,
        }),
      /WORKTREE_DIRTY/,
    )

    // Dọn file bẩn -> xóa sạch thành công
    fs.unlinkSync(path.join(prepared.worktreePath, 'untracked.txt'))
    const removed = await removeCleanWorktree({
      taskId: 'ACME-001',
      homeDirOverride: homeDir,
      worktreeBaseDirOverride: baseWorktreeDir,
      reposOverride: repos,
    })
    assert.equal(removed.removed, true)
    assert.equal(fs.existsSync(prepared.worktreePath), false)
  })

  it('chặn path traversal taskId, cấm tạo worktree bên trong repo chính và cấm lệnh push main / --force / branch -D', async () => {
    const { homeDir, repoDir } = setupTempGitRepo()
    const repos = [{ id: 'be', name: 'demo-repo', path: repoDir, matchKeywords: [] }]

    for (const badId of ['../escape', 'ACME/1', 'ACME\\1', 'ACME 1', '..']) {
      await assert.rejects(
        () =>
          prepareIsolatedWorktree({
            taskId: badId,
            homeDirOverride: homeDir,
            reposOverride: repos,
          }),
        /taskId/i,
      )
    }

    await assert.rejects(
      () =>
        prepareIsolatedWorktree({
          taskId: 'ACME-002',
          homeDirOverride: homeDir,
          worktreeBaseDirOverride: path.join(repoDir, '.worktrees'),
          reposOverride: repos,
        }),
      /bên trong thư mục repository chính/i,
    )

    assert.throws(() => assertNoForbiddenAutonomousAction('git push origin main'), /FORBIDDEN_AUTONOMOUS_ACTION/)
    assert.throws(() => assertNoForbiddenAutonomousAction('git push --force'), /FORBIDDEN_AUTONOMOUS_ACTION/)
    assert.throws(() => assertNoForbiddenAutonomousAction('git push origin main --force'), /FORBIDDEN_AUTONOMOUS_ACTION/)
    assert.throws(() => assertNoForbiddenAutonomousAction('--force'), /FORBIDDEN_AUTONOMOUS_ACTION/)
    assert.throws(() => assertNoForbiddenAutonomousAction('git branch -D feat/x'), /FORBIDDEN_AUTONOMOUS_ACTION/)
    assert.throws(() => assertNoForbiddenAutonomousAction('gh pr merge 12'), /FORBIDDEN_AUTONOMOUS_ACTION/)
  })

  it('canonicalizePath và isSameOrInsidePath xử lý chuẩn đường dẫn chưa tồn tại, / vs \\, chữ hoa/thường và không báo giả prefix repo-other', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-canon-'))
    tempDirs.push(root)
    const repoDir = path.join(root, 'repo')
    const siblingDir = path.join(root, 'repo-other')
    fs.mkdirSync(repoDir, { recursive: true })
    fs.mkdirSync(siblingDir, { recursive: true })

    // Đích chưa tồn tại nằm trong thư mục cha tồn tại
    const nonExistentInside = path.join(repoDir, '.worktrees', 'nested', 'ACME-001')
    assert.equal(isSameOrInsidePath(nonExistentInside, repoDir), true)
    assert.equal(isSameOrInsidePath(repoDir, repoDir), true)

    // Không dương giả với prefix giống nhau (repo-other vs repo)
    assert.equal(isSameOrInsidePath(path.join(siblingDir, 'ACME-001'), repoDir), false)

    // Chuẩn hóa / vs \ và chữ hoa/thường ổ đĩa trên Windows
    const forwardSlash = nonExistentInside.replace(/\\/g, '/')
    assert.equal(isSameOrInsidePath(forwardSlash, repoDir), true)
    if (process.platform === 'win32') {
      const flippedDrive = /^[a-z]:/.test(forwardSlash)
        ? `${forwardSlash[0]!.toUpperCase()}${forwardSlash.slice(1)}`
        : `${forwardSlash[0]!.toLowerCase()}${forwardSlash.slice(1)}`
      assert.equal(isSameOrInsidePath(flippedDrive, repoDir), true)
      assert.equal(canonicalizePath(flippedDrive), canonicalizePath(nonExistentInside))
    }
  })
})
