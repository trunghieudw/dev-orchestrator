## Summary

<!-- Briefly describe what this PR changes and why. -->

## Verification Checklist

- [ ] PR title / commits follow **Conventional Commits** (`feat:`, `fix:`, `docs:`, `chore:`, etc.)
- [ ] `npm test` passes 100% (all disk tests isolated via temporary `DEV_ORCHESTRATOR_HOME` / overrides)
- [ ] `npm run build` succeeds cleanly (`server/dist`, `client/dist`, `build-info.json`)
- [ ] `npm run verify:zero-leak` exits `0` (no real PATs, personal paths, or tracked runtime files)
- [ ] Documentation in `docs/` (and `DESIGN.md` / `CHANGELOG.md` if applicable) is updated to match behavior changes
