#!/usr/bin/env bash
# Prints this month's GitHub Actions usage for $OWNER as one JSON object:
#   {"used":<int>,"included":<int>,"pct":<int>,"raw":<int>}
# used     = private-repo Actions spend expressed in standard-Linux minutes (gross cost / LINUX_MINUTE_PRICE), so
#            macOS/Windows runners count at their real rate against the plan's included usage.
# raw      = plain runner minutes on private repos, no multiplier.
# included = INCLUDED_MINUTES (default 2000: GitHub Free's $12 included usage / $0.006 per Linux minute).
# Public repositories are free and excluded. Exits non-zero, printing nothing on stdout, on any API error.
#
# Env: BILLING_TOKEN (fine-grained PAT, Account permissions -> Plan: read), OWNER, optional INCLUDED_MINUTES,
#      LINUX_MINUTE_PRICE, YEAR, MONTH, GITHUB_API_URL.
# API: GET /users/{username}/settings/billing/usage (https://docs.github.com/rest/billing/usage)
set -euo pipefail

: "${BILLING_TOKEN:?BILLING_TOKEN is not set}"
: "${OWNER:?OWNER is not set}"
api=${GITHUB_API_URL:-https://api.github.com}
year=${YEAR:-$(date -u +%Y)}
month=${MONTH:-$(date -u +%-m)}
included=${INCLUDED_MINUTES:-2000}
price=${LINUX_MINUTE_PRICE:-0.006}

gh_get() {
  curl -fsS --max-time 20 \
    -H "Authorization: Bearer $BILLING_TOKEN" \
    -H "Accept: application/vnd.github+json" \
    -H "X-GitHub-Api-Version: 2022-11-28" \
    "$api/$1"
}

usage=$(gh_get "users/$OWNER/settings/billing/usage?year=$year&month=$month")

# Public repos' standard runners are free; drop them so they don't inflate the count.
public='[]'
for page in 1 2 3 4 5 6 7 8 9 10; do
  batch=$(gh_get "users/$OWNER/repos?type=owner&per_page=100&page=$page" | jq -c '[.[] | select(.private | not) | .name]')
  public=$(jq -c --argjson b "$batch" '. + $b' <<<"$public")
  [ "$(jq length <<<"$batch")" -lt 100 ] && break
done

jq -ce --argjson public "$public" --argjson price "$price" --argjson included "$included" '
  [ .usageItems[]?
    | select((.product // "" | ascii_downcase) == "actions")
    | select((.unitType // "" | ascii_downcase) | test("^minutes?$"))
    | select(((.repositoryName // "") | split("/") | last) as $r | ($public | index($r)) | not) ]
  | (map(.grossAmount // ((.quantity // 0) * (.pricePerUnit // 0))) | add // 0) as $cost
  | (map(.quantity // 0) | add // 0) as $raw
  | (($cost / $price) | round) as $used
  | { used: $used, included: $included, raw: ($raw | round),
      pct: (if $included > 0 then ($used * 100 / $included | floor) else 0 end) }
' <<<"$usage"
