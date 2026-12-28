import type { Group, RunState } from "./state";
import { cut } from "./text";

/** Discord's limit for an embed description. */
const MAX_DESCRIPTION = 4096;

export const COLORS = {
  running: 0x95_a5_a6,
  success: 0x2e_cc_71,
  failure: 0xe7_4c_3c,
  /** GitHub's own purple for a merged pull request. */
  merged: 0x89_57_e5,
} as const;

const FAILED = new Set(["failure", "timed_out", "startup_failure"]);
const QUIET = new Set(["skipped", "cancelled"]);

const RUN_ICONS: Record<string, string> = {
  success: "✅",
  failure: "❌",
  timed_out: "❌",
  startup_failure: "❌",
  cancelled: "🚫",
  skipped: "⏭️",
  action_required: "⚠️",
  neutral: "➖",
  stale: "➖",
};

export interface DiscordEmbed {
  title: string;
  url: string;
  description: string;
  color: number;
}

export interface DiscordMessage {
  embeds: DiscordEmbed[];
  allowed_mentions: { parse: never[] };
}

function escapeMarkdown(text: string): string {
  return text.replaceAll(/[\\*_~`|[\]<>#@]/g, String.raw`\$&`);
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${cut(text, max - 1)}…` : text;
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) {
    return `${seconds}s`;
  }
  if (seconds < 3600) {
    return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  }
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`;
}

function runIcon(run: RunState): string {
  if (run.status !== "completed") {
    return "⏳";
  }
  return RUN_ICONS[run.conclusion ?? ""] ?? "❔";
}

function runLine(run: RunState, label: string): string {
  let line = `${runIcon(run)} [${escapeMarkdown(label)}](${run.url})`;
  if (run.status === "completed" && run.startedAt) {
    const ms = Date.parse(run.updatedAt) - Date.parse(run.startedAt);
    if (Number.isFinite(ms)) {
      line += ` (${formatDuration(ms)})`;
    }
  }
  return line;
}

type Overall = "running" | "success" | "failure" | "neutral";

function overall(runs: RunState[]): Overall {
  if (
    runs.some((r) => r.status === "completed" && FAILED.has(r.conclusion ?? ""))
  ) {
    return "failure";
  }
  if (runs.some((r) => r.status !== "completed")) {
    return "running";
  }
  const ok = runs.every((r) =>
    ["success", "skipped", "neutral"].includes(r.conclusion ?? ""),
  );
  return ok && runs.some((r) => r.conclusion === "success")
    ? "success"
    : "neutral";
}

const OVERALL: Record<Overall, { icon: string; color: number }> = {
  running: { icon: "⏳", color: COLORS.running },
  success: { icon: "✅", color: COLORS.success },
  failure: { icon: "❌", color: COLORS.failure },
  neutral: { icon: "⚪", color: COLORS.running },
};

/** Joins lines up to Discord's limit; a cut-off link would show as raw text. */
function describeRuns(head: string, lines: string[]): string {
  const full = [head, ...lines].join("\n");
  if (full.length <= MAX_DESCRIPTION) {
    return full;
  }
  const room = MAX_DESCRIPTION - "\n… and 9999 more".length;
  let text = cut(head, room);
  let shown = 0;
  for (const line of lines) {
    if (text.length + 1 + line.length > room) {
      break;
    }
    text += `\n${line}`;
    shown += 1;
  }
  return `${text}\n… and ${lines.length - shown} more`;
}

/**
 * The Discord message for a commit, or `null` when no message should exist
 * (every run finished as skipped or cancelled, and nothing was merged).
 * A merge gives the message its colour; the lines still say how each run went.
 */
export function render(group: Group): DiscordMessage | null {
  const runs = Object.values(group.runs).toSorted(
    (a, b) => a.name.localeCompare(b.name) || a.event.localeCompare(b.event),
  );
  const { commit, merged } = group;
  // Also true for no runs at all.
  if (
    !merged &&
    runs.every((r) => r.status === "completed" && QUIET.has(r.conclusion ?? ""))
  ) {
    return null;
  }
  const names = new Map<string, number>();
  for (const run of runs) {
    names.set(run.name, (names.get(run.name) ?? 0) + 1);
  }
  const lines = runs.map((run) =>
    runLine(
      run,
      (names.get(run.name) ?? 0) > 1 && run.event !== "push"
        ? `${run.name} · ${run.event === "pull_request" ? "PR" : run.event}`
        : run.name,
    ),
  );

  const { icon, color } = merged
    ? { icon: "🟣", color: COLORS.merged }
    : OVERALL[overall(runs)];
  const repoName = commit.repo.split("/").pop() ?? commit.repo;
  const sha = commit.sha.slice(0, 7);
  let head = `[\`${sha}\`](${commit.commitUrl})`;
  if (commit.title) {
    head += ` ${escapeMarkdown(truncate(commit.title, 120))}`;
  }
  if (commit.author) {
    head += ` — ${escapeMarkdown(commit.author)}`;
  }
  if (merged) {
    const by = merged.by ? ` by ${escapeMarkdown(merged.by)}` : "";
    lines.unshift(
      `🟣 Merged [#${merged.number}](${merged.url}) into ${escapeMarkdown(merged.into)}${by}`,
    );
  }
  return {
    embeds: [
      {
        title: `${icon} ${truncate(`${repoName} · ${commit.branch || sha}`, 230)}${merged ? " · merged" : ""}`,
        url: commit.prUrl ?? commit.commitUrl,
        description: describeRuns(head, lines),
        color,
      },
    ],
    allowed_mentions: { parse: [] },
  };
}
