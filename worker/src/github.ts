import type { CommitInfo, MergedUpdate, RunState, RunUpdate } from "./state";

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

/** The parts of a `pull_request` webhook payload this Worker reads. */
export interface PullRequestPayload {
  action?: string;
  repository?: { full_name?: string; html_url?: string };
  pull_request?: {
    number: number;
    title: string;
    html_url: string;
    merged?: boolean;
    merged_by?: { login?: string } | null;
    user?: { login?: string } | null;
    head: { ref: string; sha: string };
    base: { ref: string };
  };
}

/** The parts of a `check_run` webhook payload this Worker reads. */
export interface CheckRunPayload {
  action?: string;
  repository?: { full_name?: string; html_url?: string };
  check_run?: {
    id: number;
    name: string;
    status: string;
    conclusion: string | null;
    head_sha: string;
    html_url: string;
    details_url?: string | null;
    started_at?: string | null;
    completed_at?: string | null;
    app?: { slug?: string } | null;
    check_suite?: { head_branch?: string | null } | null;
    pull_requests?: { number: number }[];
  };
}

const ACTIONS = new Set(["requested", "in_progress", "completed"]);
const CHECK_ACTIONS = new Set(["created", "completed"]);
/** Cloudflare builds only: every Actions job is a check too, and its workflow already has a line. */
const CLOUDFLARE_APP = "cloudflare-workers-and-pages";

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
): RunUpdate | null {
  const run = payload.workflow_run;
  const repo = payload.repository?.full_name;
  if (!run || !repo || !ACTIONS.has(payload.action ?? "")) {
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

/**
 * A Cloudflare build as an update of its commit, or `null` for any other check.
 * The payload has no commit message or author; a workflow run or merge of the
 * same commit fills those in.
 */
export function toCheckUpdate(
  payload: CheckRunPayload,
  ignored: Set<string>,
  labels: Record<string, string> = {},
): RunUpdate | null {
  const check = payload.check_run;
  const repo = payload.repository?.full_name;
  if (!check || !repo || !CHECK_ACTIONS.has(payload.action ?? "")) {
    return null;
  }
  const branch = check.check_suite?.head_branch ?? "";
  if (
    check.app?.slug !== CLOUDFLARE_APP ||
    branch.startsWith("dependabot/") ||
    ignored.has(check.name)
  ) {
    return null;
  }
  const repoUrl = payload.repository?.html_url ?? `https://github.com/${repo}`;
  const pr = check.pull_requests?.[0];
  const startedAt = check.started_at ?? check.completed_at ?? "";
  return {
    commit: {
      repo,
      sha: check.head_sha,
      branch,
      title: "",
      author: "",
      commitUrl: `${repoUrl}/commit/${check.head_sha}`,
      prUrl: pr ? `${repoUrl}/pull/${pr.number}` : null,
    },
    run: {
      key: `check:${check.name}`,
      name: labels[check.name] ?? check.name,
      event: "check_run",
      runId: check.id,
      attempt: 1,
      status: check.status,
      conclusion: check.conclusion,
      url: check.details_url ?? check.html_url,
      createdAt: startedAt,
      startedAt: check.started_at ?? null,
      updatedAt: check.completed_at ?? startedAt,
    },
  };
}

/** A merged pull request as an update of its head commit, or `null` for any other pull request event. */
export function toMergedUpdate(
  payload: PullRequestPayload,
): MergedUpdate | null {
  const pr = payload.pull_request;
  const repo = payload.repository?.full_name;
  if (!pr?.merged || !repo || payload.action !== "closed") {
    return null;
  }
  if (pr.head.ref.startsWith("dependabot/")) {
    return null;
  }
  const repoUrl = payload.repository?.html_url ?? `https://github.com/${repo}`;
  return {
    commit: {
      repo,
      sha: pr.head.sha,
      branch: pr.head.ref,
      title: pr.title,
      author: pr.user?.login ?? "",
      commitUrl: `${repoUrl}/commit/${pr.head.sha}`,
      prUrl: pr.html_url,
    },
    merged: {
      number: pr.number,
      url: pr.html_url,
      into: pr.base.ref,
      by: pr.merged_by?.login ?? "",
    },
  };
}
