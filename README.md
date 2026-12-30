# ci-notify

Discord CI notifications for the owner's GitHub repos, plus a daily GitHub Actions minutes alert.

- **`worker/`: the `ci.sahgood.com` Cloudflare Worker (current).** Each repo sends its `workflow_run` webhook
  events to it, and it keeps **one Discord message per commit**, edited in place as the runs progress. It also
  handles `release` events: a published GitHub Release on a tracked site posts a dated release marker (with the
  release notes as the description) to Tally (`POST /api/releases`). It costs no Actions minutes and needs no
  workflow changes.
- **`.github/workflows/minutes.yml`** runs daily at 13:00 UTC. It posts to Discord when this month's usage
  first crosses **50%, 75% or 90%**, and posts a short summary every Monday (and on every manual run).
- **`whoisjordangarcia/ci-notify@v1`: deprecated.** A composite action that posts one embed per workflow run
  from a final `notify` job. It is kept working for existing callers, but replace its job with the Worker (see
  below): one push used to send 2–3 messages, and each `notify` job cost about 1 billed minute.

This repo is public and holds no secrets.

## Worker: one live message per commit

```
⏳ tally · main                                   → links the PR, or the commit
`61153f5` feat: live CI message — Jordan Garcia
⏳ CI
✅ Deploy (1m 12s)                                 → each line links its run
```

- `POST /github` checks `X-Hub-Signature-256` (HMAC-SHA256) against `GITHUB_WEBHOOK_SECRET` and returns 401 if
  it doesn't match. It accepts `workflow_run` events (`requested`, `in_progress`, `completed`),
  `pull_request` events (only a merge counts) and `check_run` events (only Cloudflare builds count), and answers
  `ping` with 200.
- A Cloudflare build gets its own line, linked to its log in the Cloudflare dashboard. GitHub sends no commit message
  or author with it, so a commit with only a Cloudflare build shows just its branch and SHA.
- Events are grouped by **repo + head SHA**, so the push-triggered and PR-triggered runs of one commit share a
  message (a workflow that ran for both events gets a second line, `CI · PR`).
- There is one SQLite-backed Durable Object per commit (`CommitMessage`). It stores the Discord message id and
  each workflow's latest state, and ignores out-of-order or duplicate events by comparing run attempt,
  `updated_at` and status. Webhook requests only update storage. The DO's alarm, 2 s later, is the only code
  that talks to Discord: the first sync creates the message (`POST …?wait=true`) and later syncs edit it
  (`PATCH …/messages/{id}`). Bursts of events collapse into one edit, a failed Discord call is retried, and a
  429 is retried after `Retry-After`. If the message was deleted by hand, the next sync posts a new one.
- Colour is grey while any run is going, red as soon as any run fails, and green when everything succeeded.
  Once the pull request is merged it is purple, with a "Merged #9 into main" line; the lines still say how each run went.
  `allowed_mentions` is empty, so nobody gets mentioned.
- Discord does not alert for an edit, so when a run fails the message is posted again as a new one and the old one is
  deleted. This happens once per failed run; a repeat that fails too is posted again.
- `BUILD_LABELS` in `worker/wrangler.jsonc` gives a Cloudflare build a clearer name than "Workers Builds: …".
- Noise rules: workflows listed in the `IGNORE_WORKFLOWS` var (comma list; set to
  `Actions minutes,Dependabot Updates`) are dropped, as are events for `dependabot/**` branches. If every run of
  a commit ends up skipped or cancelled, the message is deleted.
- The alarm deletes a commit's storage 7 days after its last update.

### Add a repo

The webhook secret is in `~/.config/ci-notify/github-webhook-secret` (chmod 600) on the owner's machine:

```sh
jq -n --arg s "$(tr -d '\n' < ~/.config/ci-notify/github-webhook-secret)" \
  '{name:"web",events:["workflow_run","pull_request","check_run","release"],config:{url:"https://ci.sahgood.com/github",content_type:"json",secret:$s}}' |
  gh api -X POST repos/whoisjordangarcia/<repo>/hooks --input -
```

GitHub sends a `ping` right away. Check that it got a 200: repo Settings → Webhooks → Recent deliveries. Then
remove that repo's old `notify` job (the `whoisjordangarcia/ci-notify@v1` step) so it doesn't post twice.

### Develop and deploy

Run these in `worker/` (Bun; Oxlint and Oxfmt via `oxlint-config-sahgood`; Vitest with `@cloudflare/vitest-plugin`):

```sh
bun install              # also installs the pre-commit hook: format, lint, typecheck, tests, build
bun run test
bun run deploy           # wrangler deploy → ci.sahgood.com (custom domain; workers_dev is off)
```

