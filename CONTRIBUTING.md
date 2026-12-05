# Contributing to Dev Orchestrator

Thank you for contributing to **Dev Orchestrator**! Please follow these guidelines so the repository stays clean, secure, and reproducible across Windows, macOS, and Linux.

---

## Branch Naming

Create feature or fix branches from `main`:

- `feat/<short-slug>` — new feature or enhancement (e.g. `feat/jira-live-sync`)
- `fix/<short-slug>` — bug fix (e.g. `fix/worklog-timezone-edge`)
- `docs/<short-slug>` — documentation updates
- `chore/<short-slug>` — tooling, CI, dependencies, refactors without behavior change
- `release/v<version>` — version bump and changelog for a release

---

## Commit Convention

We follow **[Conventional Commits](https://www.conventionalcommits.org/)**:

```text
<type>(<optional-scope>): <short imperative summary>
```

Common types: `feat`, `fix`, `docs`, `refactor`, `test`, `chore`, `ci`, `build`.

Examples:
- `feat: add Jira delta polling, SSE live sync and Windows notifications`
- `fix(git): handle legacy git merge-tree output on Windows`
- `docs(repo): standardize docs, contracts, brand assets and GitHub CI`

On Windows PowerShell 5.1, a multi-line `-m` message can be split into separate arguments. Write longer messages to a file and commit with `git commit -S -F <file>` instead.

---

## Signed Commits (Required)

Every commit merged into `main` must be signed so GitHub shows it as **Verified**. SSH signing is the simplest setup:

```bash
git config --global gpg.format ssh
git config --global user.signingkey ~/.ssh/id_ed25519.pub
git config --global commit.gpgsign true
git config --global tag.gpgsign true
```

Then add the same public key on GitHub under **Settings → SSH and GPG keys → New SSH key** with **Key type: Signing Key**. A key added only as an Authentication Key does not make commits Verified.

To check signatures locally, `git log --show-signature` also needs an allowed signers file. Without one, Git prints `gpg.ssh.allowedSignersFile needs to be configured`, but the commit is still signed:

```bash
echo "$(git config user.email) $(cat ~/.ssh/id_ed25519.pub)" >> ~/.ssh/allowed_signers
git config --global gpg.ssh.allowedSignersFile ~/.ssh/allowed_signers
```

Release tags are signed the same way: `git tag -s v<version> -m "Release v<version>"`.

---

## Local Verification Before Opening a PR

Run all four gates from the repository root. CI runs the same commands on `windows-latest`, and every one must exit with code `0`:

1. Unit tests for `server/`, `client/`, and `desktop/` (all disk tests stay isolated in temp directories):
   ```bash
   npm test
   ```
2. Production build (`server/dist` + `client/dist` + `build-info.json`):
   ```bash
   npm run build
   ```
3. Electron desktop shell and embedded server bundle:
   ```bash
   npm run desktop:build
   ```
4. Zero-Leak compliance (no personal paths, no real tokens, no tracked runtime or certificate files):
   ```bash
   npm run verify:zero-leak
   ```

Also:
- New test files must be added to the explicit file list in the `test` script of the matching workspace `package.json`, or they will not run.
- If you changed UI components, verify your layout complies with [DESIGN.md](./DESIGN.md).
- If you changed endpoints, config schemas, or architecture, update the corresponding files in [docs/](./docs/documentation-map.md) and [CHANGELOG.md](./CHANGELOG.md). New persisted files under `data/` need `schemaVersion` and a Storage Guard entry (see [AGENTS.md](./AGENTS.md)).
- Use placeholder data only (`ACME-1042`, `jira.example.com`) in code, tests, screenshots, and PR descriptions.
