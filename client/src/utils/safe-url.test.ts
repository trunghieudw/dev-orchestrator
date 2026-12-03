import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { toSafeHttpUrl, toSafeImageSrc } from './safe-url'

describe('toSafeHttpUrl', () => {
  it('allows valid http and https URLs', () => {
    assert.equal(
      toSafeHttpUrl('https://jira.company.local/browse/ACME-1042'),
      'https://jira.company.local/browse/ACME-1042',
    )
    assert.equal(
      toSafeHttpUrl('  http://127.0.0.1:8080/api/v1/orders?page=1  '),
      'http://127.0.0.1:8080/api/v1/orders?page=1',
    )
  })

  it('rejects javascript, data, vbscript, file, ftp, and malformed URLs', () => {
    assert.equal(toSafeHttpUrl('javascript:alert(1)'), undefined)
    assert.equal(toSafeHttpUrl('JAVASCRIPT:alert(document.cookie)'), undefined)
    assert.equal(toSafeHttpUrl('  javascript:void(0)  '), undefined)
    assert.equal(toSafeHttpUrl('data:text/html,<script>alert(1)</script>'), undefined)
    assert.equal(toSafeHttpUrl('vbscript:msgbox(1)'), undefined)
    assert.equal(toSafeHttpUrl('file:///C:/Windows/win.ini'), undefined)
    assert.equal(toSafeHttpUrl('ftp://files.company.local/archive.zip'), undefined)
    assert.equal(toSafeHttpUrl(''), undefined)
    assert.equal(toSafeHttpUrl('   '), undefined)
    assert.equal(toSafeHttpUrl('not a url'), undefined)
    assert.equal(toSafeHttpUrl(null), undefined)
    assert.equal(toSafeHttpUrl(undefined), undefined)
  })
})

describe('toSafeImageSrc', () => {
  it('allows http(s), Jira attachment proxy paths, and raster base64 data URIs', () => {
    assert.equal(toSafeImageSrc('https://cdn.example.com/screen.png'), 'https://cdn.example.com/screen.png')
    assert.equal(toSafeImageSrc('/api/jira/attachments/10042/content'), '/api/jira/attachments/10042/content')
    assert.equal(
      toSafeImageSrc('/api/jira/attachments/10042/content?thumb=1'),
      '/api/jira/attachments/10042/content?thumb=1',
    )
    assert.equal(
      toSafeImageSrc('data:image/png;base64,iVBORw0KGgo='),
      'data:image/png;base64,iVBORw0KGgo=',
    )
  })

  it('rejects SVG data URIs, javascript URIs, HTML data URIs, and traversal paths', () => {
    assert.equal(toSafeImageSrc('javascript:alert(1)'), undefined)
    assert.equal(toSafeImageSrc('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='), undefined)
    assert.equal(toSafeImageSrc('data:text/html;base64,PHNjcmlwdD4='), undefined)
    assert.equal(toSafeImageSrc('/api/jira/attachments/../secret/content'), undefined)
    assert.equal(toSafeImageSrc('file:///etc/passwd'), undefined)
  })
})
