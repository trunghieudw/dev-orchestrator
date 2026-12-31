<div align="center">

<picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/brand/public/brand/logo-full-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./assets/brand/public/brand/logo-full-light.svg" />
    <img alt="Dev Orchestrator" src="./assets/brand/public/brand/logo-full-light.svg" height="52" />
</picture>

<h1>Dev Orchestrator</h1>

<p><strong>Stop juggling Jira, Git, API tests, and timesheets. Ship code in one local-first flow.</strong></p>

<p>
  <a href="https://github.com/trunghieudw/dev-orchestrator/actions/workflows/ci.yml">
    <img src="https://github.com/trunghieudw/dev-orchestrator/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI" />
  </a>
  <a href="https://github.com/trunghieudw/dev-orchestrator/releases/latest">
    <img src="https://img.shields.io/github/v/release/trunghieudw/dev-orchestrator?label=Release&color=18181B" alt="Latest Release" />
  </a>
  <a href="./LICENSE">
    <img src="https://img.shields.io/badge/License-MIT-18181B.svg" alt="License: MIT" />
  </a>
  <a href="https://github.com/trunghieudw/dev-orchestrator/releases/latest">
    <img src="https://img.shields.io/badge/Platform-Windows%20x64-0078D4.svg" alt="Platform: Windows x64" />
  </a>
  <img src="https://img.shields.io/badge/Tests-645%20passing-166534.svg" alt="Tests: 645 passing" />
  <img src="https://img.shields.io/badge/Mode-Local--First-1D8BF1.svg" alt="Local-First" />
  <img src="https://img.shields.io/badge/Telemetry-Zero-111111.svg" alt="Zero Telemetry" />
</p>

<p>
  <a href="https://trunghieudw.github.io/dev-orchestrator/">Website</a> •
  <a href="#core-workflow">Features</a> •
  <a href="#6-jira-live-sync--native-notifications">Live Sync</a> •
  <a href="#install--quick-start">Install</a> •
  <a href="#documentation">Documentation</a> •
  <a href="./docs/architecture.md">Architecture</a> •
  <a href="https://github.com/trunghieudw/dev-orchestrator/releases">Releases</a>
</p>

<br />

<img src="./assets/screenshots/01-overview-dashboard.png" alt="Dev Orchestrator Overview Dashboard" width="100%" />

</div>

---

## Why Dev Orchestrator?

Every workday, developers lose focus bouncing between Jira Data Center tabs, Confluence specs, terminal `git` branches, Swagger/Postman requests, and end-of-day worklog spreadsheets. One urgent bug interrupts half-written code, leaving uncommitted stashes scattered and evening timesheets empty. **Dev Orchestrator** unifies your entire daily engineering loop into a single monochrome local workspace running strictly on `127.0.0.1`—faster, distraction-free, and with zero cloud lock-in.

---

## Core Workflow

Built around the natural rhythm of a developer's workday:

### 1. Morning Daily Report & Triage
- Automatically aggregates yesterday's progress from **Jira Done transitions**, **local Git commits across repos**, **Jira worklogs**, and **completed Dev Notes**.
- Triages today's open workload (`In Progress`, `Bugs & Re-open`, `Sprint To Do`), supports 1-click **Pick & Start** transition on Jira, and formats clean standup summaries ready to paste into Confluence.

<p align="center">
  <img src="./assets/screenshots/03-morning-daily-report.png" alt="Morning Daily Report and Confluence Preview" width="100%" />
</p>

### 2. Task Workspace + API Test & Postman v2.1
- **Task Pack & Git:** Pulls Jira issue + parent context, converts Confluence `export_view` HTML to clean Markdown (`turndown` + GFM), embeds Jira attachments and `Ctrl+V` screenshots, exports `spec.md` + `kickoff-prompt.md`, and creates safe `feature|bugfix|hotfix/<KEY>-<slug>` branches.
- **API Test & Postman (Local-First):** Discovers `swagger.json` endpoints matched automatically against your BE `git diff`, manages `Local / Staging` environments, fetches auth tokens in 1 click, proxies requests without browser CORS issues (`ALLOW_SELF_SIGNED_SSL=true`), warns before mutating requests on Staging, copies cURL, and imports/exports **Postman Collection v2.1** (with saved examples and strict token redaction).

