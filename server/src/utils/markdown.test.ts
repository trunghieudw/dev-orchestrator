import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { htmlToMarkdown } from './markdown'

describe('htmlToMarkdown', () => {
  it('chuyển bảng HTML sang bảng GFM', () => {
    const html = `
      <style>body { color: red; }</style>
      <script>alert("x")</script>
      <table>
        <thead><tr><th>A</th><th>B</th></tr></thead>
        <tbody><tr><td>1</td><td>2</td></tr></tbody>
      </table>
    `
    const markdown = htmlToMarkdown(html)
    assert.match(markdown, /\| A \| B \|/)
    assert.match(markdown, /\| --- \| --- \|/)
    assert.match(markdown, /\| 1 \| 2 \|/)
    assert.doesNotMatch(markdown, /color:\s*red/)
    assert.doesNotMatch(markdown, /alert/)
  })
})
