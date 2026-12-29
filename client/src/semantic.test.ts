import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { canShowSubtaskBreakdownTab, issueTypeMeta, matchesIssueTypeFilter, subtaskBreakdownTabLabel } from './semantic'

describe('issueTypeMeta', () => {
  it('flags Story / User Story / US as parent container with warning tinted badge', () => {
    for (const raw of ['Story', 'User Story', 'US', 'story']) {
      const meta = issueTypeMeta(raw, false)
      assert.equal(meta.label, 'US (Story)')
      assert.equal(meta.shortLabel, 'US')
      assert.equal(meta.tone, 'warning')
      assert.equal(meta.tier, 'tinted')
      assert.equal(meta.isParentContainer, true)
    }
  })

  it('flags Epic as parent container', () => {
    const meta = issueTypeMeta('Epic', false)
    assert.equal(meta.label, 'Epic')
    assert.equal(meta.isParentContainer, true)
    assert.equal(meta.tone, 'warning')
  })

  it('identifies Sub-task via subtask flag or issueType name', () => {
    const byFlag = issueTypeMeta('Technical Task', true)
    assert.equal(byFlag.shortLabel, 'Sub-task')
    assert.equal(byFlag.isParentContainer, false)
    assert.equal(byFlag.tone, 'info')

    const byName = issueTypeMeta('Sub-task', false)
    assert.equal(byName.label, 'Sub-task')
    assert.equal(byName.shortLabel, 'Sub-task')
    assert.equal(byName.isParentContainer, false)
  })

  it('identifies Bug and Task as directly workable/loggable items', () => {
    const bug = issueTypeMeta('Bug', false)
    assert.equal(bug.label, 'Bug')
    assert.equal(bug.tone, 'danger')
    assert.equal(bug.tier, 'neutral')
    assert.equal(bug.isParentContainer, false)

    const task = issueTypeMeta('Task', false)
    assert.equal(task.label, 'Task')
    assert.equal(task.tone, 'neutral')
    assert.equal(task.isParentContainer, false)
  })

  it('filters workable items vs US/Epic parents via matchesIssueTypeFilter', () => {
    assert.equal(matchesIssueTypeFilter('Story', false, 'all'), true)
    assert.equal(matchesIssueTypeFilter('Story', false, 'workable'), false)
    assert.equal(matchesIssueTypeFilter('Epic', false, 'workable'), false)
    assert.equal(matchesIssueTypeFilter('Sub-task', true, 'workable'), true)
    assert.equal(matchesIssueTypeFilter('Bug', false, 'workable'), true)
    assert.equal(matchesIssueTypeFilter('Task', false, 'workable'), true)

    assert.equal(matchesIssueTypeFilter('Sub-task', true, 'subtask'), true)
    assert.equal(matchesIssueTypeFilter('Task', false, 'subtask'), false)

    assert.equal(matchesIssueTypeFilter('Task', false, 'task_bug'), true)
    assert.equal(matchesIssueTypeFilter('Bug', false, 'task_bug'), true)
    assert.equal(matchesIssueTypeFilter('Sub-task', true, 'task_bug'), false)
    assert.equal(matchesIssueTypeFilter('Story', false, 'task_bug'), false)

    assert.equal(matchesIssueTypeFilter('Story', false, 'parent'), true)
    assert.equal(matchesIssueTypeFilter('Epic', false, 'parent'), true)
    assert.equal(matchesIssueTypeFilter('Bug', false, 'parent'), false)
  })

  it('unlocks Sub-task breakdown tab for Task/Bug while keeping logwork warning strictly on Story/Epic', () => {
    for (const type of ['Story', 'User Story', 'Epic', 'Task', 'Bug']) {
      assert.equal(canShowSubtaskBreakdownTab(type, false), true)
    }
    assert.equal(canShowSubtaskBreakdownTab('Sub-task', true), false)
    assert.equal(canShowSubtaskBreakdownTab('Sub-task', false), false)
    assert.equal(canShowSubtaskBreakdownTab('Technical Task', true), false)

    assert.equal(subtaskBreakdownTabLabel('Story', 0, false), 'Phân rã US')
    assert.equal(subtaskBreakdownTabLabel('Story', 3, false), 'Phân rã US (3)')
    assert.equal(subtaskBreakdownTabLabel('Task', 0, false), 'Sub-task')
    assert.equal(subtaskBreakdownTabLabel('Task', 4, false), 'Sub-task (4)')
    assert.equal(subtaskBreakdownTabLabel('Bug', 2, false), 'Sub-task (2)')

    assert.equal(issueTypeMeta('Task', false).isParentContainer, false)
    assert.equal(issueTypeMeta('Bug', false).isParentContainer, false)
    assert.equal(issueTypeMeta('Story', false).isParentContainer, true)
  })
})
