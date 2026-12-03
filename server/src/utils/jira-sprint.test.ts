import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { formatJiraDcTimestamp } from './jira-time'
import {
  countRemainingWorkDays,
  groupWorklogsByLocalDate,
  parseSprintValue,
  pickActiveSprint,
  type ParsedSprint,
} from './jira-sprint'

const GREENHOPPER =
  'com.atlassian.greenhopper.service.sprint.Sprint@8f3a1b2[id=123,rapidViewId=7,state=ACTIVE,name=ERP Sprint 21, Q4 (hotfix, v2) — "special" & more,startDate=2026-12-01T00:00:00.000+0700,endDate=2026-12-12T18:00:00.000+0700,completeDate=<null>,activatedDate=2026-12-01T08:15:00.000+0700,sequence=21,goal=Ship ERP, fix commas, and <tags>,autoStartStop=false]'

describe('parseSprintValue', () => {
  it('parses a GreenHopper string when the name and goal contain commas and special characters', () => {
    const sprint = parseSprintValue(GREENHOPPER)
    assert.ok(sprint)
    assert.equal(sprint.id, 123)
    assert.equal(sprint.state, 'ACTIVE')
    assert.equal(sprint.name, 'ERP Sprint 21, Q4 (hotfix, v2) — "special" & more')
    assert.equal(sprint.startDate, '2026-12-01T00:00:00.000+0700')
    assert.equal(sprint.endDate, '2026-12-12T18:00:00.000+0700')
    assert.equal(sprint.goal, 'Ship ERP, fix commas, and <tags>')
  })

  it('turns <null> dates into null and parses a JSON object sprint', () => {
    const fromString = parseSprintValue(
      'com.atlassian.greenhopper.service.sprint.Sprint@1[id=5,state=FUTURE,name=Later,startDate=<null>,endDate=<null>,goal=<null>]',
    )
    assert.deepEqual(fromString, {
      id: 5,
      name: 'Later',
      state: 'FUTURE',
      startDate: null,
      endDate: null,
      goal: null,
    })

    const fromObject = parseSprintValue({
      id: '9',
      name: 'Obj Sprint',
      state: 'ACTIVE',
      startDate: '2026-12-01',
      endDate: '2026-12-14T18:00:00.000+0700',
      goal: 'Ship it',
    })
    assert.deepEqual(fromObject, {
      id: 9,
      name: 'Obj Sprint',
      state: 'ACTIVE',
      startDate: '2026-12-01',
      endDate: '2026-12-14T18:00:00.000+0700',
      goal: 'Ship it',
    })
    assert.equal(parseSprintValue('not a sprint'), null)
    assert.equal(parseSprintValue(null), null)
  })
})

describe('pickActiveSprint', () => {
  const closedLater: ParsedSprint = {
    id: 1,
    name: 'Closed',
    state: 'CLOSED',
    startDate: '2026-12-01',
    endDate: '2026-12-20',
    goal: null,
  }
  const activeEarly: ParsedSprint = {
    id: 2,
    name: 'Active early',
    state: 'active',
    startDate: '2026-11-01',
    endDate: '2026-11-14',
    goal: null,
  }
  const activeLate: ParsedSprint = {
    id: 3,
    name: 'Active late',
    state: 'ACTIVE',
    startDate: '2026-12-01',
    endDate: '2026-12-12',
    goal: null,
  }

  it('prefers ACTIVE even when a closed sprint ends later', () => {
    assert.equal(pickActiveSprint([closedLater, activeEarly])?.id, 2)
  })

  it('picks the latest end date among ACTIVE sprints, otherwise the latest end date', () => {
    assert.equal(pickActiveSprint([activeEarly, activeLate, closedLater])?.id, 3)
    assert.equal(pickActiveSprint([closedLater, { ...activeEarly, state: 'FUTURE' }])?.id, 1)
    assert.equal(pickActiveSprint([]), null)
  })
})

describe('countRemainingWorkDays', () => {
  const workDays = [1, 2, 3, 4, 5]

  it('counts inclusive weekdays and skips weekends and skipDates', () => {
    assert.equal(countRemainingWorkDays('2026-12-02', '2026-12-04', workDays, []), 3)
    assert.equal(countRemainingWorkDays('2026-12-04', '2026-12-07', workDays, []), 2)
    assert.equal(countRemainingWorkDays('2026-12-01', '2026-12-08', workDays, ['2026-12-02']), 5)
    assert.equal(countRemainingWorkDays('2026-12-05', '2026-12-06', workDays, []), 0)
    assert.equal(countRemainingWorkDays('2026-12-08', '2026-12-04', workDays, []), 0)
  })

  it('uses the local calendar day of a timestamp end date', () => {
    const end = formatJiraDcTimestamp(new Date(2026, 11, 4, 18, 0, 0))
    assert.equal(countRemainingWorkDays('2026-12-02', end, workDays, ['2026-12-03']), 2)
  })
})

describe('groupWorklogsByLocalDate', () => {
  it('groups by local date, sums seconds, and sorts entries by started', () => {
    const grouped = groupWorklogsByLocalDate([
      {
        worklogId: '2',
        issueKey: 'ERP-2',
        summary: 'Later, with comma',
        status: 'In Progress',
        timeSpentSeconds: 1800,
        started: '2026-12-02T14:00:00',
        comment: 'afternoon',
        jiraUrl: 'https://jira.example/browse/ERP-2',
      },
      {
        worklogId: '1',
        issueKey: 'ERP-1',
        summary: 'Morning',
        status: 'To Do',
        timeSpentSeconds: 5400,
        started: '2026-12-02T10:15:00',
        comment: 'note',
        jiraUrl: 'https://jira.example/browse/ERP-1',
      },
      {
        worklogId: '3',
        issueKey: 'ERP-3',
        summary: 'Next day',
        status: 'Done',
        timeSpentSeconds: 3600,
        started: '2026-12-03T09:00:00',
        comment: '',
      },
      {
        worklogId: '4',
        issueKey: 'ERP-4',
        summary: 'Skipped',
        status: 'To Do',
        timeSpentSeconds: 60,
        started: null,
        comment: '',
      },
    ])

    assert.deepEqual(Object.keys(grouped).sort(), ['2026-12-02', '2026-12-03'])
    const day = grouped['2026-12-02']
    assert.ok(day)
    assert.equal(day.totalSeconds, 7200)
    assert.deepEqual(
      day.entries.map((entry) => entry.worklogId),
      ['1', '2'],
    )
    assert.equal(day.entries[0]?.ended.startsWith('2026-12-02T11:45:00'), true)
    assert.equal(day.entries[0]?.jiraUrl, 'https://jira.example/browse/ERP-1')
    assert.equal(day.entries[1]?.summary, 'Later, with comma')
    assert.equal(grouped['2026-12-03']?.entries[0]?.jiraUrl, '')
  })
})
