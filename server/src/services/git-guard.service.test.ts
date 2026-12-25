import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, it } from 'node:test'
import { BRANCH_NAME_RE, isValidBranchName } from './git.service'
import {
  abortGitOperation,
  auditBranchContamination,
  auditStagingCommits,
  createConflictBranch,
  createGuardedBranch,
  createStagingConflictBranch,
  evaluatePreUndraftAudit,
  inspectStagingDevelopDependency,
  rebuildCleanBranchV2,
  scanRepoTags,
  syncCherryPickDevBranch,
} from './git-guard.service'
import { createDefaultWorkflowPolicy } from '../utils/workflow-policy'

const execFileAsync = promisify(execFile)
const tempDirs: string[] = []

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(
    'git',
    ['-c', 'commit.gpgSign=false', '-c', 'tag.gpgSign=false', '-c', 'tag.forceSignAnnotated=false', ...args],
    { cwd, windowsHide: true, shell: false },
  )
  return stdout.trim()
}

async function setupEnterpriseGitFixture(): Promise<{ bareDir: string; repoDir: string }> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-orch-git-guard-'))
  tempDirs.push(root)
  const bareDir = path.join(root, 'remote.git')
  const repoDir = path.join(root, 'work')
  fs.mkdirSync(bareDir, { recursive: true })

  await git(bareDir, ['init', '--bare'])
  await execFileAsync('git', ['clone', bareDir, repoDir], { windowsHide: true, shell: false })
  await git(repoDir, ['config', 'user.email', 'tester@acme.local'])
  await git(repoDir, ['config', 'user.name', 'ACME Tester'])
  await git(repoDir, ['config', 'commit.gpgSign', 'false'])
  await git(repoDir, ['config', 'tag.gpgSign', 'false'])
  await git(repoDir, ['config', 'tag.forceSignAnnotated', 'false'])

  // Create initial staging branch + tag v2026.12.10
  await git(repoDir, ['checkout', '-b', 'staging'])
  fs.writeFileSync(path.join(repoDir, 'app.txt'), 'base line 1\nbase line 2\n', 'utf8')
  await git(repoDir, ['add', '.'])
  await git(repoDir, ['commit', '-m', 'chore: initial staging baseline'])
  await git(repoDir, ['tag', '-m', 'Release v2026.12.10', 'v2026.12.10'])
  await git(repoDir, ['push', '-u', 'origin', 'staging'])
  await git(repoDir, ['push', 'origin', 'v2026.12.10'])

  // Create develop branch from staging + another feature commit not on staging
  await git(repoDir, ['checkout', '-b', 'develop', 'staging'])
  fs.writeFileSync(path.join(repoDir, 'other-dev.txt'), 'other feature on develop\n', 'utf8')
  await git(repoDir, ['add', '.'])
  await git(repoDir, ['commit', '-m', 'feat(ACME-900): unrelated develop feature'])
  await git(repoDir, ['push', '-u', 'origin', 'develop'])

  await git(repoDir, ['checkout', 'staging'])
  return { bareDir, repoDir }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('git-guard.service & BRANCH_NAME_RE', () => {
  it('BRANCH_NAME_RE hỗ trợ tương thích ngược và tiền tố/hậu tố mới', () => {
    assert.equal(BRANCH_NAME_RE.test('feature/ACME-1042-legacy-name'), true)
    assert.equal(isValidBranchName('feat/ACME-1042-short-name'), true)
    assert.equal(isValidBranchName('fix/ACME-1042-bug-fix-develop'), true)
    assert.equal(isValidBranchName('feat/ACME-1042-short-name-v2'), true)
    assert.equal(isValidBranchName('invalid/ACME-1042-test'), false)
  })

  it('tạo nhánh feat sạch từ origin/staging, nhánh hotfix từ Prod tag và chặn working tree bẩn', async () => {
    const { repoDir } = await setupEnterpriseGitFixture()
    const policy = { ...createDefaultWorkflowPolicy(), enabled: true }

    // Tag QC on staging
    await git(repoDir, ['tag', '-m', 'QC release 1.4.2', 'qc-v1.4.2'])
    const tagScan = await scanRepoTags(repoDir, { fetch: false, policy })
    assert.equal(tagScan.latestQcTag, 'qc-v1.4.2')
    assert.equal(tagScan.previousStableProdTag, 'v2026.12.10')

    // Dirty tree stops cleanly
    fs.writeFileSync(path.join(repoDir, 'dirty.txt'), 'uncommitted\n', 'utf8')
    const dirtyRes = await createGuardedBranch({
      repoPath: repoDir,
      branchName: 'feat/ACME-1042-receipts',
      fetch: false,
      policy,
    })
    assert.equal(dirtyRes.status, 'dirty')
    fs.unlinkSync(path.join(repoDir, 'dirty.txt'))

    // Create normal feat branch from origin/staging (not develop!)
    const created = await createGuardedBranch({
      repoPath: repoDir,
      branchName: 'feat/ACME-1042-receipts',
      fetch: true,
      policy,
    })
    assert.equal(created.status, 'created')
    assert.equal(created.baseRef, 'origin/staging')
    assert.equal(created.contamination?.clean, true)
    const developHead = await git(repoDir, ['rev-parse', 'origin/develop'])
    const taskBase = await git(repoDir, ['merge-base', 'HEAD', 'origin/develop'])
    assert.notEqual(taskBase, developHead)

    // Hotfix created strictly from Prod tag
    const hotfix = await createGuardedBranch({
      repoPath: repoDir,
      branchName: 'hotfix/ACME-1099-urgent',
      isHotfix: true,
      fetch: false,
      policy,
    })
    assert.equal(hotfix.status, 'created')
    assert.equal(hotfix.baseRef, 'v2026.12.10')
  })

  it('auditBranchContamination không báo giả khi staging merge vào develop hoặc task sạch đã merge vào develop, nhưng bắt chuẩn khi nhánh nhiễm develop', async () => {
    const { repoDir } = await setupEnterpriseGitFixture()
    const policy = { ...createDefaultWorkflowPolicy(), enabled: true }

    // 1. Clean branch from staging -> commit C1
    await createGuardedBranch({ repoPath: repoDir, branchName: 'feat/ACME-1042-clean', fetch: false, policy })
    fs.writeFileSync(path.join(repoDir, 'task-clean.txt'), 'my task change\n', 'utf8')
    await git(repoDir, ['add', '.'])
    await git(repoDir, ['commit', '-m', 'feat: add ACME-1042 clean implementation'])

    // False-positive guard: merge staging into develop AND merge clean feature into develop
    await git(repoDir, ['checkout', 'develop'])
    await git(repoDir, ['merge', '--no-ff', 'origin/staging', '-m', 'Merge branch staging into develop'])
    await git(repoDir, ['merge', '--no-ff', 'feat/ACME-1042-clean', '-m', 'Merge feat/ACME-1042-clean into develop'])
    await git(repoDir, ['push', 'origin', 'develop'])
    await git(repoDir, ['checkout', 'feat/ACME-1042-clean'])

    const cleanAudit = await auditBranchContamination(repoDir, 'feat/ACME-1042-clean', policy)
    assert.equal(cleanAudit.clean, true)
    assert.equal(cleanAudit.reason, 'clean')

    // 2. Branched directly off develop -> should detect contamination
    await git(repoDir, ['checkout', '-b', 'feat/ACME-1043-from-dev', 'origin/develop'])
    fs.writeFileSync(path.join(repoDir, 'from-dev.txt'), 'work on top of develop\n', 'utf8')
    await git(repoDir, ['add', '.'])
    await git(repoDir, ['commit', '-m', 'feat: ACME-1043 commit'])
    const branchedAudit = await auditBranchContamination(repoDir, 'feat/ACME-1043-from-dev', policy)
    assert.equal(branchedAudit.clean, false)
    assert.equal(branchedAudit.reason, 'branched_from_develop')
    assert.ok(branchedAudit.suspiciousCommits.length >= 1)

    // 3. Branch created cleanly from staging, then mistakenly merged origin/develop -> detect & rebuild clean -v2!
    await createGuardedBranch({ repoPath: repoDir, branchName: 'feat/ACME-1044-polluted', fetch: false, policy })
    fs.writeFileSync(path.join(repoDir, 'feature-1044.txt'), 'clean task commit\n', 'utf8')
    await git(repoDir, ['add', '.'])
    await git(repoDir, ['commit', '-m', 'feat: ACME-1044 own work'])
    await git(repoDir, ['merge', '--no-edit', 'origin/develop'])

    const pollutedAudit = await auditBranchContamination(repoDir, 'feat/ACME-1044-polluted', policy)
    assert.equal(pollutedAudit.clean, false)
    assert.equal(pollutedAudit.reason, 'develop_merged')
    assert.equal(pollutedAudit.recommendedAction, 'rebuild_v2')

    const rebuilt = await rebuildCleanBranchV2({
      repoPath: repoDir,
      sourceBranch: 'feat/ACME-1044-polluted',
      fetch: false,
      policy,
    })
    assert.equal(rebuilt.status, 'rebuilt_clean')
    assert.equal(rebuilt.v2Branch, 'feat/ACME-1044-polluted-v2')
    assert.equal(rebuilt.appliedCommits.length, 1)

    const v2Audit = await auditBranchContamination(repoDir, rebuilt.v2Branch, policy)
    assert.equal(v2Audit.clean, true)

    const stagingAudit = await auditStagingCommits(repoDir, {
      branchName: rebuilt.v2Branch,
      expectedIssueKey: 'ACME-1044',
      policy,
    })
    assert.equal(stagingAudit.clean, true)
    assert.equal(stagingAudit.commits.length, 1)
  })

  it('tạo nhánh -develop dừng an toàn khi có conflict thật để IDE xử lý, và abortGitOperation dọn sạch', async () => {
    const { repoDir } = await setupEnterpriseGitFixture()
    const policy = { ...createDefaultWorkflowPolicy(), enabled: true }

    // Put a conflicting change on develop in app.txt
    await git(repoDir, ['checkout', 'develop'])
    fs.writeFileSync(path.join(repoDir, 'app.txt'), 'develop line 1\nbase line 2\n', 'utf8')
    await git(repoDir, ['add', '.'])
    await git(repoDir, ['commit', '-m', 'feat: modify app.txt on develop'])
    await git(repoDir, ['push', 'origin', 'develop'])

    // Branch cleanly from staging and modify same line in app.txt
    await createGuardedBranch({ repoPath: repoDir, branchName: 'feat/ACME-1045-conflict', fetch: false, policy })
    fs.writeFileSync(path.join(repoDir, 'app.txt'), 'task 1045 line 1\nbase line 2\n', 'utf8')
    await git(repoDir, ['add', '.'])
    await git(repoDir, ['commit', '-m', 'feat: ACME-1045 modify app.txt'])

    const conflictRes = await createConflictBranch({
      repoPath: repoDir,
      sourceBranch: 'feat/ACME-1045-conflict',
      fetch: false,
      policy,
    })
    assert.equal(conflictRes.status, 'conflict_ready_for_ide')
    assert.equal(conflictRes.conflictBranch, 'feat/ACME-1045-conflict-develop')
    assert.ok(conflictRes.conflictedFiles.includes('app.txt'))

    // Safe abort leaves branch ready & conflict cleared
    const aborted = await abortGitOperation(repoDir)
    assert.equal(aborted.status, 'aborted')
    assert.equal(aborted.abortedType, 'merge')
    assert.equal(aborted.cleanAfterAbort, true)
  })

  it('kiểm phụ thuộc, cherry-pick -dev (lần đầu + Re-Open sync) và dừng an toàn khi conflict', async () => {
    const { repoDir } = await setupEnterpriseGitFixture()
    const policy = { ...createDefaultWorkflowPolicy(), enabled: true, workflowMode: 'diverged_dev_draft' as const }

    // Put another ticket's commit on develop in shared.txt
    await git(repoDir, ['checkout', 'develop'])
    fs.writeFileSync(path.join(repoDir, 'shared.txt'), 'ticket ACME-1000 on develop\n', 'utf8')
    await git(repoDir, ['add', '.'])
    await git(repoDir, ['commit', '-m', '[ACME-1000] - add shared feature on develop'])
    await git(repoDir, ['push', 'origin', 'develop'])

    const depCheck = await inspectStagingDevelopDependency(repoDir, { files: ['shared.txt'], fetch: false, policy })
    assert.equal(depCheck.hasDivergence, true)
    assert.ok(depCheck.changedFiles.some((f) => f.path === 'shared.txt'))
    assert.ok(depCheck.developOnlyCommits.some((c) => c.subject.includes('ACME-1000')))

    // Create base branch from staging with 2 commits
    await createGuardedBranch({ repoPath: repoDir, branchName: 'feature/ACME-1060-cherry', fetch: false, policy })
    fs.writeFileSync(path.join(repoDir, 'f1.txt'), 'commit 1\n', 'utf8')
    await git(repoDir, ['add', '.'])
    await git(repoDir, ['commit', '-m', '[ACME-1060] - step 1'])

    fs.writeFileSync(path.join(repoDir, 'f2.txt'), 'commit 2\n', 'utf8')
    await git(repoDir, ['add', '.'])
    await git(repoDir, ['commit', '-m', '[ACME-1060] - step 2'])

    // Initial sync creates feature/ACME-1060-cherry-dev from origin/develop & picks 2 commits
    const firstSync = await syncCherryPickDevBranch({
      repoPath: repoDir,
      sourceBranch: 'feature/ACME-1060-cherry',
      fetch: false,
      policy,
    })
    assert.equal(firstSync.status, 'synced')
    assert.equal(firstSync.devBranch, 'feature/ACME-1060-cherry-dev')
    assert.equal(firstSync.appliedCommits.length, 2)

    // Re-Open Bug fix on base branch -> Sync -dev only picks the new commit!
    await git(repoDir, ['checkout', 'feature/ACME-1060-cherry'])
    fs.writeFileSync(path.join(repoDir, 'f3.txt'), 'bugfix commit 3\n', 'utf8')
    await git(repoDir, ['add', '.'])
    await git(repoDir, ['commit', '-m', '[ACME-1060] - fix reopen bug'])

    const reopenSync = await syncCherryPickDevBranch({
      repoPath: repoDir,
      sourceBranch: 'feature/ACME-1060-cherry',
      fetch: false,
      policy,
    })
    assert.equal(reopenSync.status, 'synced')
    assert.equal(reopenSync.appliedCommits.length, 1)
    assert.equal(reopenSync.skippedCommits.length, 2)

    // Conflict during cherry-pick stops cleanly & preserves CONFLICT_IN_PROGRESS
    await git(repoDir, ['checkout', 'feature/ACME-1060-cherry'])
    fs.writeFileSync(path.join(repoDir, 'shared.txt'), 'task 1060 conflicting edit\n', 'utf8')
    await git(repoDir, ['add', '.'])
    await git(repoDir, ['commit', '-m', '[ACME-1060] - edit shared.txt'])

    const conflictSync = await syncCherryPickDevBranch({
      repoPath: repoDir,
      sourceBranch: 'feature/ACME-1060-cherry',
      fetch: false,
      policy,
    })
    assert.equal(conflictSync.status, 'conflict')
    assert.ok(conflictSync.conflictedFiles.includes('shared.txt'))

    const aborted = await abortGitOperation(repoDir)
    assert.equal(aborted.status, 'aborted')
    assert.equal(aborted.cleanAfterAbort, true)
  })

  it('tạo nhánh -staging và Pre-Undraft Audit (4a/4b/4c) bắt được commit thiếu & file lệch với develop', async () => {
    const { repoDir } = await setupEnterpriseGitFixture()
    const policy = { ...createDefaultWorkflowPolicy(), enabled: true, workflowMode: 'diverged_dev_draft' as const }

    // Put ticket ACME-1061 commit on develop in shared.txt, and a partial commit for ACME-1062 missing on staging
    await git(repoDir, ['checkout', 'develop'])
    fs.writeFileSync(path.join(repoDir, 'shared.txt'), 'from ACME-1061 on develop\n', 'utf8')
    await git(repoDir, ['add', '.'])
    await git(repoDir, ['commit', '-m', '[ACME-1061] - develop-only change in shared.txt'])
    fs.writeFileSync(path.join(repoDir, 'missing.txt'), 'only on develop for ACME-1062\n', 'utf8')
    await git(repoDir, ['add', '.'])
    await git(repoDir, ['commit', '-m', '[ACME-1062] - forgot to keep on base branch'])
    await git(repoDir, ['push', 'origin', 'develop'])

    // Create base branch from staging touching shared.txt
    await createGuardedBranch({ repoPath: repoDir, branchName: 'feature/ACME-1062-audit', fetch: false, policy })
    fs.writeFileSync(path.join(repoDir, 'shared.txt'), 'from ACME-1062 on base\n', 'utf8')
    await git(repoDir, ['add', '.'])
    await git(repoDir, ['commit', '-m', '[ACME-1062] - base branch commit'])

    const auditBlocked = await evaluatePreUndraftAudit(repoDir, {
      branchName: 'feature/ACME-1062-audit',
      expectedIssueKey: 'ACME-1062',
      repoStack: 'dotnet',
      policy,
    })
    assert.equal(auditBlocked.readyToUndraft, false)
    assert.equal(auditBlocked.missingOnStagingFromDevelop.length, 1)
    assert.ok(auditBlocked.stagingVsDevelopDiffs.some((d) => d.path === 'shared.txt'))
    assert.ok(auditBlocked.stackReminders.some((r) => r.includes('dotnet ef migrations')))

    // Also test -staging conflict branch creation cleanly
    const stgBranchRes = await createStagingConflictBranch({
      repoPath: repoDir,
      sourceBranch: 'feature/ACME-1062-audit',
      fetch: false,
      policy,
    })
    assert.equal(stgBranchRes.status, 'created')
    assert.equal(stgBranchRes.stagingConflictBranch, 'feature/ACME-1062-audit-staging')
  })

  it('lọc đúng commit riêng qua commitShas khi nhánh gốc tách từ ticket phụ thuộc', async () => {
    const { repoDir } = await setupEnterpriseGitFixture()
    const policy = { ...createDefaultWorkflowPolicy(), enabled: true, workflowMode: 'diverged_dev_draft' as const }

    // Dependent ticket branch from staging
    await createGuardedBranch({ repoPath: repoDir, branchName: 'feature/ACME-2001-dep', fetch: false, policy })
    fs.writeFileSync(path.join(repoDir, 'dep.txt'), 'dep work\n', 'utf8')
    await git(repoDir, ['add', '.'])
    await git(repoDir, ['commit', '-m', '[ACME-2001] - dependent commit'])

    // Task branch created from dependent ticket branch
    await git(repoDir, ['checkout', '-b', 'feature/ACME-2002-child', 'feature/ACME-2001-dep'])
    fs.writeFileSync(path.join(repoDir, 'child.txt'), 'child work\n', 'utf8')
    await git(repoDir, ['add', '.'])
    await git(repoDir, ['commit', '-m', '[ACME-2002] - child commit'])
    const childSha = (await git(repoDir, ['rev-parse', 'HEAD'])).trim()

    // Sync -dev with explicit commitShas (only childSha, skipping ACME-2001 commit)
    const syncRes = await syncCherryPickDevBranch({
      repoPath: repoDir,
      sourceBranch: 'feature/ACME-2002-child',
      baseRef: 'feature/ACME-2001-dep',
      commitShas: [childSha],
      fetch: false,
      policy,
    })
    assert.equal(syncRes.status, 'synced')
    assert.equal(syncRes.devBranch, 'feature/ACME-2002-child-dev')
    assert.deepEqual(syncRes.appliedCommits, [childSha])
    assert.equal(fs.existsSync(path.join(repoDir, 'child.txt')), true)
    assert.equal(fs.existsSync(path.join(repoDir, 'dep.txt')), false)
  })
})
