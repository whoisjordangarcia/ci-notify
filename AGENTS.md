# AGENTS.md: ci-notify

Discord CI notifications and the daily GitHub Actions minutes alert. Public repo: never commit a secret or webhook URL.
`README.md` explains how each part works.

## Layout

- `worker/`: the `ci.sahgood.com` Cloudflare Worker (current), the only package in this repo.
- `.github/workflows/minutes.yml` + `scripts/minutes.sh`: the minutes alert.
- `action.yml` + `scripts/notify.sh`: the deprecated `ci-notify@v1` action, kept working for existing callers.

## Commands (run in `worker/`)

- `bun run typecheck` · `bun run lint` · `bun run format` / `format:check` · `bun run test:unit` (Vitest in workerd) ·
  `bun run build` (`wrangler deploy --dry-run`) · `bun run prepr`
- Bun is pinned by `packageManager`, Node by the root `.nvmrc`. There is no E2E suite or CI workflow.

## Before committing / before a PR

- `.githooks/pre-commit` (installed per worktree by `bun install` in `worker/`) runs oxfmt + oxlint on staged files in
  `worker/`, then typecheck, unit tests and build. Never `--no-verify`.
- Run `bun run prepr` before a PR. PRs use `.github/pull_request_template.md`.

## Traps

- Hosted runners only (`ubuntu-24.04`): this repo is public, so it never uses the self-hosted runner.
- Secrets go on the workflow steps that use them, never job-wide, and never in `vars` (variables are printed in logs).
- Callers pin the moving `v1` tag; run the **Self-test** workflow before moving it.

## Owner-only actions

`bun run deploy`, Worker secrets, moving the `v1` tag and merging to `main`: stop and ask.
