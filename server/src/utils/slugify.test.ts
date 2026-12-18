import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildBranchSlug, slugify } from './slugify'

describe('slugify', () => {
  it('bỏ prefix [DEV][BE] và dấu tiếng Việt', () => {
    assert.equal(slugify('[DEV][BE] Đồng bộ phiếu tồn kho theo lô'), 'dong-bo-phieu-ton-kho-theo-lo')
  })

  it('xử lý đ và Đ', () => {
    assert.equal(slugify('Đường đi'), 'duong-di')
    assert.equal(slugify('đặc biệt'), 'dac-biet')
  })

  it('bỏ prefix [FE] [FS] [APP] và ký tự đặc biệt', () => {
    assert.equal(slugify('[DEV][FE] Đổi UI giao diện!'), 'doi-ui-giao-dien')
    assert.equal(slugify('[FS] [APP] Hello, World'), 'hello-world')
    assert.equal(slugify('Ký tự đặc biệt @#%'), 'ky-tu-dac-biet')
  })
})

describe('buildBranchSlug', () => {
  it('rút gọn tiêu đề dài tiếng Việt ở ranh giới từ, bỏ tag thừa và mã issue lặp', () => {
    const slug = buildBranchSlug(
      '[DEV][BE] [ERP-5928] Bổ sung chức năng kiểm tra và đồng bộ lại số lượng tồn kho theo lô cho màn hình nhập kho',
      { issueKey: 'ERP-5931' },
    )
    assert.ok(slug.length <= 36)
    assert.equal(slug.includes('erp-5928'), false)
    assert.equal(slug.includes('chuc-nang'), false)
    assert.equal(slug.startsWith('bo-sung-kiem-tra'), true)
    assert.equal(slug.endsWith('-'), false)
  })

  it('rút gọn tiêu đề tiếng Anh sạch sẽ và hỗ trợ chế độ siêu ngắn (maxLength/maxWords)', () => {
    const standard = buildBranchSlug('[BE] Implement idempotent batch inventory receipt validation and audit log')
    assert.ok(standard.length <= 36)
    assert.equal(standard, 'implement-idempotent-batch-inventory')

    const ultraShort = buildBranchSlug('[BE] Implement idempotent batch inventory receipt validation', {
      maxLength: 22,
      maxWords: 3,
    })
    assert.ok(ultraShort.length <= 22)
    assert.equal(ultraShort, 'implement-idempotent')
  })

  it('giữ nguyên từ khóa ngắn khi tiêu đề vốn đã gọn', () => {
    assert.equal(buildBranchSlug('[BUG] Fix UI login'), 'fix-ui-login')
    assert.equal(buildBranchSlug('[FE] Sửa lỗi hiển thị'), 'sua-loi-hien-thi')
  })

  it('fallback an toàn khi tiêu đề chỉ gồm tag, mã issue hoặc toàn stop-words (không dư dấu -)', () => {
    const onlyTags = buildBranchSlug('[DEV][BE] [ERP-5931] !!!', { issueKey: 'ERP-5931' })
    assert.equal(onlyTags, '')
    assert.equal(`feature/ERP-5931-${onlyTags || 'task'}`, 'feature/ERP-5931-task')

    const onlyStopWords = buildBranchSlug('[DEV][BE] và cho của các trong', { issueKey: 'ERP-5931' })
    assert.ok(onlyStopWords.length > 0)
    assert.equal(onlyStopWords.startsWith('-'), false)
    assert.equal(onlyStopWords.endsWith('-'), false)

    const onlyFillers = buildBranchSlug('[FE] chức năng màn hình', { issueKey: 'ERP-5931' })
    assert.equal(onlyFillers, 'chuc-nang-man-hinh')
  })
})
