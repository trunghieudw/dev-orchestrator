# Documentation Map

This guide explains the role of every documentation file in **Dev Orchestrator** and defines the **Source of Truth** hierarchy whenever information diverges.

---

## Document Roles

| File | Target Audience | Role |
|---|---|---|
| [README.md](../README.md) | End users & evaluators | Product overview, daily workflow, installation, quick start, privacy guarantee |
| [docs/install-guide.md](./install-guide.md) | End users & colleagues | 1-page quick installation guide (Windows `.exe`, `.cer`, PAT setup, SSO API Test, macOS) |
| [DESIGN.md](../DESIGN.md) | Frontend devs & UI designers | Visual & CSS contract for Grok Monochrome Tonal Minimalism |
| [AGENTS.md](../AGENTS.md) | AI coding agents & Cursor | Hard engineering invariants, security boundaries, test isolation, CI gates |
| [GEMINI.md](../GEMINI.md) & `.agents/` | Antigravity & AI agents | Persistent AI project memory entrypoint, Memory Bank (`.agents/memory/`), scoped rules & maintenance skill |
| [docs/architecture.md](./architecture.md) | Engineers & maintainers | Runtime topology, storage layout, services, build stamp & API surface |
| [docs/development.md](./development.md) | Contributors | Prerequisites, dev/prod workflows, Clean Machine Test, signing tools |
| [docs/STATUS.md](./STATUS.md) | Everyone | Verified implementation status (`v1.2.5` Stable) and release roadmap |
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
