import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { defaultLeaderModeConfig } from '../config'
import { getLeaderCapabilities } from '../services/leader-board.service'
import {
  LEADER_QUERY_PERMISSIONS,
  buildMyPermissionsParams,
  evaluateLeaderCapabilities,
  extractProjectKeyFromIssueKey,
  normalizeProjectKey,
} from './leader-permissions'

describe('leader-permissions', () => {
  it('throws when projectKey is missing for /rest/api/2/mypermissions', () => {
    assert.throws(() => buildMyPermissionsParams(''), /projectKey/i)
    assert.throws(() => buildMyPermissionsParams('   '), /projectKey/i)
  })

  it('rejects malformed projectKey values', () => {
    assert.throws(() => buildMyPermissionsParams('invalid key!'), /không hợp lệ/i)
    assert.throws(() => normalizeProjectKey('123BAD'), /không hợp lệ/i)
  })

  it('builds /rest/api/2/mypermissions params with uppercase projectKey and exact 5 permissions', () => {
    const params = buildMyPermissionsParams(' erp ')
    assert.equal(params.projectKey, 'ERP')
    assert.equal(params.permissions, LEADER_QUERY_PERMISSIONS.join(','))
    assert.deepEqual(LEADER_QUERY_PERMISSIONS, [
      'MANAGE_SPRINTS_PERMISSION',
      'START_STOP_SPRINTS_PERMISSION',
      'ADMINISTER_PROJECTS',
      'ASSIGN_ISSUES',
      'EDIT_ALL_WORKLOGS',
    ])
  })

  it('normalizes projectKey and extracts projectKey from issue keys', () => {
    assert.equal(normalizeProjectKey(' erp_core '), 'ERP_CORE')
    assert.equal(normalizeProjectKey(''), '')
    assert.equal(extractProjectKeyFromIssueKey('ACME-1042'), 'ACME')
    assert.equal(extractProjectKeyFromIssueKey('badkey'), '')
  })

  it('R-02 guard: keeps autoDetected=false when only ASSIGN_ISSUES, BULK_CHANGE, or SCHEDULE_ISSUES are true', () => {
    const devOnly = evaluateLeaderCapabilities({
      mode: 'auto',
      projectKey: 'ERP',
      rawPermissions: {
        ASSIGN_ISSUES: { havePermission: true },
        BULK_CHANGE: { havePermission: true },
        SCHEDULE_ISSUES: { havePermission: true },
        MANAGE_SPRINTS_PERMISSION: { havePermission: false },
        START_STOP_SPRINTS_PERMISSION: { havePermission: false },
        ADMINISTER_PROJECTS: { havePermission: false },
        EDIT_ALL_WORKLOGS: { havePermission: false },
      },
      source: 'jira',
    })
    assert.equal(devOnly.autoDetected, false)
    assert.equal(devOnly.effectiveEnabled, false)
    assert.equal(devOnly.permissions.assignIssues, true)
    assert.equal(devOnly.actions.canReassign, true)
    assert.match(devOnly.reason, /ASSIGN_ISSUES/)
  })

  it('sets autoDetected=true when MANAGE_SPRINTS_PERMISSION is granted', () => {
    const cap = evaluateLeaderCapabilities({
      mode: 'auto',
      projectKey: 'ERP',
      rawPermissions: {
        MANAGE_SPRINTS_PERMISSION: { havePermission: true },
        START_STOP_SPRINTS_PERMISSION: { havePermission: false },
        ADMINISTER_PROJECTS: { havePermission: false },
      },
      source: 'jira',
    })
    assert.equal(cap.autoDetected, true)
    assert.equal(cap.effectiveEnabled, true)
  })

  it('sets autoDetected=true when START_STOP_SPRINTS_PERMISSION is granted', () => {
    const cap = evaluateLeaderCapabilities({
      mode: 'auto',
      projectKey: 'ERP',
      rawPermissions: {
        MANAGE_SPRINTS_PERMISSION: { havePermission: false },
        START_STOP_SPRINTS_PERMISSION: { havePermission: true },
        ADMINISTER_PROJECTS: { havePermission: false },
      },
      source: 'jira',
    })
    assert.equal(cap.autoDetected, true)
    assert.equal(cap.effectiveEnabled, true)
  })

  it('sets autoDetected=true when ADMINISTER_PROJECTS is granted and gates dispatch/reassign strictly on ASSIGN_ISSUES', () => {
    const adminNoAssign = evaluateLeaderCapabilities({
      mode: 'auto',
      projectKey: 'ERP',
      rawPermissions: {
        MANAGE_SPRINTS_PERMISSION: { havePermission: false },
        START_STOP_SPRINTS_PERMISSION: { havePermission: false },
        ADMINISTER_PROJECTS: { havePermission: true },
        ASSIGN_ISSUES: { havePermission: false },
      },
      source: 'jira',
    })
    assert.equal(adminNoAssign.autoDetected, true)
    assert.equal(adminNoAssign.effectiveEnabled, true)
    assert.equal(adminNoAssign.permissions.assignIssues, false)
    assert.equal(adminNoAssign.actions.canDispatch, false)
    assert.equal(adminNoAssign.actions.canReassign, false)

    const adminWithAssign = evaluateLeaderCapabilities({
      mode: 'auto',
      projectKey: 'ERP',
      rawPermissions: {
        ADMINISTER_PROJECTS: { havePermission: true },
        ASSIGN_ISSUES: { havePermission: true },
      },
      source: 'jira',
    })
    assert.equal(adminWithAssign.actions.canDispatch, true)
    assert.equal(adminWithAssign.actions.canReassign, true)
  })

  it('honors mode="on" even when Jira permissions are false', () => {
    const cap = evaluateLeaderCapabilities({
      mode: 'on',
      projectKey: 'ERP',
      rawPermissions: {
        ASSIGN_ISSUES: { havePermission: true },
        MANAGE_SPRINTS_PERMISSION: { havePermission: false },
      },
      source: 'jira',
    })
    assert.equal(cap.autoDetected, false)
    assert.equal(cap.effectiveEnabled, true)
  })

  it('honors mode="off" even when Jira admin permissions are true', () => {
    const cap = evaluateLeaderCapabilities({
      mode: 'off',
      projectKey: 'ERP',
      rawPermissions: {
        MANAGE_SPRINTS_PERMISSION: { havePermission: true },
        ADMINISTER_PROJECTS: { havePermission: true },
      },
      source: 'jira',
    })
    assert.equal(cap.autoDetected, true)
    assert.equal(cap.effectiveEnabled, false)
  })

  it('locks action flags gracefully when Jira PAT lacks ASSIGN_ISSUES, TRANSITION_ISSUES, and EDIT_ALL_WORKLOGS', () => {
    const readOnlyCap = evaluateLeaderCapabilities({
      mode: 'on',
      projectKey: 'ERP',
      rawPermissions: {
        MANAGE_SPRINTS_PERMISSION: { havePermission: false },
        START_STOP_SPRINTS_PERMISSION: { havePermission: false },
        ADMINISTER_PROJECTS: { havePermission: false },
        ASSIGN_ISSUES: { havePermission: false },
        EDIT_ALL_WORKLOGS: { havePermission: false },
        TRANSITION_ISSUES: { havePermission: false },
      },
      source: 'jira',
    })
    assert.equal(readOnlyCap.effectiveEnabled, true)
    assert.equal(readOnlyCap.actions.canDispatch, false)
    assert.equal(readOnlyCap.actions.canReassign, false)
    assert.equal(readOnlyCap.actions.canTransition, false)
    assert.equal(readOnlyCap.actions.canEditAllWorklogs, false)
  })

  it('skips /mypermissions probe cleanly when projectKey is unconfigured', async () => {
    let fetchCalls = 0
    const cfg = defaultLeaderModeConfig()
    const res = await getLeaderCapabilities(
      {},
      {
        getLeaderConfig: () => cfg,
        resolveProjectKey: async () => '',
        hasJiraPat: () => true,
        fetchPermissions: async () => {
          fetchCalls += 1
          return {}
        },
      },
    )
    assert.equal(fetchCalls, 0)
    assert.equal(res.source, 'unconfigured')
    assert.equal(res.effectiveEnabled, false)
  })

  it('always passes resolved projectKey to fetchPermissions in getLeaderCapabilities', async () => {
    let fetchedProjectKey = ''
    let fetchedPermsParam = ''
    const cfg = defaultLeaderModeConfig()
    const resolved = await getLeaderCapabilities(
      { projectKey: 'acme' },
      {
        getLeaderConfig: () => cfg,
        resolveProjectKey: async (explicit) => normalizeProjectKey(explicit),
        hasJiraPat: () => true,
        fetchPermissions: async (projectKey, permissionsParam) => {
          fetchedProjectKey = projectKey
          fetchedPermsParam = permissionsParam
          return {
            MANAGE_SPRINTS_PERMISSION: { havePermission: true },
            ASSIGN_ISSUES: { havePermission: true },
          }
        },
      },
    )
    assert.equal(fetchedProjectKey, 'ACME')
    assert.equal(fetchedPermsParam, LEADER_QUERY_PERMISSIONS.join(','))
    assert.equal(resolved.effectiveEnabled, true)
    assert.equal(resolved.source, 'jira')
  })

  it('falls back to error capability state without crashing when Jira returns error', async () => {
    const cfg = defaultLeaderModeConfig()
    cfg.mode = 'auto'
    cfg.projectKey = 'ERP'
    const res = await getLeaderCapabilities(
      {},
      {
        getLeaderConfig: () => cfg,
        resolveProjectKey: async () => 'ERP',
        hasJiraPat: () => true,
        fetchPermissions: async () => {
          throw new Error('Jira 401 Unauthorized')
        },
      },
    )
    assert.equal(res.source, 'error')
    assert.equal(res.autoDetected, false)
    assert.equal(res.effectiveEnabled, false)
    assert.equal(res.error, 'Jira 401 Unauthorized')
  })
})
