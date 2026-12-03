import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { reloadConfig } from '../config'
import {
  decodeImageDataUrl,
  generateTaskPack,
  renderKickoff,
  renderSpec,
  sanitizeAssetFilename,
  type TaskPackInput,
} from './taskpack.service'

const input: TaskPackInput = {
  issue: {
    key: 'ERP-8194',
    summary: '[DEV][BE] Nhập vật tư từ sản xuất',
    url: 'https://jira.example.com/browse/ERP-8194',
  },
  parent: {
    key: 'ERP-8173',
    summary: '[GSW] Nhập vật tư từ sản xuất',
    url: 'https://jira.example.com/browse/ERP-8173',
  },
  folderKey: 'ERP-8173',
  confluenceDocs: [],
  figmaUrls: ['https://www.figma.com/design/abc/sample'],
  selectedRepos: [
    {
      repoId: 'be',
      branchName: 'feature/ERP-8194-nhap-vat-tu-tu-san-xuat',
      commitPrefix: '[ERP-8194]',
    },
    {
      repoId: 'admin',
      branchName: 'feature/ERP-8268-nhap-vat-tu-tu-san-xuat',
      commitPrefix: '[ERP-8268]',
    },
  ],
  extraNotes: '',
}

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

let configTmpDir = ''

before(async () => {
  configTmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'taskpack-cfg-'))
  await fs.writeFile(path.join(configTmpDir, '.env'), 'PORT=3456\nALLOW_SELF_SIGNED_SSL=true\n', 'utf8')
  await fs.writeFile(
    path.join(configTmpDir, 'workspace.config.json'),
    JSON.stringify({
      schemaVersion: 1,
      jiraBaseUrl: 'https://jira.example.com',
      confluenceBaseUrl: 'https://confluence.example.com',
      aiTasksRoot: path.join(configTmpDir, 'tasks'),
      defaultBaseBranch: 'origin/staging',
      repos: [
        { id: 'be', name: 'sample-be', path: path.join(configTmpDir, 'sample-be'), matchKeywords: ['[BE]', '[DEV][BE]'] },
        { id: 'admin', name: 'sample-admin', path: path.join(configTmpDir, 'sample-admin'), matchKeywords: ['[FE]', '[DEV][FE]'] },
      ],
    }),
    'utf8',
  )
  reloadConfig({ rootDir: configTmpDir, homeDir: configTmpDir, migrateLegacy: false })
})

after(async () => {
  reloadConfig()
  if (configTmpDir) await fs.rm(configTmpDir, { recursive: true, force: true })
})

describe('renderKickoff', () => {
  it('khóa SSOT, nhánh, commit và STOP trước code', () => {
    const markdown = renderKickoff(input, 'ERP-8173', 'origin/staging')
    assert.match(markdown, /@\.ai\/tasks\/ERP-8173\/spec\.md/)
    assert.match(markdown, /origin\/staging/)
    assert.match(markdown, /sample-be/)
    assert.match(markdown, /sample-admin/)
    assert.match(markdown, /feature\/ERP-8194-nhap-vat-tu-tu-san-xuat/)
    assert.match(markdown, /feature\/ERP-8268-nhap-vat-tu-tu-san-xuat/)
    assert.match(markdown, /\[ERP-8194\] - /)
    assert.match(markdown, /\[ERP-8268\] - /)
    assert.match(markdown, /mỗi repo một nhánh/)
    assert.match(markdown, /Phase 1/)
    assert.match(markdown, /Phase 4/)
    assert.match(markdown, /STOP/)
    assert.match(markdown, /plan\.md/)
    assert.match(markdown, /Chỉ giữ đúng file mình sửa/)
    assert.match(markdown, /git cherry-pick/)
  })
})

describe('taskpack image assets & Description', () => {
  it('sanitizes filenames safely without path traversal and deduplicates collisions', () => {
    const used = new Set<string>()
    const first = sanitizeAssetFilename('../../Ảnh lỗi cột tồn kho.png', 'paste', 0, used)
    const second = sanitizeAssetFilename('Ảnh lỗi cột tồn kho.png', 'paste', 1, used)
    assert.equal(first, 'Anh-loi-cot-ton-kho.png')
    assert.equal(second, 'Anh-loi-cot-ton-kho-2.png')

    const buf = decodeImageDataUrl(TINY_PNG_DATA_URL)
    assert.ok(buf.length > 0)
  })

  it('embeds Jira Description inline images & Ctrl+V pasted images into spec.md and writes binary files to assets/', async () => {
    const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'taskpack-assets-test-'))
    try {
      const packInput: TaskPackInput = {
        ...input,
        issue: {
          ...input.issue,
          descriptionMarkdown: 'Mô tả chi tiết lỗi:\n\n![bug](/api/jira/attachments/10293/content)',
        },
        extraNotes: 'Kiểm tra thêm cột đơn vị tính.',
        jiraAttachments: [
          { id: '10293', filename: 'bug-inline.png', selected: true },
          { id: '10294', filename: 'extra-screen.jpg', selected: true },
        ],
        pastedImages: [
          {
            filename: 'paste-01.png',
            caption: 'Ảnh chụp lỗi lệch cột',
            dataBase64: TINY_PNG_DATA_URL,
          },
        ],
        dryRun: false,
      }

      const specPreview = renderSpec(packInput, 'ERP-8173')
      assert.match(specPreview, /\.\/assets\/jira-10293-bug-inline\.png/)
      assert.match(specPreview, /### Hình ảnh đính kèm Jira/)
      assert.match(specPreview, /\.\/assets\/jira-10294-extra-screen\.jpg/)
      assert.match(specPreview, /### Hình ảnh bổ sung \(Ctrl\+V\)/)
      assert.match(specPreview, /Ảnh chụp lỗi lệch cột/)
      assert.match(specPreview, /\.\/assets\/paste-01\.png/)

      const result = await generateTaskPack(packInput, {
        tasksRootOverride: tempRoot,
        fetchJiraAttachmentBinary: async (id) => ({
          buffer: Buffer.from(`mock-jira-${id}`),
          contentType: 'image/png',
          filename: `jira-${id}.png`,
        }),
      })

      assert.equal(result.wrote, true)
      assert.equal(result.savedAssets?.length, 3)
      assert.match(result.kickoffMarkdown, /Hình ảnh tham chiếu \(3 ảnh\)/)

      const pastedStat = await fs.stat(path.join(tempRoot, 'ERP-8173', 'assets', 'paste-01.png'))
      const jiraStat = await fs.stat(path.join(tempRoot, 'ERP-8173', 'assets', 'jira-10293-bug-inline.png'))
      assert.ok(pastedStat.size > 0)
      assert.ok(jiraStat.size > 0)
    } finally {
      await fs.rm(tempRoot, { recursive: true, force: true })
    }
  })
})
