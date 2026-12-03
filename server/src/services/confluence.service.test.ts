import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { extractConfluencePageId } from './confluence.service'

describe('extractConfluencePageId', () => {
  it('tách pageId từ viewpage.action', () => {
    assert.equal(
      extractConfluencePageId('https://confluence.example.com/pages/viewpage.action?pageId=12345'),
      '12345',
    )
    assert.equal(
      extractConfluencePageId('https://confluence.example.com/pages/viewpage.action?pageId=99&foo=1'),
      '99',
    )
  })

  it('tách pageId từ /spaces/{key}/pages/{id}', () => {
    assert.equal(
      extractConfluencePageId('https://confluence.example.com/spaces/ERP/pages/67890/Nhap+da'),
      '67890',
    )
  })

  it('nhận id thuần và bỏ URL không có pageId', () => {
    assert.equal(extractConfluencePageId('42'), '42')
    assert.equal(extractConfluencePageId('https://confluence.example.com/display/ERP/Some+Page'), null)
  })
})
