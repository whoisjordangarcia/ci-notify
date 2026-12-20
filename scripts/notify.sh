#!/usr/bin/env bash
# Posts one Discord embed summarising the calling workflow run. Called by action.yml.
# Env: WEBHOOK_URL, NEEDS_JSON, optional BILLING_TOKEN, INCLUDED_MINUTES, GH_TOKEN, plus the runner's GITHUB_* vars.
# Never echoes the webhook URL or tokens. A failed post is a warning, not a failed job.
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
event=${GITHUB_EVENT_PATH:-/dev/null}
[ -s "$event" ] || event=/dev/null
api=${GITHUB_API_URL:-https://api.github.com}
server=${GITHUB_SERVER_URL:-https://github.com}
repo_full=${GITHUB_REPOSITORY:?}
repo=${repo_full#*/}
owner=${GITHUB_REPOSITORY_OWNER:-${repo_full%%/*}}
run_url="$server/$repo_full/actions/runs/${GITHUB_RUN_ID:?}"
branch=${GITHUB_HEAD_REF:-${GITHUB_REF_NAME:-?}}
sha=$(jq -r --arg d "${GITHUB_SHA:-}" '.pull_request.head.sha // .after // $d' "$event" 2>/dev/null || echo "${GITHUB_SHA:-}")

# --- overall status from needs: failure > cancelled > success > (all skipped) ---
needs=${NEEDS_JSON:-'{}'}
jq -e 'type == "object"' >/dev/null 2>&1 <<<"$needs" || needs='{}'
status=$(jq -r '
  [.[].result] as $r
  | if ($r | index("failure")) then "failure"
    elif ($r | index("cancelled")) then "cancelled"
    elif ($r | index("success")) then "success"
    else "skipped" end' <<<"$needs")
case $status in
  success) icon="✅"; word="passed"; color=$((0x22c55e)) ;;
  failure) icon="❌"; word="failed"; color=$((0xef4444)) ;;
  *) icon="⏭"; word="cancelled"; color=$((0x9ca3af)) ;;
esac

# --- description: first line of the head commit (or PR title) + author ---
message=$(jq -r '.head_commit.message // .pull_request.title // .workflow_run.head_commit.message // empty' "$event" 2>/dev/null | head -n1 || true)
author=$(jq -r '.head_commit.author.name // .pull_request.user.login // empty' "$event" 2>/dev/null || true)
[ -n "$author" ] || author=${GITHUB_ACTOR:-unknown}
[ -n "$message" ] || message="${GITHUB_WORKFLOW:-workflow} run"

# --- duration: run start -> now ---
duration=""
started=""
if [ -n "${GH_TOKEN:-}" ]; then
  started=$(curl -fsS --max-time 10 -H "Authorization: Bearer $GH_TOKEN" -H "Accept: application/vnd.github+json" \
    -H "X-GitHub-Api-Version: 2022-11-28" "$api/repos/$repo_full/actions/runs/$GITHUB_RUN_ID" 2>/dev/null |
    jq -r '.run_started_at // empty' 2>/dev/null || true)
fi
if [ -n "$started" ] && start_s=$(date -u -d "$started" +%s 2>/dev/null); then
  secs=$(($(date -u +%s) - start_s))
  if [ "$secs" -ge 0 ]; then
    if [ "$secs" -ge 3600 ]; then duration="$((secs / 3600))h $((secs % 3600 / 60))m"
    elif [ "$secs" -ge 60 ]; then duration="$((secs / 60))m $((secs % 60))s"
    else duration="${secs}s"; fi
  fi
fi

# --- footer: Actions minutes (silently omitted on any error) ---
footer=""
if [ -n "${BILLING_TOKEN:-}" ]; then
  if m=$(OWNER=$owner INCLUDED_MINUTES=${INCLUDED_MINUTES:-2000} "$here/minutes.sh" 2>/dev/null); then
    footer=$(jq -r '"⏳ Actions minutes: \(.used) / \(.included) this month (\(.pct)%)"' <<<"$m" 2>/dev/null || true)
  fi
fi

payload=$(jq -n \
  --argjson needs "$needs" \
  --arg icon "$icon" --arg word "$word" --argjson color "$color" \
  --arg repo "$repo" --arg branch "$branch" --arg url "$run_url" \
  --arg message "$message" --arg author "$author" \
  --arg sha "$sha" --arg commit_url "$server/$repo_full/commit/$sha" \
  --arg workflow "${GITHUB_WORKFLOW:-}" --arg duration "$duration" --arg footer "$footer" '
  def mark: if . == "success" then "✅" elif . == "failure" then "❌" else "⏭" end;
  def pretty: gsub("[-_]+"; " ") | split(" ") | map(select(length > 0) | if test("^(e2e|ci|ui|api|ios|pr)$"; "i") then ascii_upcase else (.[0:1] | ascii_upcase) + .[1:] end) | join(" ");
  {
    username: "GitHub Actions",
    allowed_mentions: { parse: [] },
    embeds: [ {
      title: ("\($icon) \($repo) · \($branch) · \($word)"),
      url: $url,
      color: $color,
      description: ("\($message | .[0:300])\nby **\($author)**"),
      fields: (
        [ $needs | to_entries[] | { name: "\(.value.result | mark) \(.key | pretty)", value: .value.result, inline: true } ][0:22]
        + (if $duration != "" then [ { name: "Duration", value: $duration, inline: true } ] else [] end)
        + (if $sha != "" then [ { name: "Commit", value: "[`\($sha[0:7])`](\($commit_url))", inline: true } ] else [] end)
        + (if $workflow != "" then [ { name: "Workflow", value: "[\($workflow)](\($url))", inline: true } ] else [] end)
      ),
      timestamp: (now | todate)
    } + (if $footer != "" then { footer: { text: $footer } } else {} end) ]
  }')

code=$(curl -sS --max-time 20 -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' \
  --data-binary "$payload" "$WEBHOOK_URL" 2>/dev/null || true)
case $code in
  2??) echo "Discord notification sent: HTTP $code (status: $status)" ;;
  *) echo "::warning title=Discord notify::Discord webhook returned HTTP ${code:-none} (status: $status)" ;;
esac
