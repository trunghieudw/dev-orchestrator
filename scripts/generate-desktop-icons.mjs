import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const repoRoot = path.resolve(__dirname, '..')

const brandDir = path.join(repoRoot, 'assets', 'brand', 'public', 'brand')
const lightSvgPath = path.join(brandDir, 'logo-icon-light.svg')
const darkSvgPath = path.join(brandDir, 'logo-icon-dark.svg')
const outDir = path.join(repoRoot, 'desktop', 'assets')

if (!fs.existsSync(lightSvgPath) || !fs.existsSync(darkSvgPath)) {
  throw new Error(`Missing brand SVGs in ${brandDir}`)
}

const lightPathMatch = fs.readFileSync(lightSvgPath, 'utf8').match(/<path[^>]*d="([^"]+)"/)
const darkPathMatch = fs.readFileSync(darkSvgPath, 'utf8').match(/<path[^>]*d="([^"]+)"/)
if (!lightPathMatch || !darkPathMatch) {
  throw new Error('Could not parse SVG path geometry from brand icons.')
}

const lightPathD = lightPathMatch[1]
const darkPathD = darkPathMatch[1]

function buildAppIconHtml(size) {
  const radius = Math.round(size * 0.22)
  const pad = Math.round(size * 0.14)
  const inner = size - pad * 2
  return `<!doctype html>
<html><body style="margin:0;padding:0;background:transparent;overflow:hidden;">
  <svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
    <rect x="0" y="0" width="${size}" height="${size}" rx="${radius}" fill="#111111"/>
    <svg x="${pad}" y="${pad}" width="${inner}" height="${inner}" viewBox="0 0 512 512">
      <path fill="#FFFFFF" fill-rule="evenodd" d="${lightPathD}"/>
    </svg>
  </svg>
</body></html>`
}

function buildTrayIconHtml(size) {
  const radius = Math.round(size * 0.24)
  const pad = Math.round(size * 0.1)
  const inner = size - pad * 2
  return `<!doctype html>
<html><body style="margin:0;padding:0;background:transparent;overflow:hidden;">
  <svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
    <rect x="0.5" y="0.5" width="${size - 1}" height="${size - 1}" rx="${radius}" fill="#FFFFFF" stroke="#D4D4D8" stroke-width="1"/>
    <svg x="${pad}" y="${pad}" width="${inner}" height="${inner}" viewBox="0 0 512 512">
      <path fill="#09090B" fill-rule="evenodd" d="${darkPathD}"/>
    </svg>
  </svg>
</body></html>`
}

function encodePngFramesToIco(frames) {
  const count = frames.length
  const headerSize = 6
  const dirEntrySize = 16
  let offset = headerSize + dirEntrySize * count

  const header = Buffer.alloc(headerSize)
  header.writeUInt16LE(0, 0) // reserved
  header.writeUInt16LE(1, 2) // ICO image type
  header.writeUInt16LE(count, 4)

  const entries = []
  for (const frame of frames) {
    const entry = Buffer.alloc(dirEntrySize)
    entry.writeUInt8(frame.size >= 256 ? 0 : frame.size, 0)
    entry.writeUInt8(frame.size >= 256 ? 0 : frame.size, 1)
    entry.writeUInt8(0, 2) // color palette
    entry.writeUInt8(0, 3) // reserved
    entry.writeUInt16LE(1, 4) // color planes
    entry.writeUInt16LE(32, 6) // bits per pixel
    entry.writeUInt32LE(frame.png.length, 8)
    entry.writeUInt32LE(offset, 12)
    entries.push(entry)
    offset += frame.png.length
  }

  return Buffer.concat([header, ...entries, ...frames.map((f) => f.png)])
}

async function launchBrowser() {
  for (const channel of ['msedge', 'chrome']) {
    try {
      return await chromium.launch({ channel, headless: true })
    } catch {
      // try next browser channel
    }
  }
  return await chromium.launch({ headless: true })
}

fs.mkdirSync(outDir, { recursive: true })
const browser = await launchBrowser()
try {
  const page = await browser.newPage({ viewport: { width: 256, height: 256 }, deviceScaleFactor: 1 })
  const icoSizes = [16, 24, 32, 48, 64, 128, 256]
  const frames = []

  for (const size of icoSizes) {
    await page.setViewportSize({ width: size, height: size })
    await page.setContent(buildAppIconHtml(size))
    const png = await page.screenshot({ type: 'png', omitBackground: true })
    frames.push({ size, png })
  }

  fs.writeFileSync(path.join(outDir, 'icon.ico'), encodePngFramesToIco(frames))

  await page.setViewportSize({ width: 32, height: 32 })
  await page.setContent(buildTrayIconHtml(32))
  const trayPng = await page.screenshot({ type: 'png', omitBackground: true })
  fs.writeFileSync(path.join(outDir, 'tray-icon.png'), trayPng)
} finally {
  await browser.close()
}

console.log('[generate-desktop-icons] Generated desktop/assets/icon.ico and desktop/assets/tray-icon.png')
