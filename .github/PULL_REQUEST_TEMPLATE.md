## Summary

<!-- Briefly describe what this PR changes and why. Link related issues (e.g. Closes #12). -->

## Type of Change

- [ ] `feat` — new feature
- [ ] `fix` — bug fix
- [ ] `docs` — documentation only
- [ ] `chore` / `ci` / `build` / `refactor` — no behavior change

## Verification Checklist

- [ ] PR title and commits follow **Conventional Commits** (`feat:`, `fix:`, `docs:`, `chore:`, etc.)
- [ ] All commits are **signed** and show as **Verified** on GitHub
- [ ] `npm test` passes 100% (server, client & desktop; disk tests isolated via temporary `DEV_ORCHESTRATOR_HOME` / overrides)
- [ ] New test files are registered in the workspace `package.json` `test` script
- [ ] `npm run build` succeeds cleanly (`server/dist`, `client/dist`, `build-info.json`)
- [ ] `npm run desktop:build` succeeds (Electron shell + embedded server bundle)
- [ ] `npm run verify:zero-leak` exits `0` (no real PATs, personal paths, or tracked runtime files)
- [ ] Documentation in `docs/` (and `DESIGN.md` / `CHANGELOG.md` if applicable) is updated to match behavior changes
- [ ] Screenshots, logs, and examples use placeholder data only (`ACME-1042`, `jira.example.com`)

## Manual Test Notes

<!-- How did you test this by hand? Mention OS, browser or desktop build, and Demo Mode vs. real Jira. -->
