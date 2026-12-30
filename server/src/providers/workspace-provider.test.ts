import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  assertCloudSyncAllowed,
  CrossProviderSyncBlockedError,
} from './workspace-provider'

describe('workspace-provider barrier (DO-028 / ADR-007)', () => {
  it('blocks cloud sync with 403 CROSS_PROVIDER_SYNC_BLOCKED when workspace is bound to atlassian or unset', () => {
    assert.throws(
      () => assertCloudSyncAllowed({ provider: 'atlassian' }, 'google_workspace'),
      (err: unknown) =>
        err instanceof CrossProviderSyncBlockedError &&
        err.status === 403 &&
        err.code === 'CROSS_PROVIDER_SYNC_BLOCKED',
    )
    assert.throws(
      () => assertCloudSyncAllowed(null, 'google_workspace'),
      (err: unknown) => err instanceof CrossProviderSyncBlockedError && err.status === 403,
    )
  })

  it('blocks cloud sync when originKind is jira, confluence, or atlassian even if workspace is google_workspace', () => {
    for (const forbidden of ['jira', 'confluence', 'atlassian'] as const) {
      assert.throws(
        () => assertCloudSyncAllowed({ provider: 'google_workspace' }, forbidden),
        (err: unknown) =>
          err instanceof CrossProviderSyncBlockedError &&
          err.status === 403 &&
          err.code === 'CROSS_PROVIDER_SYNC_BLOCKED',
      )
    }
  })

  it('allows cloud sync only when workspace is google_workspace and originKind is google_workspace or local', () => {
    assert.doesNotThrow(() => assertCloudSyncAllowed({ provider: 'google_workspace' }, 'google_workspace'))
    assert.doesNotThrow(() => assertCloudSyncAllowed({ provider: 'google_workspace' }, 'local'))
  })
})