<p align="center">
  <img src="./assets/screenshots/02-task-workspace-api.png" alt="Task Workspace with Swagger API Test and Postman v2.1" width="100%" />
</p>

### 3. Pre-Push Conflict Check & Smart QA Handoff
- **Read-Only Conflict Check:** Simulates merges against `origin/staging` via `git merge-tree` without modifying your working tree or current branch, flagging conflicts, dirty risks, and diverged pushes before you push.
- **Smart QA Handoff:** Compiles changed files, commit bullets, migration/config risk flags, and API test evidence into a structured QA comment, sets missing Original Estimate automatically, and transitions the issue (`Sub-task → Done`, `Story/Bug → QA Review + assign reporter`).

### 4. Quick Task Audit (4-Point Sign-Off)
- Switch **Task Inbox** between **Active** and **Done** tasks to audit completed tickets against 4 checks: **Staging merge**, **Worklog coverage**, **QA Handoff comment**, and **API Test pass status**.
- Run staging re-verification (`git fetch` + branch ancestry), re-test endpoints against Staging, spawn a safe `bugfix` follow-up branch, or safely delete merged local branches (`git branch -d`).

### 5. Daily Logwork 9h + Floating Note + Shutdown Check
- **Daily Logwork 9h:** Balances your target workday across work blocks from fixed tasks, task timers, Git commits, `In Progress` issues, and queued notes, with batch submit + 1-click undo.
- **Dev Notes & Quick Note (`Ctrl+Alt+N` / `Alt+N`):** Execution notebook syncing `.md` notes to `data/notes/` with Secret Guard, Vietnamese FTS search, global frameless Quick Note capture window on Windows, inline checklists, timers, and reminders.
- **Team Hub (Leader Board) & App Update UX:** Consolidated Jira DC workload matrix, BA triage queue, team 9h logwork compliance, standup/EOD digest, plus unified `Stable | Beta` auto-updates directly inside `AboutModal`, `UpdateChangelogModal`, `Overview`, and `Sidebar`.
- **Emergency Context Switch & Shutdown Check:** Save/restore multi-repo WIP snapshots (branch + stash + active timers) for urgent interruptions, and run an end-of-day checklist before shutting down.

<p align="center">
  <img src="./assets/screenshots/04-logwork-floating-note.png" alt="Daily Logwork 9h and Quick Note Assistant" width="100%" />
</p>

### 6. Jira Live Sync & Native Notifications
- **Delta polling, no webhooks:** The local server polls Jira every 1, 3, or 5 minutes with a delta JQL (`updated >= "-Nm"`), compares each issue with its last snapshot, and pushes the changes to the UI over Server-Sent Events on `127.0.0.1` (`GET /api/events/stream`). The first poll only records a baseline, so you are not flooded with old changes at startup.
- **Four change types:** status changed, assigned to you, new comment, and other updates. Changes you make through Dev Orchestrator itself (transitions, comments, worklogs, assignee) are not reported back to you.
- **Quiet in-app refresh:** The task inbox and sidebar badges refresh in the background with no loading spinner. If the task you have open changes, a slim banner offers **Tải lại** (Reload), which keeps any draft you are typing in the Task Pack or notes.
- **Windows notifications:** When the window is hidden in the System Tray or not focused, the desktop app shows a native toast such as `ACME-1042 • Đổi trạng thái`. Clicking it brings the window back and opens that task. More than 3 changes in one cycle become a single summary toast.
- **You stay in control:** Turn sync on or off, pick the interval, choose which change types notify you, and toggle **Im lặng (DND)** in **Settings → Đồng bộ Jira & Thông báo**. Polling slows to 3–5 minutes while the window is hidden, backs off up to 10 minutes on Jira errors or rate limits, and never runs in Demo Mode.

