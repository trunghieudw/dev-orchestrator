import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright-core'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const repoRoot = path.resolve(__dirname, '..')

const serverEntry = path.join(repoRoot, 'server', 'dist', 'index.js')
const clientIndex = path.join(repoRoot, 'client', 'dist', 'index.html')
const screenshotsDir = path.join(repoRoot, 'assets', 'screenshots')
const socialPreviewHtml = path.join(repoRoot, 'scripts', 'social-preview.html')
const socialPreviewOut = path.join(repoRoot, 'assets', 'brand', 'social-preview.png')

if (!fs.existsSync(serverEntry) || !fs.existsSync(clientIndex)) {
  console.error('[capture-showcase] Missing server/dist/index.js or client/dist/index.html. Run "npm run build" first.')
  process.exit(1)
}

fs.mkdirSync(screenshotsDir, { recursive: true })
fs.mkdirSync(path.dirname(socialPreviewOut), { recursive: true })

async function waitForServer(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url)
      if (res.ok) return
    } catch {
      // Retry until ready
    }
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error(`Timed out waiting for demo server at ${url}`)
}

async function launchSystemBrowser() {
  for (const channel of ['msedge', 'chrome']) {
    try {
      return await chromium.launch({
        channel,
        headless: true,
      })
    } catch {
      // Try next browser channel
    }
  }
  throw new Error('Could not launch Microsoft Edge or Google Chrome via playwright-core.')
}

function reportArtifact(filePath) {
  const sizeKb = (fs.statSync(filePath).size / 1024).toFixed(1)
  const rel = path.relative(repoRoot, filePath).replace(/\\/g, '/')
  console.log(`  [CAPTURED] ${rel} (${sizeKb} KB)`)
}

async function main() {
  const port = 3499
  const baseUrl = `http://127.0.0.1:${port}`
  const demoHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-orch-demo-'))

  const serverChild = spawn(process.execPath, [serverEntry], {
    cwd: repoRoot,
    env: {
      ...process.env,
      PORT: String(port),
      DEV_ORCHESTRATOR_HOME: demoHome,
      DEV_ORCHESTRATOR_DEMO_MODE: 'true',
      JIRA_PAT: '',
      CONFLUENCE_PAT: '',
      POSTMAN_API_KEY: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  let serverLogs = ''
  serverChild.stdout.on('data', (d) => {
    serverLogs += d.toString()
  })
  serverChild.stderr.on('data', (d) => {
    serverLogs += d.toString()
  })

  let browser = null

  try {
    await waitForServer(`${baseUrl}/api/about`)
    browser = await launchSystemBrowser()

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      locale: 'vi-VN',
    })
    const page = await context.newPage()

    // 1. Overview Dashboard (collapse inline checklist & transient alert banners so 7.5h/9h, quick cards, 52-week heatmap, and 4 streak cards all fit in 1440x900)
    await page.goto(baseUrl, { waitUntil: 'networkidle' })
    await page.getByText('Hoạt động 12 tháng', { exact: false }).first().waitFor({ timeout: 10000 })
    await page.getByText('7h 30m', { exact: false }).first().waitFor({ timeout: 10000 })
    const hideChecklistBtn = page.locator('button[aria-label="Ẩn tạm việc hôm nay"]')
    if ((await hideChecklistBtn.count()) > 0) {
      await hideChecklistBtn.first().click()
    }
    await page.evaluate(() => {
      const mainContainer = document.querySelector('main') || document.body
      for (const el of Array.from(mainContainer.querySelectorAll('div.space-y-2\\.5'))) {
        if (el.textContent && el.textContent.includes('Báo cáo sáng')) {
          el.style.display = 'none'
        }
      }
    })
    await page.waitForTimeout(400)
    const shot1 = path.join(screenshotsDir, '01-overview-dashboard.png')
    await page.screenshot({ path: shot1 })
    reportArtifact(shot1)

    // 2. Task Workspace -> ACME-1042 -> API Test & Postman
    await page.locator('button[aria-label="Task Workspace"]').click()
    const acmeInboxBtn = page.locator('.inbox .inbox-item', { hasText: 'ACME-1042' }).first()
    await acmeInboxBtn.waitFor({ timeout: 10000 })
    await acmeInboxBtn.click()
    await page.getByRole('button', { name: 'API Test & Postman' }).waitFor({ timeout: 10000 })
    await page.getByRole('button', { name: 'API Test & Postman' }).click()
    await page.getByText('84ms', { exact: false }).first().waitFor({ timeout: 10000 })
    const apiBody = page.locator('.detail-pane .pane-body').first()
    if ((await apiBody.count()) > 0) {
      await apiBody.evaluate((el) => {
        el.scrollTop = el.scrollHeight
      })
    }
    await page.waitForTimeout(350)
    const shot2 = path.join(screenshotsDir, '02-task-workspace-api.png')
    await page.screenshot({ path: shot2 })
    reportArtifact(shot2)

    // 3. Morning Daily Report
    await page.locator('button[aria-label="Daily Report"]').click()
    await page.getByText('ACME-1042', { exact: false }).first().waitFor({ timeout: 10000 })
    await page.getByText('Git · 3 commits', { exact: false }).first().waitFor({ timeout: 10000 })
    await page.waitForTimeout(350)
    const shot3 = path.join(screenshotsDir, '03-morning-daily-report.png')
    await page.screenshot({ path: shot3 })
    reportArtifact(shot3)

    // 4. Daily Logwork 9h + Floating Note Assistant (#FFFDF8)
    await page.locator('button[aria-label="Daily Logwork"]').click()
    await page.getByText('ACME-1042', { exact: false }).first().waitFor({ timeout: 10000 })
    await page.locator('button[aria-label="Mở Sổ nhớ công việc"]').click()
    await page.getByText('Kiểm tra công thức làm tròn tồn kho', { exact: false }).first().waitFor({ timeout: 10000 })
    await page.waitForTimeout(350)
    const shot4 = path.join(screenshotsDir, '04-logwork-floating-note.png')
    await page.screenshot({ path: shot4 })
    reportArtifact(shot4)

    await context.close()

    // 5. GitHub Social Preview (1280x640, 1x exact)
    const socialContext = await browser.newContext({
      viewport: { width: 1280, height: 640 },
      deviceScaleFactor: 1,
    })
    const socialPage = await socialContext.newPage()
    await socialPage.goto(pathToFileURL(socialPreviewHtml).href, { waitUntil: 'networkidle' })
    await socialPage.waitForTimeout(250)
    await socialPage.screenshot({ path: socialPreviewOut })
    reportArtifact(socialPreviewOut)
    await socialContext.close()
  } catch (error) {
    console.error('[capture-showcase] Failed:', error)
    if (serverLogs) {
      console.error('--- Demo Server Output ---\n' + serverLogs)
    }
    process.exitCode = 1
  } finally {
    if (browser) await browser.close().catch(() => undefined)
    serverChild.kill()
    await new Promise((r) => setTimeout(r, 250))
    fs.rmSync(demoHome, { recursive: true, force: true })
  }
}

await main()
