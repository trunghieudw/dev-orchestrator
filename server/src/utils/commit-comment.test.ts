import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildSuggestedComment } from './commit-comment'

describe('buildSuggestedComment', () => {
  it('strips a repeated [KEY] - prefix and drops duplicate subjects', () => {
    const text = buildSuggestedComment(
      ['[ERP-8194] - Fix nhập đá', '[ERP-8194] - Fix nhập đá', '[ERP-8194] - Thêm API'],
      'ERP-8194',
    )
    assert.equal(text, 'Fix nhập đá\nThêm API')
  })
})
