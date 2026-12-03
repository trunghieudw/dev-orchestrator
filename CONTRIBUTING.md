# Contributing to Dev Orchestrator

Thank you for contributing to **Dev Orchestrator**! Please follow these guidelines so the repository stays clean, secure, and reproducible across Windows, macOS, and Linux.

---

## Branch Naming

Create feature or fix branches from `main`:

- `feat/<short-slug>` — new feature or enhancement (e.g. `feat/desktop-electron`)
- `fix/<short-slug>` — bug fix (e.g. `fix/worklog-timezone-edge`)
- `docs/<short-slug>` — documentation updates
- `chore/<short-slug>` — tooling, CI, dependencies, refactors without behavior change

---

## Commit Convention

We follow **[Conventional Commits](https://www.conventionalcommits.org/)**:

```text
<type>(<optional-scope>): <short imperative summary>
```

Common types: `feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `ci`, `build`.

Examples:
- `feat(release): add build stamp, /api/about, MIT license and signing scripts`
- `fix(git): handle legacy git merge-tree output on Windows`
- `docs(repo): standardize docs, contracts, brand assets and GitHub CI`

---

## Local Verification Before Opening a PR

1. Run the full server test suite (all tests must stay isolated in temp directories):
   ```bash
   npm test
   ```
2. Run a full production build (`server/dist` + `client/dist` + `build-info.json`):
   ```bash
   npm run build
   ```
3. Verify Zero-Leak compliance (no personal paths, no real tokens, no tracked runtime files):
   ```bash
   npm run verify:zero-leak
   ```
4. If you changed UI components, verify your layout complies with [DESIGN.md](./DESIGN.md).
5. If you changed endpoints, config schemas, or architecture, update the corresponding files in [docs/](./docs/documentation-map.md) and [CHANGELOG.md](./CHANGELOG.md).
