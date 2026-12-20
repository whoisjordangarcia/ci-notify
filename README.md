# ci-notify

Shared Discord notifier for GitHub Actions, plus a daily GitHub Actions minutes alert.

- **`whoisjordangarcia/ci-notify@v1`** — composite action that posts **one Discord embed** per run: green / red /
  grey by result, `✅ repo · branch · passed` title linking to the run, the commit's first line and author, one field
  per job (`✅ Playwright`, `❌ Billing`, `⏭ …`), the duration, a commit link and — when a billing token is given —
  a footer `⏳ Actions minutes: 812 / 2000 this month (40%)`.
- **`.github/workflows/minutes.yml`** — runs daily at 13:00 UTC: posts to Discord when this month's usage first
  crosses **50%, 75% or 90%**, and a short summary every Monday (and on every manual run).

This repo is public and holds no secrets; its own Actions minutes are free.

## Usage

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
   for r in ci-notify trythefit tally dotfiles omarcheat libghostty-spm eft-dma-radar-silk oxlint-config-sahgood personal-website-nextjs sahgoodgroup; do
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
