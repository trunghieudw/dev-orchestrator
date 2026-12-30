import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { TaskSummary } from '../types'
import { groupInboxTasks, STANDALONE_GROUP_KEY } from './inbox-grouping'

function makeTask(partial: Partial<TaskSummary> & { key: string }): TaskSummary {
  return {
    key: partial.key,
    summary: partial.summary ?? `Summary ${partial.key}`,
    status: partial.status ?? 'To Do',
    statusCategory: partial.statusCategory ?? 'new',
    issueType: partial.issueType ?? 'Sub-task',
    subtask: partial.subtask ?? true,
    priority: null,
    parentKey: partial.parentKey ?? null,
    parentSummary: partial.parentSummary ?? null,
    estimate: partial.estimate ?? '2h',
    updated: partial.updated ?? '2026-12-29T08:00:00.000+0700',
    components: [],
    url: `https://jira.example.com/browse/${partial.key}`,
  }
}

describe('groupInboxTasks', () => {
  it('gom các Sub-task cùng parentKey vào 1 nhóm và nhận diện US cha đang có ở Inbox', () => {
    const us1 = makeTask({
      key: 'ACME-1040',
      summary: 'Checkout Flow v2',
      issueType: 'Story',
      subtask: false,
      parentKey: null,
    })
    const sub1 = makeTask({
      key: 'ACME-1041',
      parentKey: 'ACME-1040',
      parentSummary: 'Checkout Flow v2',
    })
    const sub2 = makeTask({
      key: 'ACME-1042',
      parentKey: 'ACME-1040',
      parentSummary: 'Checkout Flow v2',
    })
    const standalone = makeTask({
      key: 'ACME-1050',
      issueType: 'Bug',
      subtask: false,
      parentKey: null,
    })

    const groups = groupInboxTasks([sub1, us1, standalone, sub2], [us1, sub1, sub2, standalone])

    assert.equal(groups.length, 2)
    assert.equal(groups[0].groupKey, 'ACME-1040')
    assert.equal(groups[0].isStandalone, false)
    assert.equal(groups[0].parentSummary, 'Checkout Flow v2')
    assert.equal(groups[0].parentIssue?.key, 'ACME-1040')
    assert.equal(groups[0].parentVisibleInList, true)
    assert.deepEqual(
      groups[0].items.map((i) => i.key),
      ['ACME-1041', 'ACME-1042'],
    )

    assert.equal(groups[1].groupKey, STANDALONE_GROUP_KEY)
    assert.equal(groups[1].isStandalone, true)
    assert.deepEqual(
      groups[1].items.map((i) => i.key),
      ['ACME-1050'],
    )
  })

  it('vẫn nhận diện US cha đang ở Inbox khi bộ lọc Ẩn US loại US khỏi filteredIssues', () => {
    const us1 = makeTask({
      key: 'ACME-1040',
      summary: 'Checkout Flow v2',
      issueType: 'Story',
      subtask: false,
      parentKey: null,
    })
    const sub1 = makeTask({
      key: 'ACME-1041',
      parentKey: 'ACME-1040',
      parentSummary: 'Checkout Flow v2',
    })

    const groups = groupInboxTasks([sub1], [us1, sub1])

    assert.equal(groups.length, 1)
    assert.equal(groups[0].groupKey, 'ACME-1040')
    assert.equal(groups[0].parentIssue?.key, 'ACME-1040')
    assert.equal(groups[0].parentVisibleInList, false)
    assert.deepEqual(
      groups[0].items.map((i) => i.key),
      ['ACME-1041'],
    )
  })

  it('giữ US không có con trong filteredIssues ở nhóm Độc lập', () => {
    const usOnly = makeTask({
      key: 'ACME-1099',
      summary: 'Standalone Story',
      issueType: 'Story',
      subtask: false,
      parentKey: null,
    })

    const groups = groupInboxTasks([usOnly], [usOnly])
    assert.equal(groups.length, 1)
    assert.equal(groups[0].groupKey, STANDALONE_GROUP_KEY)
    assert.equal(groups[0].items[0].key, 'ACME-1099')
  })
})
