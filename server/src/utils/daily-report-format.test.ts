import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  formatConfluenceColumnHtml,
  formatConfluenceColumnUrls,
  formatMorningStandupText,
} from './daily-report-format'

describe('daily-report-format', () => {
  it('formats Confluence HTML securely escaping HTML characters and prefixing cleanly', () => {
    const html = formatConfluenceColumnHtml({
      prefix: 'Hiếu',
      includeStatus: true,
      includeCommitBullets: true,
      items: [
        {
          issueKey: 'ERP-8194',
          summary: 'Fix <script> & "quote" \'test\'',
          statusName: 'Done',
          jiraUrl: 'https://jira.example.com/browse/ERP-8194',
          commits: [{ subject: '[ERP-8194] - Xử lý <tag> & null' }],
        },
      ],
      customLines: ['Hỗ trợ debug staging', 'Hiếu - Hỗ trợ QC'],
    })

    assert.ok(
      html.includes(
        '<p>Hiếu - <a href="https://jira.example.com/browse/ERP-8194">ERP-8194 - Fix &lt;script&gt; &amp; &quot;quote&quot; &#39;test&#39;</a> <strong>DONE</strong></p>',
      ),
    )
    assert.ok(html.includes('<ul><li>Xử lý &lt;tag&gt; &amp; null</li></ul>'))
    assert.ok(html.includes('<p>Hiếu - Hỗ trợ debug staging</p>'))
    assert.ok(html.includes('<p>Hiếu - Hỗ trợ QC</p>'))
    assert.equal(html.includes('Hiếu - Hiếu -'), false)
    assert.equal(html.includes('<script>'), false)
  })

  it('formats plain Jira URL lines and standup summary cleanly', () => {
    const urls = formatConfluenceColumnUrls({
      prefix: 'Hiếu',
      items: [
        {
          issueKey: 'ERP-7727',
          summary: 'Task done',
          jiraUrl: 'https://jira.example.com/browse/ERP-7727',
        },
      ],
      customLines: ['Review PR'],
    })
    assert.equal(urls, 'Hiếu - https://jira.example.com/browse/ERP-7727\nHiếu - Review PR')

    const standup = formatMorningStandupText({
      reportDate: '2026-12-02',
      previousDate: '2026-12-01',
      reporterPrefix: 'Hiếu',
      yesterdayItems: [
        {
          issueKey: 'ERP-7727',
          summary: 'Done A',
          statusName: 'Done',
          jiraUrl: 'https://jira.example.com/browse/ERP-7727',
        },
      ],
      todayItems: [
        {
          issueKey: 'ERP-8065',
          summary: 'Working B',
          jiraUrl: 'https://jira.example.com/browse/ERP-8065',
        },
      ],
      blockerText: 'Chờ BA confirm',
    })
    assert.match(standup, /1\. Đã làm \(01\/12\):/)
    assert.match(standup, /- ERP-7727 - Done A \[DONE\]/)
    assert.match(standup, /2\. Kế hoạch hôm nay \(02\/12\):/)
    assert.match(standup, /- ERP-8065 - Working B/)
    assert.match(standup, /3\. Khó khăn \/ Cần hỗ trợ:\n- Chờ BA confirm/)
  })
})
