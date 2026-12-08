import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BANNER_PRIORITY, bannerChipLabel, selectBanners, type BannerCandidate } from './banner-budget'

type Id = 'live-sync' | 'logwork' | 'due-notes'

function candidates(active: Partial<Record<Id, boolean>>): BannerCandidate<Id>[] {
  return [
    { id: 'logwork', priority: BANNER_PRIORITY.logwork, active: Boolean(active.logwork) },
    { id: 'due-notes', priority: BANNER_PRIORITY.dueNotes, active: Boolean(active['due-notes']) },
    { id: 'live-sync', priority: BANNER_PRIORITY.liveSync, active: Boolean(active['live-sync']) },
  ]
}

describe('selectBanners', () => {
  it('returns nothing for an empty or all-inactive list', () => {
    for (const input of [[], candidates({})]) {
      const budget = selectBanners(input)
      assert.equal(budget.primaryId, null)
      assert.deepEqual(budget.visibleIds, [])
      assert.deepEqual(budget.hiddenIds, [])
      assert.equal(budget.overflowCount, 0)
      assert.equal(bannerChipLabel(budget), null)
    }
  })

  it('shows a single active banner without a chip', () => {
    const budget = selectBanners(candidates({ 'due-notes': true }))
    assert.equal(budget.primaryId, 'due-notes')
    assert.deepEqual(budget.visibleIds, ['due-notes'])
    assert.deepEqual(budget.hiddenIds, [])
    assert.equal(bannerChipLabel(budget), null)
  })

  it('shows only the highest priority when all three are active', () => {
    const budget = selectBanners(candidates({ 'live-sync': true, logwork: true, 'due-notes': true }))
    assert.equal(budget.primaryId, 'live-sync')
    assert.deepEqual(budget.visibleIds, ['live-sync'])
    assert.deepEqual(budget.hiddenIds, ['logwork', 'due-notes'])
    assert.equal(budget.overflowCount, 2)
    assert.equal(bannerChipLabel(budget), '+2 nhắc nhở')
  })

  it('lets LiveSync suppress a top reminder', () => {
    const budget = selectBanners(candidates({ 'live-sync': true, logwork: true }))
    assert.deepEqual(budget.visibleIds, ['live-sync'])
    assert.deepEqual(budget.hiddenIds, ['logwork'])
    assert.equal(bannerChipLabel(budget), '+1 nhắc nhở')
  })

  it('logwork beats due notes when LiveSync is absent', () => {
    const budget = selectBanners(candidates({ logwork: true, 'due-notes': true }))
    assert.equal(budget.primaryId, 'logwork')
    assert.deepEqual(budget.hiddenIds, ['due-notes'])
  })

  it('promotes the next banner when the higher one goes away', () => {
    const before = selectBanners(candidates({ 'live-sync': true, logwork: true, 'due-notes': true }))
    assert.equal(before.primaryId, 'live-sync')
    const afterLiveSync = selectBanners(candidates({ logwork: true, 'due-notes': true }))
    assert.equal(afterLiveSync.primaryId, 'logwork')
    assert.deepEqual(afterLiveSync.hiddenIds, ['due-notes'])
    const afterLogwork = selectBanners(candidates({ 'due-notes': true }))
    assert.equal(afterLogwork.primaryId, 'due-notes')
    assert.deepEqual(afterLogwork.hiddenIds, [])
  })

  it('expanded mode shows every active banner in priority order', () => {
    const budget = selectBanners(candidates({ 'live-sync': true, logwork: true, 'due-notes': true }), true)
    assert.equal(budget.primaryId, 'live-sync')
    assert.deepEqual(budget.visibleIds, ['live-sync', 'logwork', 'due-notes'])
    assert.deepEqual(budget.hiddenIds, [])
    assert.equal(budget.overflowCount, 2)
    assert.equal(bannerChipLabel(budget), 'Thu gọn')
  })

  it('expanded mode with a single banner needs no chip', () => {
    const budget = selectBanners(candidates({ logwork: true }), true)
    assert.deepEqual(budget.visibleIds, ['logwork'])
    assert.equal(bannerChipLabel(budget), null)
  })

  it('keeps input order for equal priorities', () => {
    const input: BannerCandidate[] = [
      { id: 'b', priority: 2, active: true },
      { id: 'a', priority: 2, active: true },
      { id: 'c', priority: 1, active: true },
      { id: 'd', priority: 2, active: false },
    ]
    assert.deepEqual(selectBanners(input, true).visibleIds, ['c', 'b', 'a'])
    assert.deepEqual(selectBanners(input).hiddenIds, ['b', 'a'])
  })

  it('does not mutate the input', () => {
    const input = candidates({ 'live-sync': true, logwork: true })
    const snapshot = JSON.stringify(input)
    selectBanners(input)
    assert.equal(JSON.stringify(input), snapshot)
  })
})
