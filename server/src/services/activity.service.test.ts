import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { activityGridRange, computeActivityOverview, computeTodayBreakdown } from './activity.service'

describe('activityGridRange', () => {
  it('starts on Monday 52 weeks earlier and ends at todayIso', () => {
    // 2026-12-02 is a Wednesday.
    const range = activityGridRange('2026-12-02', 53)
    assert.equal(range.to, '2026-12-02')
    assert.equal(range.from, '2025-12-01')
    const [y, m, d] = range.from.split('-').map(Number)
    assert.equal(new Date(y, m - 1, d).getDay(), 1)
  })
})

describe('computeActivityOverview', () => {
  it('computes 9h workday streaks without breaking on weekends, skipDates, or an unfinished today', () => {
    // 2026-11-26 (Thu), 2026-11-27 (Fri), 2026-11-28/29 (Sat/Sun), 2026-11-30 (Mon), 2026-12-01 (Tue - skip), 2026-12-02 (Wed - today, 4h so far)
    const target = 9 * 3600
    const { summary } = computeActivityOverview({
      from: '2026-11-23',
      to: '2026-12-02',
      today: '2026-12-02',
      targetSeconds: target,
      workDays: [1, 2, 3, 4, 5],
      skipDates: ['2026-12-01'],
      worklogSecondsByDate: {
        '2026-11-23': target,
        '2026-11-24': target,
        '2026-11-25': 4 * 3600,
        '2026-11-26': target,
        '2026-11-27': target,
        '2026-11-30': target,
        '2026-12-02': 4 * 3600,
      },
      gitCommitsByDate: {
        '2026-11-27': { total: 6, byRepo: { be: 4, admin: 2 } },
        '2026-11-30': { total: 2, byRepo: { admin: 2 } },
      },
      notesCountByDate: {
        '2026-12-02': 3,
      },
    })

    assert.equal(summary.longestStreakDays, 3)
    assert.equal(summary.currentStreakDays, 3)
    assert.equal(summary.mostActiveCommitDay?.date, '2026-11-27')
    assert.equal(summary.mostActiveCommitDay?.commitCount, 6)
    assert.equal(summary.mostActiveMonth?.month, '2026-11')
    assert.equal(summary.mostActiveMonth?.workDaysMet, 5)
    assert.equal(summary.totalCommits, 8)
    assert.equal(summary.totalNotes, 3)
  })
})

describe('computeTodayBreakdown', () => {
  const repos = [
    { id: 'be', name: 'backend-repo', matchKeywords: ['[BE]', '[DEV][BE]', '[FS]'] },
    { id: 'admin', name: 'frontend-repo', matchKeywords: ['[FE]', '[DEV][FE]', '[FS]'] },
  ]

  it('attributes worklogs by git repo commits, summary keywords, and logged notes', () => {
    const breakdown = computeTodayBreakdown({
      todayEntries: [
        { issueKey: 'ACME-101', summary: '[DEV][BE] API inventory', timeSpentSeconds: 4 * 3600 },
        { issueKey: 'ACME-102', summary: '[DEV][FE] UI inventory', timeSpentSeconds: 3.5 * 3600 },
        { issueKey: 'ACME-103', summary: 'Trao đổi với BA', timeSpentSeconds: 1.5 * 3600 },
      ],
      repos,
      todayRepoKeys: {
        be: ['ACME-101'],
        admin: ['ACME-102'],
      },
      todayNoteLinkedKeys: new Set(['ACME-103']),
      unloggedNoteSeconds: 1800,
    })

    assert.equal(breakdown.totalLoggedSeconds, 9 * 3600)
    assert.equal(breakdown.unloggedNoteSeconds, 1800)
    assert.deepEqual(
      breakdown.segments.map((s) => ({ id: s.id, percent: s.percent })),
      [
        { id: 'be', percent: 44 },
        { id: 'admin', percent: 39 },
        { id: 'notes', percent: 17 },
      ],
    )
  })
})
