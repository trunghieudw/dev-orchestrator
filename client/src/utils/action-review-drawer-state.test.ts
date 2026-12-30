import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type {
  CreateDualMrsResult,
  GitLabMergeRequestInspection,
  ReplaceStagingMrResult,
} from '../types'
import {
  EMPTY_DRAWER_TRANSIENT_GIT_STATE,
  reduceDrawerTransientOnClose,
  reduceDrawerTransientOnIssueChange,
  resolvePersistedDrawerMrLinks,
  type DrawerTransientGitState,
  type PersistedMrLookupSource,
} from './action-review-drawer-state'

function makeMrInspection(
  iid: number,
  sourceBranch: string,
  targetBranch: string,
  draft: boolean,
  state = 'opened',
): GitLabMergeRequestInspection {
  return {
    iid,
    id: 1000 + iid,
    title: `${draft ? 'Draft: ' : ''}[ACME-1042] - API`,
    description: 'MR description',
    state,
    draft,
    webUrl: `https://gitlab.example.com/acme/be/-/merge_requests/${iid}`,
    sourceBranch,
    targetBranch,
    hasConflicts: false,
    mergeStatus: 'can_be_merged',
    mergeCommitSha: null,
    pipeline: null,
    approvalsCount: 0,
    approvalsRequired: 1,
    approved: false,
    unresolvedDiscussionsCount: 0,
  }
}

function makeFakeDualResult(devIid = 101, stgIid = 102): CreateDualMrsResult {
  return {
    ok: true,
    issueKey: 'ACME-1042',
    repoId: 'be',
    projectId: 'acme/be',
    devBranch: 'feature/ACME-1042-api-dev',
    sourceBranch: 'feature/ACME-1042-api',
    devMr: makeMrInspection(devIid, 'feature/ACME-1042-api-dev', 'develop', false),
    stagingMr: makeMrInspection(stgIid, 'feature/ACME-1042-api', 'staging', true),
    jiraCommented: true,
    redactedCount: 0,
    warnings: [],
  }
}

function makeFakeReplaceResult(newIid = 205): ReplaceStagingMrResult {
  return {
    ok: true,
    issueKey: 'ACME-1042',
    repoId: 'be',
    newMr: makeMrInspection(newIid, 'feature/ACME-1042-api-staging', 'staging', true),
    closedOldMr: makeMrInspection(102, 'feature/ACME-1042-api', 'staging', true, 'closed'),
    jiraCommented: true,
    warnings: [],
  }
}

describe('ActionReviewDrawer R-20 lifecycle & persisted MR links', () => {
  it('đóng rồi mở lại drawer trên cùng issueKey xóa sạch kết quả tạm cũ nhưng vẫn giữ link MR thật từ state/manifest', () => {
    const dual = makeFakeDualResult(101, 102)
    const replaced = makeFakeReplaceResult(205)

    // 1. Khi drawer đang mở (open = true), user vừa bấm tạo Dual MRs và Replace Staging MR
    let transient: DrawerTransientGitState = {
      ...EMPTY_DRAWER_TRANSIENT_GIT_STATE,
      dualMrsResult: dual,
      replaceStagingResult: replaced,
    }
    transient = reduceDrawerTransientOnClose(transient, true)
    assert.equal(transient.dualMrsResult?.devMr.iid, 101)
    assert.equal(transient.replaceStagingResult?.newMr.iid, 205)

    // Backend đã lưu MR mới vào state.gitlab & state.manifest qua onRefreshState()
    const refreshedState: PersistedMrLookupSource = {
      gitlab: {
        developMr: dual.devMr,
        stagingMr: replaced.newMr,
      },
      manifest: {
        devMr: {
          iid: 101,
          webUrl: dual.devMr.webUrl,
          sourceBranch: dual.devMr.sourceBranch,
          targetBranch: 'develop',
        },
        stagingMr: {
          iid: 205,
          webUrl: replaced.newMr.webUrl,
          sourceBranch: 'feature/ACME-1042-api-staging',
          targetBranch: 'staging',
          isDraft: true,
        },
      },
    }

    // 2. Đóng drawer (open = false) -> mở lại (open = true) trên CÙNG issueKey ACME-1042
    transient = reduceDrawerTransientOnClose(transient, false)
    transient = reduceDrawerTransientOnClose(transient, true)
    transient = reduceDrawerTransientOnIssueChange(transient, 'ACME-1042', 'ACME-1042')

    assert.equal(transient.dualMrsResult, null)
    assert.equal(transient.replaceStagingResult, null)

    // 3. Link MR thật vẫn giữ nguyên từ state.gitlab (và fallback sang state.manifest khi offline)
    const livePersisted = resolvePersistedDrawerMrLinks(refreshedState)
    assert.equal(livePersisted.developMr?.iid, 101)
    assert.equal(livePersisted.developMr?.webUrl, 'https://gitlab.example.com/acme/be/-/merge_requests/101')
    assert.equal(livePersisted.stagingMr?.iid, 205)
    assert.equal(livePersisted.stagingMr?.sourceBranch, 'feature/ACME-1042-api-staging')
    assert.equal(livePersisted.stagingMr?.draft, true)

    const manifestOnlyPersisted = resolvePersistedDrawerMrLinks({
      gitlab: undefined,
      manifest: refreshedState.manifest,
    })
    assert.equal(manifestOnlyPersisted.developMr?.iid, 101)
    assert.equal(manifestOnlyPersisted.stagingMr?.iid, 205)
    assert.equal(manifestOnlyPersisted.stagingMr?.draft, true)
  })

  it('đổi sang issueKey khác xóa toàn bộ kết quả tạm', () => {
    const populated: DrawerTransientGitState = {
      ...EMPTY_DRAWER_TRANSIENT_GIT_STATE,
      dualMrsResult: makeFakeDualResult(11, 12),
      replaceStagingResult: makeFakeReplaceResult(19),
    }
    const afterSwitch = reduceDrawerTransientOnIssueChange(populated, 'ACME-1042', 'ACME-1043')
    assert.deepEqual(afterSwitch, EMPTY_DRAWER_TRANSIENT_GIT_STATE)
  })
})