Secrets (`wrangler secret put`, never printed): `GITHUB_WEBHOOK_SECRET` (the file above),
`TALLY_RELEASE_TOKEN` (the same value as Tally's `RELEASE_TOKEN`, from `~/.config/tally/release-token`), and
`DISCORD_WEBHOOK_URL`, piped from `gh variable get DISCORD_WEBHOOK_URL -R whoisjordangarcia/sahgoodgroup | tr -d '\n' |
bunx wrangler secret put DISCORD_WEBHOOK_URL`. After you rotate the Discord webhook, put the new one there.

Every Discord sync writes a log line with its message id
(`{"discord":"create"|"edit"|"delete","repo",...,"messageId"}`); `bunx wrangler tail ci-notify` shows them.

## Action (deprecated)


Add a final job to any workflow that runs on push:

```yaml
  notify:
    if: ${{ always() && github.event_name == 'push' }}
    needs: [e2e]            # every other job in the workflow
    runs-on: ubuntu-24.04
    permissions:
      actions: read         # lets the action read the run's start time for the Duration field
    steps:
      - uses: whoisjordangarcia/ci-notify@v1
        with:
          webhook-url: ${{ secrets.DISCORD_WEBHOOK_URL }}
          needs: ${{ toJSON(needs) }}
          billing-token: ${{ secrets.BILLING_TOKEN }}
```

| Input | Required | Default | |
|---|---|---|---|
| `webhook-url` | yes | | Discord webhook — **a secret**, never a variable (see below). Empty ⇒ the step skips. |
| `needs` | yes | | `${{ toJSON(needs) }}` |
| `billing-token` | no | `""` | PAT with Plan: read. Empty ⇒ no minutes footer. Any API error ⇒ footer silently omitted. |
| `included-minutes` | no | `2000` | Monthly included standard-Linux minutes (GitHub Free: $12 ÷ $0.006/min). Use `3000` on Pro. |
| `github-token` | no | `github.token` | Reads `run_started_at`; without `actions: read` the Duration field is omitted. |

Status: any job `failure` ⇒ red **failed**; else any `cancelled` ⇒ grey **cancelled**; else any `success` ⇒
green **passed**; all skipped ⇒ grey. A failed webhook post is a warning, never a failed job.

### How minutes are counted

`GET /users/{owner}/settings/billing/usage?year=Y&month=M` (API version `2022-11-28`), items where
`product == "actions"` and `unitType` is minutes. GitHub's included usage is now a **dollar amount** that every
runner draws from at its own rate, so the action reports **Linux-equivalent minutes** = gross cost ÷ $0.006
(macOS minutes count ~10×). Items from the owner's **public** repos are excluded (free). The raw runner-minute
total is shown in the minutes workflow's summary.

## Setup

**Secret** (per repo): `DISCORD_WEBHOOK_URL`. It must be a **secret**: the runner prints every `with:` and `env:`
value in the step header, and only secrets are masked — a webhook in `vars.*` ends up in the run log (public for
public repos). Job-level `if:` can't read secrets, so the job always runs on push and the action skips when the
secret is empty.

```sh
gh secret set DISCORD_WEBHOOK_URL -R whoisjordangarcia/<repo>   # paste the webhook at the prompt
```

Optional variable on this repo: `INCLUDED_MINUTES` (default `2000`).

**Secret** (per repo, optional): `BILLING_TOKEN` — a fine-grained PAT:

1. <https://github.com/settings/personal-access-tokens/new> — Token name `ci-notify billing`, an expiration you
   will remember (the minutes workflow warns when calls start failing), **Resource owner: whoisjordangarcia**.
2. **Repository access: Public repositories (read-only)** (or none). **Account permissions → Plan: Read-only.**
   Nothing else.
3. Store it in every repo that uses the action, and here (the minutes workflow needs it):

   ```sh
   for r in ci-notify trythefit tally dotfiles omarcheat libghostty-spm eft-dma-radar-silk oxlint-config-sahgood; do
     gh secret set BILLING_TOKEN -R "whoisjordangarcia/$r" < token.txt
   done
   shred -u token.txt
   ```

### Minutes alert state

Thresholds already alerted in a month are stored in this repo's Actions cache as `minutes-alerted-YYYY-MM-<pct>`
(caches are immutable, so each crossing saves a new key; the daily run restores the newest key for the month,
which also keeps it from expiring). A new month has no keys, so alerts start over. To re-arm alerts, delete the
caches: `gh cache delete --all -R whoisjordangarcia/ci-notify`.

GitHub disables scheduled workflows in a repo with no activity for 60 days; re-enable with
`gh workflow enable minutes.yml -R whoisjordangarcia/ci-notify` (or push any commit).

## Releasing

Callers pin the moving major tag `v1`. After merging a change to `main`:

```sh
git tag -a v1.0.1 -m "v1.0.1" && git push origin v1.0.1
git tag -fa v1 -m "v1 -> v1.0.1" && git push -f origin v1
```

Test a change before moving `v1`: Actions → **Self-test** → Run workflow (posts a real Discord message; choose
`failure` to see the red embed).
