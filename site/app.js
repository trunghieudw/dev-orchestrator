(() => {
  const REPO = 'trunghieudw/dev-orchestrator'
  const RELEASES_URL = `https://github.com/${REPO}/releases/latest`
  const CERT_SCRIPT_REPO_URL = `https://github.com/${REPO}/blob/main/scripts/install-cert.ps1`
  const RELEASE_CACHE_KEY = 'do_latest_release_cache_v1'
  const RELEASE_CACHE_TTL_MS = 15 * 60 * 1000

  const SHOTS = [
    {
      src: './assets/screenshots/01-overview-dashboard.png',
      en: 'Overview Dashboard — Daily 9h progress, 52-week activity heatmap, and morning action banner.',
      vi: 'Tổng quan — Tiến độ logwork 9h trong ngày, biểu đồ nhiệt 52 tuần và thanh nhắc việc buổi sáng.',
    },
    {
      src: './assets/screenshots/02-task-workspace-api.png',
      en: 'Task Workspace — Task Pack, Git branch management, Swagger diff discovery & Postman v2.1.',
      vi: 'Task Workspace — Xuất Task Pack, tạo nhánh Git, quét Swagger theo git diff & xuất Postman v2.1.',
    },
    {
      src: './assets/screenshots/03-morning-daily-report.png',
      en: 'Morning Daily Report — Yesterday Jira + Git summary, today bug/task triage & Confluence copy.',
      vi: 'Báo cáo sáng — Tổng hợp Jira + Git hôm qua, chọn task/bug hôm nay và copy dán mượt vào Confluence.',
    },
    {
      src: './assets/screenshots/04-logwork-floating-note.png',
      en: 'Daily Logwork 9h & Floating Note — Balanced work blocks, 1-click undo, and context-aware scratchpad.',
      vi: 'Daily Logwork 9h & Sổ nhớ nổi — Tự cân 9h theo block làm việc, hoàn tác 1 chạm và sổ nhớ ngữ cảnh Alt+N.',
    },
  ]

  const I18N = {
    en: {
      'nav.workflow': 'Workflow',
      'nav.showcase': 'Screenshots',
      'nav.security': 'Local-First',
      'nav.install': 'Install',
      'nav.download': 'Download',
      'hero.releaseFallback': 'Latest Release · Windows x64',
      'hero.telemetry': '127.0.0.1 · Zero Telemetry',
      'hero.title': 'Stop juggling Jira, Git, API tests, and timesheets.',
      'hero.subtitle':
        'Dev Orchestrator unifies Jira Data Center, Confluence specs, Git conflict checks, Swagger & Postman v2.1 API testing, Daily Logwork 9h, and native Windows notifications into one calm, local-first workspace.',
      'hero.ctaDownload': 'Download Windows Installer (.exe)',
      'hero.ctaGithub': 'View on GitHub ↗',
      'workflow.eyebrow': 'ONE DAILY ENGINEERING LOOP',
      'workflow.title': "Built around a developer's real workday",
      'workflow.desc':
        'From morning standup triage to coding, API verification, QA handoff, and end-of-day 9h logwork—without leaving your local machine.',
      'f1.title': 'Morning Daily Report & Triage',
      'f1.desc':
        "Aggregates yesterday's progress across Jira Done transitions, local Git commits, worklogs, and Dev Notes. Pick & Start open bugs/tasks and copy Confluence-ready standup rows in 1 click.",
      'f2.title': 'Task Workspace & Task Pack',
      'f2.desc':
        'Pulls Jira + parent context, converts Confluence HTML to GFM Markdown, embeds Jira attachments and Ctrl+V images, exports spec.md & kickoff-prompt.md, and creates clean task branches per repo.',
      'f3.title': 'API Test & Postman v2.1',
      'f3.desc':
        'Filters Swagger endpoints from your backend git diff, fetches JWT tokens in 1 click, proxies requests without CORS (supports self-signed TLS), guards Staging writes, and exports sanitized Postman v2.1 collections.',
      'f4.title': 'Conflict Check & Smart QA Handoff',
      'f4.desc':
        'Simulates read-only merges against origin/staging via git merge-tree, generates QA handoff comments with API test evidence, auto-sets missing Original Estimate, and transitions + assigns back to reporter.',
      'f5.title': 'Quick Task Audit & Daily Logwork 9h',
      'f5.desc':
        'Verify done tasks with 4 checks (Staging, Logwork, QA, API), safely clean merged local branches with git branch -d, and balance your 9h worklog day with batch submit + 1-click undo.',
      'f6.title': 'Jira Live Sync & Floating Notes',
      'f6.desc':
        'Delta polling over local SSE (no webhooks required) with native Windows tray notifications, DND mode, emergency multi-repo WIP stash snapshots, and an always-ready Alt+N scratchpad.',
      'showcase.eyebrow': 'PRODUCT TOUR',
      'showcase.title': 'Clean monochrome UI, zero clutter',
      'showcase.desc':
        'Click any tab below to inspect real demo screens (captured with isolated ACME demo fixtures). Click an image to zoom.',
      'showcase.zoomHint': 'Click image to enlarge',
      'shot.t0': 'Overview & Heatmap',
      'shot.t1': 'Task Workspace & API Test',
      'shot.t2': 'Morning Daily Report',
      'shot.t3': 'Daily Logwork 9h & Notes',
      'sec.eyebrow': 'PRIVACY & SAFETY',
      'sec.title': 'Local-first by architecture, zero cloud lock-in',
      'sec.c1Title': 'Strictly 127.0.0.1 & Isolated Storage',
      'sec.c1Item1':
        'Embedded Node.js server binds strictly to loopback <code>127.0.0.1</code> with CORS + Origin CSRF protection.',
      'sec.c1Item2':
        'PATs, workspace configs, notes, and API environments stay in <code>%USERPROFILE%\\.dev-orchestrator\\</code> — never inside your Git repositories.',
      'sec.c1Item3': 'Zero analytics, zero telemetry, zero third-party proxy servers.',
      'sec.c2Title': 'Safe Git & Redacted Exports',
      'sec.c2Item1':
        'Pre-Push Conflict Check uses read-only <code>git merge-tree</code> — never modifies your working tree or current branch.',
      'sec.c2Item2':
        'Local branch cleanup only runs <code>git branch -d</code> after verifying Done status + staging ancestry (never <code>-D</code>).',
      'sec.c2Item3':
        'Exported Postman v2.1 collections and QA Handoff snippets automatically redact Bearer tokens, cookies, and passwords.',
      'install.eyebrow': 'GET STARTED',
      'install.title': 'Install on Windows in under 2 minutes',
      'install.desc':
        'Download the signed desktop installer from GitHub Releases, or run directly from source with Node.js 20+.',
      'install.optA': 'Option A — Windows Installer (.exe)',
      'install.optADesc':
        'Includes embedded local server, System Tray, optional auto-launch, and GitHub auto-updates.',
      'install.certNote': 'Optional: trust publisher cert once (PowerShell)',
      'install.optB': 'Option B — Run from Source',
      'install.optBDesc':
        'Single-Server Mode serves both API and React UI on <code>http://127.0.0.1:3456</code>.',
      'install.demoLabel': 'Try Demo Mode without Jira PAT',
      'artifact.installer': 'Installer →',
      'artifact.checksum': 'Checksum →',
      'artifact.cert': 'Root Cert →',
      'artifact.script': 'Trust Script →',
      'common.copy': 'Copy',
      'footer.meta': '· Local-First · MIT License · Crafted by Lê Trung Hiếu',
      'footer.repo': 'Repository',
      'footer.releases': 'Releases',
      'footer.installGuide': 'Install Guide',
      'footer.security': 'Security',
    },
    vi: {
      'nav.workflow': 'Tính năng',
      'nav.showcase': 'Ảnh màn hình',
      'nav.security': 'Local-First',
      'nav.install': 'Cài đặt',
      'nav.download': 'Tải về',
      'hero.releaseFallback': 'Bản mới nhất · Windows x64',
      'hero.telemetry': '127.0.0.1 · Không Telemetry',
      'hero.title': 'Gom trọn Jira, Git, API Test và Logwork vào một nơi.',
      'hero.subtitle':
        'Dev Orchestrator kết nối Jira Data Center, Confluence, kiểm tra xung đột Git, test API Swagger & Postman v2.1, cân Logwork 9h và thông báo Windows trong một ứng dụng local-first tối giản.',
      'hero.ctaDownload': 'Tải bộ cài Windows (.exe)',
      'hero.ctaGithub': 'Xem mã nguồn trên GitHub ↗',
      'workflow.eyebrow': 'KHÉP KÍN 1 NGÀY LÀM VIỆC',
      'workflow.title': 'Thiết kế theo đúng nhịp làm việc thực tế của Dev',
      'workflow.desc':
        'Từ báo cáo sáng, nhận task, test API, bàn giao QA cho tới chốt logwork 9h cuối ngày — toàn bộ chạy cục bộ trên máy bạn.',
      'f1.title': 'Báo cáo sáng & Chọn việc (Triage)',
      'f1.desc':
        'Tự tổng hợp việc hôm qua từ Jira Done, Git commits, worklog và Dev Notes. Chọn & chuyển In Progress 1 chạm, copy dán mượt vào bảng Confluence.',
      'f2.title': 'Task Workspace & Xuất Task Pack',
      'f2.desc':
        'Đọc ngữ cảnh Jira + task cha, chuyển Confluence HTML sang Markdown sạch, đính kèm ảnh Jira và ảnh dán Ctrl+V, xuất spec.md & kickoff-prompt.md kèm tạo nhánh Git theo từng repo.',
      'f3.title': 'API Test & Postman v2.1',
      'f3.desc':
        'Tự lọc endpoint Swagger từ git diff backend, lấy JWT token 1 chạm, gọi proxy không dính CORS (hỗ trợ self-signed SSL), cảnh báo ghi/xóa trên Staging và xuất Postman v2.1 đã che token.',
      'f4.title': 'Kiểm tra Conflict & Bàn giao QA thông minh',
      'f4.desc':
        'Giả lập merge chỉ đọc với origin/staging qua git merge-tree, sinh phiếu QA kèm bằng chứng API Test, tự điền Original Estimate nếu trống và chuyển trạng thái + giao lại người tạo.',
      'f5.title': 'Soát nhanh Task đã làm & Logwork 9h',
      'f5.desc':
        'Kiểm chứng task đã làm qua 4 điểm chốt (Staging, Logwork, QA, API), dọn nhánh local an toàn bằng git branch -d và cân bảng logwork 9h hỗ trợ hoàn tác 1 chạm.',
      'f6.title': 'Jira Live Sync & Sổ nhớ nổi',
      'f6.desc':
        'Delta polling qua SSE cục bộ (không cần webhook) kèm thông báo Windows góc màn hình, chế độ Im lặng (DND), tạm cất WIP nhiều repo và sổ nhớ ngữ cảnh Alt+N.',
      'showcase.eyebrow': 'TRẢI NGHIỆM GIAO DIỆN',
      'showcase.title': 'Tối giản, phẳng, tập trung tuyệt đối',
      'showcase.desc':
        'Bấm các thẻ bên dưới để xem giao diện thực tế (dùng dữ liệu mẫu ACME). Bấm trực tiếp vào ảnh để phóng to.',
      'showcase.zoomHint': 'Bấm vào ảnh để phóng to',
      'shot.t0': 'Tổng quan & Heatmap',
      'shot.t1': 'Task Workspace & API Test',
      'shot.t2': 'Báo cáo sáng',
      'shot.t3': 'Logwork 9h & Sổ nhớ',
      'sec.eyebrow': 'RIÊNG TƯ & AN TOÀN',
      'sec.title': 'Kiến trúc Local-First — Không phụ thuộc Cloud',
      'sec.c1Title': 'Khóa chặt 127.0.0.1 & Tách biệt dữ liệu',
      'sec.c1Item1':
        'Server Node.js nhúng chỉ lắng nghe <code>127.0.0.1</code> kèm lớp bảo vệ CORS và kiểm tra Origin CSRF.',
      'sec.c1Item2':
        'Token PAT, cấu hình workspace, ghi chú và môi trường API lưu tách riêng tại <code>%USERPROFILE%\\.dev-orchestrator\\</code> — không nằm trong repo Git.',
      'sec.c1Item3': 'Không tracking, không telemetry, không đi qua máy chủ trung gian.',
      'sec.c2Title': 'Thao tác Git an toàn & Tự che nhạy cảm',
      'sec.c2Item1':
        'Pre-Push Conflict Check dùng <code>git merge-tree</code> chỉ đọc — không bao giờ làm thay đổi working tree hay nhánh đang làm.',
      'sec.c2Item2':
        'Dọn nhánh local chỉ chạy <code>git branch -d</code> sau khi xác nhận Done + đã merge vào staging (tuyệt đối không dùng <code>-D</code>).',
      'sec.c2Item3':
        'File Postman v2.1 xuất ra và phiếu QA tự động che Bearer token, cookie và mật khẩu.',
      'install.eyebrow': 'BẮT ĐẦU NGAY',
      'install.title': 'Cài đặt trên Windows dưới 2 phút',
      'install.desc':
        'Tải thẳng bộ cài đã ký số từ GitHub Releases hoặc chạy từ mã nguồn với Node.js 20+.',
      'install.optA': 'Cách A — Bộ cài Windows (.exe)',
      'install.optADesc':
        'Tích hợp sẵn server cục bộ, khay hệ thống (System Tray), khởi động cùng Windows và tự cập nhật.',
      'install.certNote': 'Tùy chọn: cài chứng chỉ tin cậy 1 lần (PowerShell)',
      'install.optB': 'Cách B — Chạy từ mã nguồn',
      'install.optBDesc':
        'Chế độ Single-Server phục vụ cả API và Web UI tại <code>http://127.0.0.1:3456</code>.',
      'install.demoLabel': 'Chạy thử Demo Mode không cần Jira PAT',
      'artifact.installer': 'Bộ cài →',
      'artifact.checksum': 'Mã kiểm tra →',
      'artifact.cert': 'Chứng chỉ gốc →',
      'artifact.script': 'Script tin cậy →',
      'common.copy': 'Sao chép',
      'footer.meta': '· Local-First · Giấy phép MIT · Phát triển bởi Lê Trung Hiếu',
      'footer.repo': 'Mã nguồn',
      'footer.releases': 'Phiên bản',
      'footer.installGuide': 'Hướng dẫn cài',
      'footer.security': 'Bảo mật',
    },
  }

  let currentLang = localStorage.getItem('do_site_lang') === 'vi' ? 'vi' : 'en'
  let currentShot = 0
  let latestReleaseData = null

  function applyLang(lang) {
    currentLang = lang === 'vi' ? 'vi' : 'en'
    localStorage.setItem('do_site_lang', currentLang)
    document.documentElement.lang = currentLang
    const dict = I18N[currentLang]
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.getAttribute('data-i18n')
      if (key && dict[key]) el.innerHTML = dict[key]
    })
    document.querySelectorAll('.lang-btn').forEach((btn) => {
      btn.setAttribute('aria-pressed', btn.getAttribute('data-lang') === currentLang ? 'true' : 'false')
    })
    const heroPreviewZoom = document.getElementById('hero-preview-zoom')
    if (heroPreviewZoom) {
      heroPreviewZoom.setAttribute('data-zoom-caption', currentLang === 'vi' ? SHOTS[0].vi : SHOTS[0].en)
    }
    updateShot(currentShot)
    if (latestReleaseData) applyReleaseMetadata(latestReleaseData)
  }

  function updateShot(index) {
    currentShot = index
    const shot = SHOTS[index] || SHOTS[0]
    const img = document.getElementById('showcase-img')
    const zoom = document.getElementById('showcase-zoom')
    const caption = document.getElementById('showcase-caption-text')
    const text = currentLang === 'vi' ? shot.vi : shot.en
    if (img) img.src = shot.src
    if (zoom) {
      zoom.setAttribute('data-zoom-src', shot.src)
      zoom.setAttribute('data-zoom-caption', text)
    }
    if (caption) caption.textContent = text
    document.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.setAttribute('aria-selected', Number(btn.getAttribute('data-shot')) === index ? 'true' : 'false')
    })
  }

  // Theme toggle
  const savedTheme = localStorage.getItem('do_site_theme')
  if (savedTheme === 'dark' || savedTheme === 'light') {
    document.documentElement.setAttribute('data-theme', savedTheme)
  }
  const themeBtn = document.getElementById('theme-toggle')
  themeBtn?.addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'
    document.documentElement.setAttribute('data-theme', next)
    localStorage.setItem('do_site_theme', next)
  })

  // Language switch
  document.querySelectorAll('.lang-btn').forEach((btn) => {
    btn.addEventListener('click', () => applyLang(btn.getAttribute('data-lang') || 'en'))
  })

  // Screenshot tabs
  document.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => updateShot(Number(btn.getAttribute('data-shot') || 0)))
  })

  // Copy buttons
  document.querySelectorAll('.copy-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const text = btn.getAttribute('data-copy') || ''
      try {
        await navigator.clipboard.writeText(text)
        btn.textContent = currentLang === 'vi' ? 'Đã copy' : 'Copied'
        setTimeout(() => {
          btn.textContent = I18N[currentLang]['common.copy']
        }, 1500)
      } catch {
        // Clipboard unavailable
      }
    })
  })

  // Lightbox
  const lightbox = document.getElementById('lightbox')
  const lightboxImg = document.getElementById('lightbox-img')
  const lightboxCap = document.getElementById('lightbox-caption')
  const closeLightbox = () => {
    if (lightbox) lightbox.hidden = true
  }
  document.querySelectorAll('.screenshot-trigger').forEach((trigger) => {
    trigger.addEventListener('click', () => {
      const src = trigger.getAttribute('data-zoom-src') || ''
      const cap = trigger.getAttribute('data-zoom-caption') || ''
      if (lightboxImg) lightboxImg.src = src
      if (lightboxCap) lightboxCap.textContent = cap
      if (lightbox) lightbox.hidden = false
    })
  })
  document.getElementById('lightbox-close')?.addEventListener('click', closeLightbox)
  lightbox?.addEventListener('click', (e) => {
    if (e.target === lightbox) closeLightbox()
  })
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeLightbox()
  })

  // Release metadata hydration (Zero-rate-limit prebaked JSON -> sessionStorage cache -> GitHub API -> static Releases URL fallback)
  function formatMb(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return ''
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  }

  function readCachedRelease() {
    try {
      const raw = sessionStorage.getItem(RELEASE_CACHE_KEY)
      if (!raw) return null
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed.ts !== 'number' || !parsed.data) return null
      if (Date.now() - parsed.ts > RELEASE_CACHE_TTL_MS) return null
      return parsed.data
    } catch {
      return null
    }
  }

  function writeCachedRelease(data) {
    try {
      sessionStorage.setItem(RELEASE_CACHE_KEY, JSON.stringify({ ts: Date.now(), data }))
    } catch {
      // sessionStorage disabled or full
    }
  }

  function applyReleaseMetadata(rel) {
    if (!rel || typeof rel !== 'object') return
    latestReleaseData = rel
    const tag = rel.tag_name || 'latest'
    const assets = Array.isArray(rel.assets) ? rel.assets : []
    const exe = assets.find((a) => /\.exe$/i.test(a.name))
    const sha = assets.find((a) => /SHA256SUMS\.txt$/i.test(a.name))
    const cer = assets.find((a) => /\.cer$/i.test(a.name))
    const ps1 = assets.find((a) => /install-cert\.ps1$/i.test(a.name))

    const pillText = document.getElementById('hero-release-text')
    if (pillText) pillText.textContent = `${tag} · Windows x64`

    const verBadge = document.getElementById('release-version-badge')
    if (verBadge) verBadge.textContent = tag

    const heroBtn = document.getElementById('hero-download-exe')
    const heroMeta = document.getElementById('hero-download-meta')
    const navBtn = document.getElementById('nav-download-btn')
    if (exe?.browser_download_url) {
      if (heroBtn) heroBtn.href = exe.browser_download_url
      if (navBtn) navBtn.href = exe.browser_download_url
      if (heroMeta) heroMeta.textContent = `${tag} · ${formatMb(exe.size)}`
      const exeRow = document.getElementById('artifact-exe')
      const exeSize = document.getElementById('artifact-exe-size')
      if (exeRow) {
        exeRow.href = exe.browser_download_url
        const nameEl = exeRow.querySelector('.mono')
        if (nameEl) nameEl.textContent = exe.name
      }
      if (exeSize) exeSize.textContent = `${formatMb(exe.size)} ↓`
    }

    const shaEl = document.getElementById('artifact-sha')
    if (shaEl && sha?.browser_download_url) shaEl.href = sha.browser_download_url

    const cerEl = document.getElementById('artifact-cer')
    if (cerEl && cer?.browser_download_url) cerEl.href = cer.browser_download_url

    const ps1El = document.getElementById('artifact-cert-script')
    if (ps1El) {
      ps1El.href = ps1?.browser_download_url || CERT_SCRIPT_REPO_URL
    }
  }

  async function fetchJsonSafe(url, headers) {
    try {
      const res = await fetch(url, headers ? { headers } : undefined)
      if (!res.ok) return null
      const data = await res.json()
      return data && data.tag_name ? data : null
    } catch {
      return null
    }
  }

  async function hydrateLatestRelease() {
    const cached = readCachedRelease()
    if (cached) {
      applyReleaseMetadata(cached)
      return
    }

    // 1. Prefer build-time snapshot on GitHub Pages CDN (0 GitHub API calls, immune to 60 req/hr shared IP limit)
    const prebaked = await fetchJsonSafe('./latest-release.json')
    if (prebaked) {
      writeCachedRelease(prebaked)
      applyReleaseMetadata(prebaked)
      return
    }

    // 2. Fallback to GitHub Releases API (cached in sessionStorage for 15 minutes)
    const live = await fetchJsonSafe(`https://api.github.com/repos/${REPO}/releases/latest`, {
      Accept: 'application/vnd.github+json',
    })
    if (live) {
      writeCachedRelease(live)
      applyReleaseMetadata(live)
      return
    }

    // 3. Offline or 403 rate limit: keep clean fallback links to Releases page & repo cert script
    const heroBtn = document.getElementById('hero-download-exe')
    if (heroBtn) heroBtn.href = RELEASES_URL
    const ps1El = document.getElementById('artifact-cert-script')
    if (ps1El) ps1El.href = CERT_SCRIPT_REPO_URL
  }

  applyLang(currentLang)
  void hydrateLatestRelease()
})()
