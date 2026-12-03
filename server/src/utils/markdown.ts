import TurndownService from 'turndown'
import { gfm } from 'turndown-plugin-gfm'

function stripConfluenceNoise(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<ac:emoticon\b[^>]*\/>/gi, '')
    .replace(/<img\b[^>]*class="[^"]*(?:emoticon|confluence-embedded-image)[^"]*"[^>]*>/gi, '')
    .replace(/<span\b[^>]*class="[^"]*aui-icon[^"]*"[^>]*>[\s\S]*?<\/span>/gi, '')
}

export function htmlToMarkdown(html: string): string {
  const cleaned = stripConfluenceNoise(html)
  const service = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
    emDelimiter: '*',
  })
  service.use(gfm)
  service.remove(['script', 'style'])
  return service.turndown(cleaned).replace(/\n{3,}/g, '\n\n').trim()
}
