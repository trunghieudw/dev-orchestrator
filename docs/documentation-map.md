# Documentation Map

This guide explains the role of every documentation file in **Dev Orchestrator** and defines the **Source of Truth** hierarchy whenever information diverges.

---

## Document Roles

| File | Target Audience | Role |
|---|---|---|
| [README.md](../README.md) | End users & evaluators | Product overview, daily workflow, installation, quick start, privacy guarantee |
| [docs/install-guide.md](./install-guide.md) | End users & colleagues | 1-page quick installation guide, 5 Connection Paths matrix, and `%USERPROFILE%\.dev-orchestrator\` layout |
| [docs/guides/01-core-atlassian-git.md](./guides/01-core-atlassian-git.md) | Developers (Path 1) | Jira DC PAT, Confluence PAT, Git Repos & `baseBranch`, `Repo & AI Runtime`, Task Pack `.ai/tasks/` |
| [docs/guides/02-leader-and-enterprise-gitlab.md](./guides/02-leader-and-enterprise-gitlab.md) | Tech Leads & Enterprise (Paths 2–3) | Leader Mode (`Team Hub`), `Quy trình Enterprise`, `GITLAB_PAT`, `Release & Hotfix`, `Live Task Radar` |
| [docs/guides/03-google-bridge-oauth.md](./guides/03-google-bridge-oauth.md) | PO/PM & Solo Projects (Path 4A) | Google Cloud Desktop OAuth PKCE, DPAPI Vault, Sheets/Docs mapping, DoR gate, `ADR-007` & Cloud Sanitizer |
| [docs/guides/04-antigravity-mcp-loop.md](./guides/04-antigravity-mcp-loop.md) | AI Agent Workflows (Path 4B) | `Agent Loop & MCP` (6 tools), `mcpServers` JSON, isolated worktrees (`R-23`), Scheduler & 1-click Lesson approval |
| [docs/guides/05-troubleshooting.md](./guides/05-troubleshooting.md) | Everyone | Connection troubleshooting lookup table & Zero-Leak Diagnostics Bundle export |
| [DESIGN.md](../DESIGN.md) | Frontend devs & UI designers | Visual & CSS contract for Grok Monochrome Tonal Minimalism |
| [AGENTS.md](../AGENTS.md) | AI coding agents & Cursor | Hard engineering invariants, security boundaries, test isolation, CI gates |
| [GEMINI.md](../GEMINI.md) & `.agents/` | Antigravity & AI agents | Persistent AI project memory entrypoint, Memory Bank (`.agents/memory/`), scoped rules & maintenance skill |
| [docs/architecture.md](./architecture.md) | Engineers & maintainers | Runtime topology, storage layout, services, build stamp & API surface |
| [docs/development.md](./development.md) | Contributors | Prerequisites, dev/prod workflows, Clean Machine Test, signing tools |
| [docs/STATUS.md](./STATUS.md) | Everyone | Verified implementation status through `v1.5.0` (`main`) and pending smoke-tests |
| [CONTRIBUTING.md](../CONTRIBUTING.md) | Contributors | Branching, Conventional Commits, PR verification checklist |
| [SECURITY.md](../SECURITY.md) | Users & security reviewers | Local-first threat model and private vulnerability reporting |
| [CHANGELOG.md](../CHANGELOG.md) | Everyone | Release history following Keep a Changelog & SemVer |
| [assets/screenshots/README.md](../assets/screenshots/README.md) | Maintainers | Clean demo screenshot instructions (`ACME-1042`) |

---

## Source of Truth Hierarchy

If a document conflicts with another file or with the codebase, resolve in this strict order:

1. **Runtime Code & Tests (`server/src/`, `client/src/`, `scripts/`):** Always authoritative for actual behavior, schemas, endpoints, and CLI scripts.
2. **Contract Specifications (`AGENTS.md`, `DESIGN.md`):** Authoritative for engineering invariants, security constraints, and UI visual rules.
3. **Architecture & Development Guides (`docs/architecture.md`, `docs/development.md`, `docs/STATUS.md`):** Must match the code; update these whenever endpoints, storage layout, or scripts change.
4. **Overview & Changelog (`README.md`, `CHANGELOG.md`):** High-level summaries derived from `docs/` and verified releases.
