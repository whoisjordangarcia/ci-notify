import type { CommitInfo, RunState, Update } from "./state";

/** The parts of a `workflow_run` webhook payload this Worker reads. */
export interface WorkflowRunPayload {
  action?: string;
  repository?: { full_name?: string; html_url?: string };
  workflow_run?: {
    id: number;
    name?: string | null;
    workflow_id: number;
    event: string;
    status: string | null;
    conclusion: string | null;
    head_branch?: string | null;
    head_sha: string;
    html_url: string;
    run_attempt?: number;
    created_at: string;
    updated_at: string;
    run_started_at?: string | null;
    display_title?: string;
    pull_requests?: { number: number }[];
    head_commit?: {
      message?: string;
      author?: { name?: string } | null;
    } | null;
  };
}

const ACTIONS = new Set(["requested", "in_progress", "completed"]);

export const DEFAULT_IGNORED = "Actions minutes";

export function parseIgnoreList(value: string | undefined): Set<string> {
  return new Set(
    (value ?? DEFAULT_IGNORED)
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean),
  );
}

/** Turns a webhook payload into an update, or `null` when the event is noise. */
export function toUpdate(
  payload: WorkflowRunPayload,
  ignored: Set<string>,
): Update | null {
  const run = payload.workflow_run;
  const repo = payload.repository?.full_name;
  if (!run?.head_sha || !repo || !ACTIONS.has(payload.action ?? "")) {
    return null;
  }
  const branch = run.head_branch ?? "";
  const name = run.name ?? `workflow ${run.workflow_id}`;
  if (branch.startsWith("dependabot/") || ignored.has(name)) {
    return null;
  }
  const repoUrl = payload.repository?.html_url ?? `https://github.com/${repo}`;
  const pr = run.pull_requests?.[0];
  const message = run.head_commit?.message ?? run.display_title ?? "";
  const commit: CommitInfo = {
    repo,
    sha: run.head_sha,
    branch,
    title: message.split("\n", 1)[0]?.trim() ?? "",
    author: run.head_commit?.author?.name ?? "",
    commitUrl: `${repoUrl}/commit/${run.head_sha}`,
    prUrl: pr ? `${repoUrl}/pull/${pr.number}` : null,
  };
  const state: RunState = {
    key: `${run.workflow_id}:${run.event}`,
    name,
    event: run.event,
    runId: run.id,
    attempt: run.run_attempt ?? 1,
    status:
      run.status ?? (payload.action === "completed" ? "completed" : "queued"),
    conclusion: run.conclusion,
    url: run.html_url,
    createdAt: run.created_at,
    startedAt: run.run_started_at ?? null,
    updatedAt: run.updated_at,
  };
  return { commit, run: state };
}