> Want to preview or regenerate the clean `ACME-1042` demo screenshots? Run `npm run demo:start` or `npm run capture:showcase` (see [assets/screenshots/README.md](./assets/screenshots/README.md)).

---

## Install & Quick Start

### Option A: Windows Installer (`.exe` via GitHub Releases)
Download the Windows installer (`Dev-Orchestrator-Setup-<version>.exe`), optional code-signing certificate (`LeTrungHieu-CodeSign.cer`), and `SHA256SUMS.txt` from **[GitHub Releases](https://github.com/trunghieudw/dev-orchestrator/releases)** (see the 1-page Vietnamese onboarding walkthrough in [docs/install-guide.md](./docs/install-guide.md)):

| Artifact | Purpose | Notes |
|---|---|---|
| `Dev-Orchestrator-Setup-<version>.exe` | Windows NSIS desktop installer | Includes embedded local server, System Tray, optional Windows auto-launch, and `electron-updater` auto-updates (`stable` / `beta`). |
| `SHA256SUMS.txt` | Integrity verification checksums | Verify locally via `npm run verify:release` or `Get-FileHash`. |
| `LeTrungHieu-CodeSign.cer` | Optional publisher root cert | Run `scripts/install-cert.ps1` once to trust self-signed Authenticode signatures in `Cert:\CurrentUser\Root`. |

### Option B: Run from Source (Node.js >= 20, Git >= 2.38)

```bash
# 1. Clone & install workspace dependencies
git clone https://github.com/trunghieudw/dev-orchestrator.git
cd dev-orchestrator
npm install

# 2. Build server (server/dist) + client (client/dist) + build-info.json
npm run build

# 3. Start Single-Server Mode (API + Web UI on http://127.0.0.1:3456)
npm start
```

Or run build + start in one command:

```bash
npm run start:prod
```

For local development with Vite hot-reload (`http://127.0.0.1:5173` + API `http://127.0.0.1:3456`):

```bash
npm run dev
```

On first launch, **Welcome Onboarding** walks you through connecting Jira Data Center, Confluence, and your local Git repositories—saving credentials locally and hot-reloading without a server restart.

---

## Connection Paths (Opt-In Progressive Disclosure)

All advanced workflows (`Quy trình Enterprise`, `Google Bridge`, and `Agent Loop & MCP`) are **100% opt-in** and disabled by default so the core developer flow stays fast and distraction-free:

- **Path 0 — Demo Mode:** Instant local preview (`npm run demo:start`) with clean `ACME-*` fixtures and zero credentials required.
- **Path 1 — Core Developer:** Jira DC PAT + Confluence PAT + Git Repos & `Repo & AI Runtime` ([01-core-atlassian-git.md](./docs/guides/01-core-atlassian-git.md)).
- **Path 2 — Tech Lead:** `Leader Mode` (`Team Hub` workload, BA Triage, 9h Compliance, Standup/EOD Digest) ([02-leader-and-enterprise-gitlab.md](./docs/guides/02-leader-and-enterprise-gitlab.md)).
- **Path 3 — Enterprise & GitLab (Opt-in):** `Quy trình Enterprise` (`-dev`/`-staging` guardrails, GitLab MR 5.6, `Release & Hotfix`, `Live Task Radar`) ([02-leader-and-enterprise-gitlab.md](./docs/guides/02-leader-and-enterprise-gitlab.md)).
- **Path 4 — Google Bridge & Antigravity MCP (Opt-in):** OAuth 2.0 Desktop PKCE + DPAPI Vault + PO/PM Hub (Sheets/Docs) and local stdio MCP (`6 tools`, isolated worktrees, 1-click Lesson approval) ([03-google-bridge-oauth.md](./docs/guides/03-google-bridge-oauth.md), [04-antigravity-mcp-loop.md](./docs/guides/04-antigravity-mcp-loop.md)).

---

## Documentation

| Document | Audience | Purpose |
|---|---|---|
| [docs/install-guide.md](./docs/install-guide.md) | End Users & Colleagues | 1-page installation, 5 Connection Paths selector, and `%USERPROFILE%\.dev-orchestrator\` layout |
| [docs/guides/01-core-atlassian-git.md](./docs/guides/01-core-atlassian-git.md) | Developers | Core Atlassian PAT, Git Repos, `Repo & AI Runtime`, Task Pack `.ai/tasks/` |
| [docs/guides/02-leader-and-enterprise-gitlab.md](./docs/guides/02-leader-and-enterprise-gitlab.md) | Tech Leads & Enterprise | Leader Mode, `Quy trình Enterprise`, `GITLAB_PAT`, `Release & Hotfix`, `Live Task Radar` |
| [docs/guides/03-google-bridge-oauth.md](./docs/guides/03-google-bridge-oauth.md) | PO/PM & Solo Projects | Google Cloud Desktop OAuth PKCE, DPAPI Vault, Sheets/Docs mapping, `ADR-007` & Cloud Sanitizer |
| [docs/guides/04-antigravity-mcp-loop.md](./docs/guides/04-antigravity-mcp-loop.md) | AI Agent Workflows | `Agent Loop & MCP` (6 tools), `mcpServers` JSON, isolated worktrees (`R-23`), Scheduler & Lesson Queue |
| [docs/guides/05-troubleshooting.md](./docs/guides/05-troubleshooting.md) | Everyone | Quick error lookup table & Zero-Leak Diagnostics Bundle export |
| [docs/documentation-map.md](./docs/documentation-map.md) | Everyone | Documentation map & source-of-truth hierarchy |
| [docs/architecture.md](./docs/architecture.md) | Developers & Maintainers | Single-Server Mode, `%USERPROFILE%\.dev-orchestrator\`, services & build stamp |
| [docs/development.md](./docs/development.md) | Contributors | Prerequisites, dev/prod modes, Clean Machine Testing, signing scripts |
| [docs/STATUS.md](./docs/STATUS.md) | Everyone | Verified feature matrix through `v1.5.0` & smoke-test status |
| [DESIGN.md](./DESIGN.md) | UI Designers & Frontend Devs | Grok Monochrome Tonal Minimalism design contract |
| [AGENTS.md](./AGENTS.md) | AI Coding Agents & Cursor | Engineering invariants, Zero-Leak rules, and required CI gates |
| [CONTRIBUTING.md](./CONTRIBUTING.md) | Contributors | Branching, Conventional Commits, and PR checklist |
| [SECURITY.md](./SECURITY.md) | Security & Users | Local-first threat model and vulnerability reporting |
| [CHANGELOG.md](./CHANGELOG.md) | Everyone | Version history following Keep a Changelog & SemVer |

---

## Privacy & Zero-Leak Guarantee

- **100% Local-First & Zero Telemetry:** Dev Orchestrator makes zero analytics calls and communicates only with the Jira, Confluence, Swagger/target APIs, and optional Postman endpoints you explicitly configure.
- **Loopback-Only Binding:** The HTTP server binds strictly to `127.0.0.1` (`server/src/index.ts`)—never `0.0.0.0`—protecting local PATs, notes, and Git repos from LAN exposure.
- **Isolated User Storage:** All secrets (`.env`), workspace paths (`workspace.config.json`), and runtime JSON state (`data/`) live outside the Git repository at `%USERPROFILE%\.dev-orchestrator\` (`~/.dev-orchestrator/`), guarded by `schemaVersion: 1`, atomic writes, and automated `npm run verify:zero-leak` checks.

---

## License

Released under the [MIT License](./LICENSE) — Copyright © 2026 **Lê Trung Hiếu** (`@trunghieudw`).
