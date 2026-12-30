import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import type { AxiosInstance } from 'axios'
import {
  clearGitLabConnectorCache,
  createMergeRequest,
  createRepositoryTag,
  getMergeRequestInspection,
  parseGitRemoteUrl,
  probeGitLabPat,
  resolveGitLabProjectId,
  revertMergeRequest,
} from './gitlab.connector'

function makeFakeGitLabClient(
  handler: (method: 'GET' | 'POST', url: string, body?: unknown) => { status: number; data: unknown },
): () => AxiosInstance {
  return () =>
    ({
      get: async (url: string) => handler('GET', url),
      post: async (url: string, body?: unknown) => handler('POST', url, body),
    }) as unknown as AxiosInstance
}

describe('gitlab.connector (DO-072, DO-073)', () => {
  afterEach(() => {
    clearGitLabConnectorCache()
  })

  it('parseGitRemoteUrl parses SCP SSH, ssh:// custom port, HTTPS, and rejects invalid remotes', () => {
    const scp = parseGitRemoteUrl('git@gitlab.example.com:platform/orders-api.git')
    assert.equal(scp.host, 'gitlab.example.com')
    assert.equal(scp.projectPath, 'platform/orders-api')
    assert.equal(scp.encodedPath, 'platform%2Forders-api')

    const sshCustom = parseGitRemoteUrl('ssh://git@gitlab.example.com:2222/team/sub/admin-web.git')
    assert.equal(sshCustom.host, 'gitlab.example.com')
    assert.equal(sshCustom.port, '2222')
    assert.equal(sshCustom.projectPath, 'team/sub/admin-web')

    const httpsRemote = parseGitRemoteUrl('https://oauth2:tok@gitlab.example.com/team/orders-api.git')
    assert.equal(httpsRemote.host, 'gitlab.example.com')
    assert.equal(httpsRemote.projectPath, 'team/orders-api')

    const httpRemote = parseGitRemoteUrl('http://gitlab.example.com:8080/team/mobile-app')
    assert.equal(httpRemote.host, 'gitlab.example.com')
    assert.equal(httpRemote.port, '8080')
    assert.equal(httpRemote.projectPath, 'team/mobile-app')

    assert.throws(() => parseGitRemoteUrl('not-a-git-remote'), /Không phân tích được/i)
    assert.throws(() => parseGitRemoteUrl('https://gitlab.example.com/../../etc/passwd.git'), /không hợp lệ/i)
    assert.throws(() => parseGitRemoteUrl('git@gitlab.example.com:team/../etc/passwd.git'), /không hợp lệ/i)
  })

  it('probeGitLabPat validates URL protocol and fetches /api/v4/user', async () => {
    await assert.rejects(
      () => probeGitLabPat({ baseUrl: 'ftp://gitlab.example.com', pat: 'glpat-test00000000000', allowSelfSignedSsl: true }),
      /http:\/\/ hoặc https:\/\//,
    )

    const user = await probeGitLabPat({
      baseUrl: 'https://gitlab.example.com/',
      pat: 'glpat-test00000000000',
      allowSelfSignedSsl: true,
      clientFactory: makeFakeGitLabClient((method, url) => {
        assert.equal(method, 'GET')
        assert.equal(url, '/api/v4/user')
        return { status: 200, data: { id: 7, username: 'hieu.dev', name: 'Hieu Dev', web_url: 'https://gitlab.example.com/hieu.dev' } }
      }),
    })
    assert.equal(user.username, 'hieu.dev')
    assert.equal(user.host, 'gitlab.example.com')
  })

  it('resolveGitLabProjectId caches lookups and rejects mismatched remote host', async () => {
    let apiHits = 0
    const clientFactory = makeFakeGitLabClient((_method, url) => {
      apiHits += 1
      assert.equal(url, '/api/v4/projects/platform%2Forders-api')
      return {
        status: 200,
        data: {
          id: 512,
          path_with_namespace: 'platform/orders-api',
          web_url: 'https://gitlab.example.com/platform/orders-api',
          default_branch: 'staging',
        },
      }
    })

    const first = await resolveGitLabProjectId('/tmp/repo', {
      remoteUrlOverride: 'git@gitlab.example.com:platform/orders-api.git',
      baseUrl: 'https://gitlab.example.com',
      pat: 'glpat-test00000000000',
      clientFactory,
    })
    const second = await resolveGitLabProjectId('/tmp/repo', {
      remoteUrlOverride: 'git@gitlab.example.com:platform/orders-api.git',
      baseUrl: 'https://gitlab.example.com',
      pat: 'glpat-test00000000000',
      clientFactory,
    })
    assert.equal(first.projectId, '512')
    assert.equal(second.projectId, '512')
    assert.equal(apiHits, 1)

    await assert.rejects(
      () =>
        resolveGitLabProjectId('/tmp/repo', {
          remoteUrlOverride: 'git@evil.other-host.local:platform/orders-api.git',
          baseUrl: 'https://gitlab.example.com',
          pat: 'glpat-test00000000000',
          clientFactory,
        }),
      /không khớp GitLab URL/,
    )
  })

  it('createMergeRequest prevents duplicate open MR and creates new MR cleanly', async () => {
    const existingRes = await createMergeRequest(
      '512',
      {
        sourceBranch: 'feat/ACME-1042-api',
        targetBranch: 'develop',
        title: '[ACME-1042] API',
        description: 'Body',
      },
      {
        baseUrl: 'https://gitlab.example.com',
        pat: 'glpat-test00000000000',
        clientFactory: makeFakeGitLabClient((method, url) => {
          assert.equal(method, 'GET')
          assert.match(url, /state=opened/)
          return {
            status: 200,
            data: [{ iid: 88, id: 880, title: '[ACME-1042] API', state: 'opened', source_branch: 'feat/ACME-1042-api', target_branch: 'develop', web_url: 'https://gitlab.example.com/p/-/merge_requests/88' }],
          }
        }),
      },
    )
    assert.equal(existingRes.created, false)
    assert.equal(existingRes.mr.iid, 88)

    const createdRes = await createMergeRequest(
      '512',
      {
        sourceBranch: 'feat/ACME-1042-api',
        targetBranch: 'staging',
        title: '[ACME-1042][STG] API',
        description: 'Staging body',
      },
      {
        baseUrl: 'https://gitlab.example.com',
        pat: 'glpat-test00000000000',
        clientFactory: makeFakeGitLabClient((method) => {
          if (method === 'GET') return { status: 200, data: [] }
          return {
            status: 201,
            data: { iid: 89, id: 890, title: '[ACME-1042][STG] API', state: 'opened', source_branch: 'feat/ACME-1042-api', target_branch: 'staging', web_url: 'https://gitlab.example.com/p/-/merge_requests/89' },
          }
        }),
      },
    )
    assert.equal(createdRes.created, true)
    assert.equal(createdRes.mr.iid, 89)
  })

  it('getMergeRequestInspection counts unresolved discussions, approvals and head pipeline; createRepositoryTag & revertMergeRequest work', async () => {
    const inspected = await getMergeRequestInspection('512', 89, {
      baseUrl: 'https://gitlab.example.com',
      pat: 'glpat-test00000000000',
      clientFactory: makeFakeGitLabClient((_method, url) => {
        if (url.endsWith('/approvals')) {
          return { status: 200, data: { approvals_required: 1, approved: true, approved_by: [{ user: { id: 1 } }] } }
        }
        if (url.includes('/discussions')) {
          return {
            status: 200,
            data: [
              { notes: [{ resolvable: true, resolved: false }] },
              { notes: [{ resolvable: true, resolved: true }] },
            ],
          }
        }
        if (url.endsWith('/pipelines')) {
          return { status: 200, data: [] }
        }
        return {
          status: 200,
          data: {
            iid: 89,
            id: 890,
            title: 'Test MR',
            state: 'merged',
            source_branch: 'feat/ACME-1042-api',
            target_branch: 'staging',
            web_url: 'https://gitlab.example.com/p/-/merge_requests/89',
            merge_commit_sha: 'abc123def456',
            head_pipeline: { id: 991, status: 'success', web_url: 'https://gitlab.example.com/p/-/pipelines/991' },
          },
        }
      }),
    })
    assert.equal(inspected.approved, true)
    assert.equal(inspected.approvalsCount, 1)
    assert.equal(inspected.unresolvedDiscussionsCount, 1)
    assert.equal(inspected.pipeline?.status, 'success')

    const tagRes = await createRepositoryTag(
      '512',
      { tagName: 'qc-v1.4.3', ref: 'staging' },
      {
        baseUrl: 'https://gitlab.example.com',
        pat: 'glpat-test00000000000',
        clientFactory: makeFakeGitLabClient((method) => {
          if (method === 'GET') return { status: 404, data: {} }
          return { status: 201, data: { name: 'qc-v1.4.3', commit: { id: 'cafebabe' }, message: 'Release tag qc-v1.4.3' } }
        }),
      },
    )
    assert.equal(tagRes.name, 'qc-v1.4.3')
    assert.equal(tagRes.alreadyExisted, false)

    const revertRes = await revertMergeRequest('512', 89, 'staging', {
      baseUrl: 'https://gitlab.example.com',
      pat: 'glpat-test00000000000',
      clientFactory: makeFakeGitLabClient((method, url) => {
        if (method === 'GET' && url.includes('/merge_requests/89')) {
          return { status: 200, data: { iid: 89, title: 'Bad MR', merge_commit_sha: 'abc123def456' } }
        }
        if (method === 'GET' && url.includes('state=opened')) {
          return { status: 200, data: [] }
        }
        if (method === 'POST' && url.endsWith('/repository/branches')) {
          return { status: 201, data: { name: 'revert-mr-89' } }
        }
        if (method === 'POST' && url.includes('/revert')) {
          return { status: 201, data: { id: 'rev999' } }
        }
        return {
          status: 201,
          data: { iid: 90, id: 900, title: 'Revert "Bad MR"', state: 'opened', source_branch: 'revert-mr-89', target_branch: 'staging', web_url: 'https://gitlab.example.com/p/-/merge_requests/90' },
        }
      }),
    })
    assert.equal(revertRes.mrIid, 90)
    assert.equal(revertRes.revertedCommitSha, 'abc123def456')
  })
})
