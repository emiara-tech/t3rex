# T3Rex development

- Check the branch and working tree first. Keep unrelated worktree edits intact.
- Install with `pnpm install --frozen-lockfile` after checkout or dependency changes.
- Use `pnpm run verify web` for UI, TypeScript and assets, `pnpm run verify rust` for core changes, or `pnpm run verify` for both. Run the affected suites before handing off. Use `--force` after environment changes or when investigating flaky behavior.
- Linked worktrees share successful local checks for 24 hours in the common Git directory under `t3rex-verification/`. The verifier fingerprints source including local edits, lockfiles, commands, platform and tool versions. These results cover only the listed checks. Run `pnpm run assets` when you need fresh generated files in this checkout.
- Keep Exact's SDK and native caches in their original checkout. Never copy path-bound Swift caches between worktrees. For UI or core edits with an unchanged local development host, use `scripts/stage.sh` on macOS or pass the existing Exact bundle directory on Linux. Rebuild with `pnpm build` after native changes or when unsure.
- Use the [test guide](docs/Trial.md) for integration, SSH, native and package checks. Keep release testing on disposable runners. Avoid manual CI for intermediate edits.
- For native CI, select the affected platform in Desktop. Use both for cross-platform changes and releases. Retry failed jobs in the original run to reuse matching builds. Report actual tests, reused checks and anything unverified.
