import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  BRANCH_NAME_RE,
  buildDailyLogArgs,
  commitMatchesIssueKey,
  groupDailyCommits,
  isValidBranchName,
  parseDailyGitShortstat,
  parseGitLog,
} from './git.service'

describe('branch name regex', () => {
  it('chấp nhận feature, bugfix, hotfix đúng dạng', () => {
    assert.equal(isValidBranchName('feature/ACME-1040-sync-inventory-batch'), true)
    assert.equal(isValidBranchName('bugfix/ACME-1-a'), true)
    assert.equal(isValidBranchName('hotfix/ABC-10-fix-1'), true)
    assert.match('feature/ACME-1042-sync-inventory-batch', BRANCH_NAME_RE)
  })

  it('chặn breakout và tên lệch chuẩn', () => {
    assert.equal(isValidBranchName('feature/acme-1040-x'), false)
    assert.equal(isValidBranchName('release/ACME-1-x'), false)
    assert.equal(isValidBranchName('feature/ACME-1040'), false)
    assert.equal(isValidBranchName('feature/ACME-1-Slug'), false)
    assert.equal(isValidBranchName('feature/ACME-1-slug; rm -rf /'), false)
    assert.equal(isValidBranchName('feature/ACME-1-slug && calc'), false)
    assert.equal(isValidBranchName('feature/ACME-1-slug\norigin/staging'), false)
  })
})

describe('daily git log', () => {
  it('groups keys, weights changed lines, and strips the issue prefix from the comment', () => {
    const stdout = [
      '[ERP-10] - add daily log',
      '',
      ' 2 files changed, 10 insertions(+), 3 deletions(-)',
      '',
      '[ERP-10] - fix rounding',
      '',
      ' 1 file changed, 4 insertions(+)',
      '',
      'chore without a key',
      '',
      ' 1 file changed, 8 insertions(+)',
      '',
    ].join('\n')
    const grouped = groupDailyCommits(parseDailyGitShortstat(stdout))
    assert.equal(grouped.length, 1)
    assert.equal(grouped[0].issueKey, 'ERP-10')
    assert.equal(grouped[0].commitCount, 2)
    assert.equal(grouped[0].changedLines, 17)
    assert.equal(grouped[0].weight, 2 * 100 + 17)
    assert.equal(grouped[0].suggestedComment, 'add daily log\nfix rounding')
  })

  it('passes author and the day window as exec arguments, not a shell string', () => {
    const args = buildDailyLogArgs('2026-12-02', 'a.b+c@x.com')
    assert.equal(args[0], 'log')
    assert.ok(args.includes('--all'))
    assert.ok(args.includes('--shortstat'))
    assert.ok(args.includes('--author=a\\.b\\+c@x\\.com'))
    assert.ok(args.includes('--since=2026-12-02 00:00:00'))
    assert.ok(args.includes('--until=2026-12-02 23:59:59'))
    assert.equal(args.some((arg) => arg.includes('&&') || arg.includes(';')), false)
  })
})

describe('parseGitLog', () => {
  it('splits hash, iso date, and subject on the first two pipes', () => {
    const commits = parseGitLog('abc1234|2026-12-02 08:30:00 +0700|[ACME-1042] - Fix|extra\n')
    assert.deepEqual(commits, [
      { hash: 'abc1234', date: '2026-12-02 08:30:00 +0700', subject: '[ACME-1042] - Fix|extra' },
    ])
  })
})

describe('commitMatchesIssueKey', () => {
  it('matches exact issue key boundary and rejects numeric prefix collisions like PROJ-10', () => {
    assert.equal(commitMatchesIssueKey('[PROJ-1] - Fix login', 'PROJ-1'), true)
    assert.equal(commitMatchesIssueKey('PROJ-1: Fix login', 'PROJ-1'), true)
    assert.equal(commitMatchesIssueKey('Merge branch feature/PROJ-1-login', 'PROJ-1'), true)
    assert.equal(commitMatchesIssueKey('[PROJ-10] - Unrelated ticket', 'PROJ-1'), false)
    assert.equal(commitMatchesIssueKey('[PROJ-100] - Unrelated ticket', 'PROJ-1'), false)
    assert.equal(commitMatchesIssueKey('MYPROJ-1 - Different project', 'PROJ-1'), false)
  })
})
