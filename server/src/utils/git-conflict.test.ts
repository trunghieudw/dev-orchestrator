import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildSuggestedCommands,
  classifyRepoConflict,
  findDirtyOverlap,
  parseAheadBehind,
  parseLegacyMergeTreeOutput,
  parseMergeTreeOutput,
  parsePorcelainPaths,
  parseRecentAuthors,
} from './git-conflict'

describe('git-conflict utilities', () => {
  it('parseAheadBehind parses rev-list --left-right --count cleanly', () => {
    assert.deepEqual(parseAheadBehind('4\t2\n'), { behind: 4, ahead: 2 })
    assert.deepEqual(parseAheadBehind('0 0'), { behind: 0, ahead: 0 })
    assert.deepEqual(parseAheadBehind(''), { behind: 0, ahead: 0 })
  })

  it('parseMergeTreeOutput returns clean on exit 0 and parses multiple conflict types on exit 1', () => {
    const clean = parseMergeTreeOutput('4b825dc642cb6eb9a060e54bf8d69288fbee4904\n', 0)
    assert.deepEqual(clean, { hasConflicts: false, files: [] })

    const conflictedStdout = [
      '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
      'src/Application/OrderAppService.cs',
      'src/Domain/LegacyRule.cs',
      'src/Dto/NewItemDto.cs',
      'src/Application/OrderAppService.cs',
      '',
      'Auto-merging src/Application/OrderAppService.cs',
      'CONFLICT (content): Merge conflict in src/Application/OrderAppService.cs',
      'CONFLICT (modify/delete): src/Domain/LegacyRule.cs deleted in HEAD and modified in origin/staging. Version origin/staging of src/Domain/LegacyRule.cs left in tree.',
      'CONFLICT (add/add): Merge conflict in src/Dto/NewItemDto.cs',
    ].join('\n')

    const parsed = parseMergeTreeOutput(conflictedStdout, 1)
    assert.equal(parsed.hasConflicts, true)
    assert.equal(parsed.files.length, 3)
    assert.equal(parsed.files[0].path, 'src/Application/OrderAppService.cs')
    assert.equal(parsed.files[0].conflictType, 'content')
    assert.equal(parsed.files[1].path, 'src/Domain/LegacyRule.cs')
    assert.equal(parsed.files[1].conflictType, 'modify/delete')
    assert.equal(parsed.files[2].path, 'src/Dto/NewItemDto.cs')
    assert.equal(parsed.files[2].conflictType, 'add/add')
  })

  it('parseLegacyMergeTreeOutput detects blocks with <<<<<<< markers and skips clean blocks', () => {
    const legacyStdout = [
      'merged',
      '  result 100644 aaa111 src/Clean.cs',
      'changed in both',
      '  base   100644 aaa111 src/Application/StockService.cs',
      '  our    100644 bbb222 src/Application/StockService.cs',
      '  their  100644 ccc333 src/Application/StockService.cs',
      '@@ -10,3 +10,7 @@',
      '+<<<<<<< .our',
      '+var a = 1;',
      '+=======',
      '+var a = 2;',
      '+>>>>>>> .their',
      'removed in remote',
      '  base   100644 ddd444 src/OldHelper.cs',
      '  our    100644 eee555 src/OldHelper.cs',
      '+<<<<<<< .our',
      '+// kept',
      '+>>>>>>> .their',
    ].join('\n')

    const parsed = parseLegacyMergeTreeOutput(legacyStdout)
    assert.equal(parsed.hasConflicts, true)
    assert.deepEqual(
      parsed.files.map((item) => ({ path: item.path, conflictType: item.conflictType })),
      [
        { path: 'src/Application/StockService.cs', conflictType: 'content' },
        { path: 'src/OldHelper.cs', conflictType: 'modify/delete' },
      ],
    )
  })

  it('parsePorcelainPaths and findDirtyOverlap handle modified, untracked, renamed, and quoted paths', () => {
    const porcelain = [
      ' M src/Application/ImportAppService.cs',
      '?? src/pages/Stone/NewForm.tsx',
      'R  src/old/OldName.cs -> src/new/NewName.cs',
      ' M "src/docs/File With Spaces.md"',
    ].join('\n')

    const dirty = parsePorcelainPaths(porcelain)
    assert.deepEqual(dirty, [
      'src/Application/ImportAppService.cs',
      'src/pages/Stone/NewForm.tsx',
      'src/new/NewName.cs',
      'src/docs/File With Spaces.md',
    ])

    const overlap = findDirtyOverlap(dirty, [
      'src\\Application\\ImportAppService.cs',
      './src/docs/File With Spaces.md',
      'src/Unrelated.cs',
    ])
    assert.deepEqual(overlap, [
      'src/Application/ImportAppService.cs',
      'src/docs/File With Spaces.md',
    ])
  })

  it('classifyRepoConflict enforces strict 5-level priority order', () => {
    assert.equal(
      classifyRepoConflict({
        targetConflictFiles: [{ path: 'a.cs' }],
        upstreamConflictFiles: [],
        behindUpstream: 2,
        dirtyOverlapFiles: ['b.cs'],
        behindTarget: 5,
      }),
      'conflict',
    )
    assert.equal(
      classifyRepoConflict({
        targetConflictFiles: [],
        upstreamConflictFiles: [{ path: 'u.cs' }],
        behindUpstream: 1,
        dirtyOverlapFiles: [],
        behindTarget: 0,
      }),
      'conflict',
    )
    assert.equal(
      classifyRepoConflict({
        targetConflictFiles: [],
        upstreamConflictFiles: [],
        behindUpstream: 1,
        dirtyOverlapFiles: ['b.cs'],
        behindTarget: 3,
      }),
      'push_diverged',
    )
    assert.equal(
      classifyRepoConflict({
        targetConflictFiles: [],
        upstreamConflictFiles: [],
        behindUpstream: 0,
        dirtyOverlapFiles: ['b.cs'],
        behindTarget: 3,
      }),
      'dirty_risk',
    )
    assert.equal(
      classifyRepoConflict({
        targetConflictFiles: [],
        upstreamConflictFiles: [],
        behindUpstream: 0,
        dirtyOverlapFiles: [],
        behindTarget: 3,
      }),
      'auto_mergeable',
    )
    assert.equal(
      classifyRepoConflict({
        targetConflictFiles: [],
        upstreamConflictFiles: [],
        behindUpstream: 0,
        dirtyOverlapFiles: [],
        behindTarget: 0,
      }),
      'clean',
    )
  })

  it('parseRecentAuthors keeps pipes inside commit subjects and buildSuggestedCommands returns safe commands', () => {
    const authors = parseRecentAuthors(
      'a1b2c3d|Alex Morgan|2 giờ trước|[ACME-1042] Cập nhật validate | fix null\n',
    )
    assert.deepEqual(authors, [
      {
        hash: 'a1b2c3d',
        author: 'Alex Morgan',
        relativeTime: '2 giờ trước',
        subject: '[ACME-1042] Cập nhật validate | fix null',
      },
    ])

    const cmds = buildSuggestedCommands(
      {
        status: 'push_diverged',
        currentBranch: 'bugfix/ACME-1048-fix',
        behindTarget: 2,
        aheadTarget: 1,
        behindUpstream: 1,
        isDirty: false,
        conflictFiles: [],
        upstreamConflictFiles: [],
        branchScope: {
          commitsToTarget: 1,
          filesToTargetCount: 8,
          filesToTarget: ['a.ts'],
          stagingAheadOfDevelop: 2,
          leakWarning: 'origin/staging đang đi trước origin/develop 2 commit',
        },
      },
      'origin/develop',
    )
    assert.ok(cmds.some((c) => c.command === 'git pull --rebase'))
    assert.ok(cmds.some((c) => c.command === 'git fetch origin && git merge origin/develop'))
    assert.ok(cmds.some((c) => c.command === 'git push -u origin bugfix/ACME-1048-fix'))
    assert.ok(cmds.some((c) => c.command.includes('git cherry-pick <commit-hash>')))
  })

  it('decodes Git octal UTF-8 paths for Vietnamese filenames and blocks main/master push suggestions', () => {
    const parsed = parsePorcelainPaths(' M "src/phi\\341\\272\\277u-nh\\341\\272\\255p.ts"\n')
    assert.deepEqual(parsed, ['src/phiếu-nhập.ts'])

    const mainCmds = buildSuggestedCommands(
      {
        status: 'clean',
        currentBranch: 'main',
        behindTarget: 0,
        aheadTarget: 2,
        behindUpstream: 0,
        isDirty: false,
        conflictFiles: [],
        upstreamConflictFiles: [],
        branchScope: null,
      },
      'origin/main',
    )
    assert.equal(mainCmds.some((c) => c.command.includes('git push -u origin main')), false)

    const masterCmds = buildSuggestedCommands(
      {
        status: 'clean',
        currentBranch: 'master',
        behindTarget: 0,
        aheadTarget: 2,
        behindUpstream: 0,
        isDirty: false,
        conflictFiles: [],
        upstreamConflictFiles: [],
        branchScope: null,
      },
      'origin/master',
    )
    assert.equal(masterCmds.some((c) => c.command.includes('git push -u origin master')), false)
  })
})
