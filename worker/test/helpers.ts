import type {
  CheckRunPayload,
  PullRequestPayload,
  WorkflowRunPayload,
} from "../src/github";

export const SECRET = "test-webhook-secret";
export const SHA = "0123456789abcdef0123456789abcdef01234567";

export async function sign(body: string, secret = SECRET): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(body),
  );
  return `sha256=${[...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

interface RunOptions {
  action?: string;
  id?: number;
  name?: string;
  workflowId?: number;
  event?: string;
  status?: string;
  conclusion?: string | null;
  branch?: string;
  sha?: string;
  attempt?: number;
  createdAt?: string;
  startedAt?: string;
  updatedAt?: string;
  pr?: number;
}

export function workflowRun(options: RunOptions = {}): WorkflowRunPayload {
  const id = options.id ?? 100;
  return {
    action: options.action ?? "requested",
    repository: {
      full_name: "whoisjordangarcia/tally",
      html_url: "https://github.com/whoisjordangarcia/tally",
    },
    workflow_run: {
      id,
      name: options.name ?? "CI",
      workflow_id: options.workflowId ?? 1,
      event: options.event ?? "push",
      status: options.status ?? "queued",
      conclusion: options.conclusion ?? null,
      head_branch: options.branch ?? "main",
      head_sha: options.sha ?? SHA,
      html_url: `https://github.com/whoisjordangarcia/tally/actions/runs/${id}`,
      run_attempt: options.attempt ?? 1,
      created_at: options.createdAt ?? "2026-12-20T10:00:00Z",
      run_started_at: options.startedAt ?? "2026-12-20T10:00:00Z",
      updated_at: options.updatedAt ?? "2026-12-20T10:00:00Z",
      pull_requests: options.pr ? [{ number: options.pr }] : [],
      head_commit: {
        message: "feat: live CI message\n\nLonger body.",
        author: { name: "Jordan Garcia" },
      },
    },
  };
}

/** A Cloudflare Workers build, as GitHub reports it. */
export function checkRun(
  options: {
    action?: string;
    app?: string;
    id?: number;
    name?: string;
    status?: string;
    conclusion?: string | null;
    branch?: string;
    sha?: string;
    startedAt?: string;
    completedAt?: string | null;
  } = {},
): CheckRunPayload {
  return {
    action: options.action ?? "created",
    repository: {
      full_name: "whoisjordangarcia/tally",
      html_url: "https://github.com/whoisjordangarcia/tally",
    },
    check_run: {
      id: options.id ?? 500,
      name: options.name ?? "Workers Builds: tally-ci",
      status: options.status ?? "in_progress",
      conclusion: options.conclusion ?? null,
      head_sha: options.sha ?? SHA,
      html_url: "https://github.com/whoisjordangarcia/tally/runs/500",
      details_url: "https://dash.cloudflare.com/builds/500",
      started_at: options.startedAt ?? "2026-12-20T10:00:00Z",
      completed_at: options.completedAt ?? null,
      app: { slug: options.app ?? "cloudflare-workers-and-pages" },
      check_suite: { head_branch: options.branch ?? "main" },
      pull_requests: [],
    },
  };
}

export function pullRequest(
  options: {
    action?: string;
    merged?: boolean;
    branch?: string;
    sha?: string;
  } = {},
): PullRequestPayload {
  return {
    action: options.action ?? "closed",
    repository: {
      full_name: "whoisjordangarcia/tally",
      html_url: "https://github.com/whoisjordangarcia/tally",
    },
    pull_request: {
      number: 9,
      title: "feat: purple",
      html_url: "https://github.com/whoisjordangarcia/tally/pull/9",
      merged: options.merged ?? true,
      merged_by: { login: "whoisjordangarcia" },
      user: { login: "whoisjordangarcia" },
      head: { ref: options.branch ?? "feat/x", sha: options.sha ?? SHA },
      base: { ref: "main" },
    },
  };
}
