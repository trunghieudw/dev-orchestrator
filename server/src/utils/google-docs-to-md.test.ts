import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { extractTaskSectionFromDocMarkdown, googleDocToMarkdown } from './google-docs-to-md'

describe('google-docs-to-md (DO-027)', () => {
  it('converts headings, bullet lists, monospace code blocks, and GFM tables and extracts DO-XXX section', () => {
    const sampleDoc = {
      title: 'Master Spec Document',
      lists: {
        'kix.list1': {
          listProperties: { nestingLevels: [{ glyphType: 'GLYPH_TYPE_UNSPECIFIED' }] },
        },
      },
      body: {
        content: [
          {
            endIndex: 20,
            paragraph: {
              paragraphStyle: { namedStyleType: 'HEADING_1' },
              elements: [{ textRun: { content: 'Product Spec\n' } }],
            },
          },
          {
            endIndex: 55,
            paragraph: {
              paragraphStyle: { namedStyleType: 'HEADING_2' },
              elements: [{ textRun: { content: 'DO-049 — Task Pack Drift Watch\n' } }],
            },
          },
          {
            endIndex: 90,
            paragraph: {
              paragraphStyle: { namedStyleType: 'HEADING_3' },
              elements: [{ textRun: { content: 'Objective\n' } }],
            },
          },
          {
            endIndex: 130,
            paragraph: {
              bullet: { listId: 'kix.list1', nestingLevel: 0 },
              elements: [{ textRun: { content: 'Preserve Execution Notes on pull\n', textStyle: { bold: true } } }],
            },
          },
          {
            endIndex: 165,
            paragraph: {
              elements: [
                {
                  textRun: {
                    content: 'const mode = "supervised"\n',
                    textStyle: { weightedFontFamily: { fontFamily: 'Consolas' } },
                  },
                },
              ],
            },
          },
          {
            endIndex: 210,
            table: {
              tableRows: [
                {
                  tableCells: [
                    { content: [{ paragraph: { elements: [{ textRun: { content: 'Field\n' } }] } }] },
                    { content: [{ paragraph: { elements: [{ textRun: { content: 'Rule\n' } }] } }] },
                  ],
                },
                {
                  tableCells: [
                    { content: [{ paragraph: { elements: [{ textRun: { content: 'AgentMode\n' } }] } }] },
                    { content: [{ paragraph: { elements: [{ textRun: { content: 'supervised\n' } }] } }] },
                  ],
                },
              ],
            },
          },
          {
            endIndex: 250,
            paragraph: {
              paragraphStyle: { namedStyleType: 'HEADING_2' },
              elements: [{ textRun: { content: 'DO-050 — Command Palette\n' } }],
            },
          },
          {
            endIndex: 280,
            paragraph: {
              elements: [{ textRun: { content: 'Next task content\n' } }],
            },
          },
        ],
      },
    }

    const converted = googleDocToMarkdown(sampleDoc)
    assert.equal(converted.title, 'Master Spec Document')
    assert.equal(converted.endIndex, 280)
    assert.match(converted.markdown, /# Product Spec/)
    assert.match(converted.markdown, /## DO-049 — Task Pack Drift Watch/)
    assert.match(converted.markdown, /- \*\*Preserve Execution Notes on pull\*\*/)
    assert.match(converted.markdown, /```\nconst mode = "supervised"\n```/)
    assert.match(converted.markdown, /\| Field \| Rule \|/)

    const section = extractTaskSectionFromDocMarkdown(converted.markdown, 'DO-049')
    assert.ok(section)
    assert.match(section, /## DO-049/)
    assert.match(section, /### Objective/)
    assert.equal(section.includes('DO-050'), false)
  })
})
