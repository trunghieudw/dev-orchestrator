import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { slugify } from './slugify'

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
