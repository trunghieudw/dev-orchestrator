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
      prefix: 'Alex',
      includeStatus: true,
      includeCommitBullets: true,
      items: [
        {
          issueKey: 'ACME-1042',
          summary: 'Fix <script> & "quote" \'test\'',
          statusName: 'Done',
          jiraUrl: 'https://jira.example.com/browse/ACME-1042',
          commits: [{ subject: '[ACME-1042] - Xử lý <tag> & null' }],
        },
      ],
      customLines: ['Hỗ trợ debug staging', 'Alex - Hỗ trợ QC'],
    })

    assert.ok(
      html.includes(
        '<p>Alex - <a href="https://jira.example.com/browse/ACME-1042">ACME-1042 - Fix &lt;script&gt; &amp; &quot;quote&quot; &#39;test&#39;</a> <strong>DONE</strong></p>',
      ),
    )
    assert.ok(html.includes('<ul><li>Xử lý &lt;tag&gt; &amp; null</li></ul>'))
    assert.ok(html.includes('<p>Alex - Hỗ trợ debug staging</p>'))
    assert.ok(html.includes('<p>Alex - Hỗ trợ QC</p>'))
    assert.equal(html.includes('Alex - Alex -'), false)
    assert.equal(html.includes('<script>'), false)
  })

  it('formats plain Jira URL lines and standup summary cleanly', () => {
    const urls = formatConfluenceColumnUrls({
      prefix: 'Alex',
      items: [
        {
          issueKey: 'ACME-1040',
          summary: 'Task done',
          jiraUrl: 'https://jira.example.com/browse/ACME-1040',
        },
      ],
      customLines: ['Review PR'],
    })
    assert.equal(urls, 'Alex - https://jira.example.com/browse/ACME-1040\nAlex - Review PR')

    const standup = formatMorningStandupText({
      reportDate: '2026-12-02',
      previousDate: '2026-12-01',
      reporterPrefix: 'Alex',
      yesterdayItems: [
        {
          issueKey: 'ACME-1040',
          summary: 'Done A',
          statusName: 'Done',
          jiraUrl: 'https://jira.example.com/browse/ACME-1040',
        },
      ],
      todayItems: [
        {
          issueKey: 'ACME-1048',
          summary: 'Working B',
          jiraUrl: 'https://jira.example.com/browse/ACME-1048',
        },
      ],
      blockerText: 'Chờ BA confirm',
    })
    assert.match(standup, /1\. Đã làm \(01\/12\):/)
    assert.match(standup, /- ACME-1040 - Done A \[DONE\]/)
    assert.match(standup, /2\. Kế hoạch hôm nay \(02\/12\):/)
    assert.match(standup, /- ACME-1048 - Working B/)
    assert.match(standup, /3\. Khó khăn \/ Cần hỗ trợ:\n- Chờ BA confirm/)
  })
})
