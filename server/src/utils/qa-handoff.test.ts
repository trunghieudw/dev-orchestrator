import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { analyzeQaHandoff, parseGitNumstat } from './qa-handoff'

describe('qa-handoff analyzer', () => {
  it('parses git diff --numstat including binary files and aggregates duplicate paths', () => {
    const parsed = parseGitNumstat([
      '12\t4\tsrc/Application/ImportAppService.cs',
      '-\t-\tassets/logo.png',
      '3\t1\tsrc/Application/ImportAppService.cs',
    ].join('\n'))

    assert.equal(parsed.length, 2)
    assert.deepEqual(parsed[0], {
      path: 'src/Application/ImportAppService.cs',
      added: 15,
      deleted: 5,
      binary: false,
    })
    assert.deepEqual(parsed[1], {
      path: 'assets/logo.png',
      added: 0,
      deleted: 0,
      binary: true,
    })
  })

  it('detects BE+FE scope, migrations, config/permission flags, impacted areas, and formats Jira handoff', () => {
    const report = analyzeQaHandoff({
      taskKey: 'ACME-1042',
      summary: 'Đồng bộ inventory batch từ sản xuất',
      repos: [
        {
          repoId: 'be',
          repoName: 'backend-repo',
          branch: 'feature/ACME-1042-inventory-batch',
          via: 'branch',
          commits: [
            { hash: 'aaa1111', date: '2026-12-02', subject: '[ACME-1042] - Validate trọng lượng inventory batch' },
          ],
          files: [
            { path: 'src/Application/InventoryImportAppService.cs', added: 80, deleted: 12, binary: false },
            { path: 'src/EntityFrameworkCore/Migrations/20261202_AddBatchColumn.cs', added: 40, deleted: 0, binary: false },
            { path: 'src/HttpApi.Host/appsettings.Staging.json', added: 4, deleted: 1, binary: false },
            { path: 'src/Domain/Permissions/InventoryPermissionDefinitionProvider.cs', added: 6, deleted: 0, binary: false },
          ],
          dirtyFiles: [' M src/Application/InventoryImportAppService.cs'],
        },
        {
          repoId: 'admin',
          repoName: 'frontend-repo',
          branch: 'feature/ACME-1042-inventory-batch',
          via: 'branch',
          commits: [
            { hash: 'bbb2222', date: '2026-12-02', subject: '[ACME-1042] - Hiển thị cột inventory batch trên màn hình phiếu nhập' },
          ],
          files: [
            { path: 'src/pages/InventoryImport/CreateModal.tsx', added: 65, deleted: 8, binary: false },
          ],
          dirtyFiles: [],
        },
      ],
    })

    assert.deepEqual(report.scopes, ['BE', 'FE'])
    assert.equal(report.totalFiles, 5)
    assert.equal(report.totalAdded, 195)
    assert.equal(report.totalDeleted, 21)
    assert.equal(report.flags.hasMigrations, true)
    assert.equal(report.flags.hasConfigOrEnv, true)
    assert.equal(report.flags.hasPermissionsOrAuth, true)
    assert.equal(report.flags.hasUncommittedChanges, true)
    assert.ok(report.impactedAreas.includes('API/Service: InventoryImportAppService'))
    assert.ok(report.impactedAreas.includes('Màn hình FE: InventoryImport/CreateModal'))
    assert.match(report.renderedComment, /\[QA Handoff\] ACME-1042 - Đồng bộ inventory batch từ sản xuất/)
    assert.match(report.renderedComment, /Có thay đổi DB Migration \/ SQL/)
    assert.match(report.renderedComment, /Validate trọng lượng inventory batch/)
    assert.match(report.renderedComment, /- \[ \] Kiểm tra chạy DB Migration/)
  })
})
