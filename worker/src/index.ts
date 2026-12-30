import type { Env } from "./env";
import {
  parseIgnoreList,
  toCheckUpdate,
  toMergedUpdate,
  toUpdate,
  type CheckRunPayload,
  type PullRequestPayload,
  type WorkflowRunPayload,
} from "./github";
import { verifySignature } from "./signature";
import type { Update } from "./state";
import {
  postRelease,
  toReleaseMarker,
  type ReleaseWebhookPayload,
} from "./tally";

export { CommitMessage } from "./commit-message";

function text(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/plain" },
  });
}

/** Durable Object name: push and PR runs of one commit share a message. */
export function groupKey(repo: string, sha: string): string {
  return `${repo}@${sha}`;
}

function updateFrom(
  event: string,
  payload: WorkflowRunPayload & PullRequestPayload & CheckRunPayload,
  env: Env,
): Update | null {
  const ignored = parseIgnoreList(env.IGNORE_WORKFLOWS);
  if (event === "pull_request") return toMergedUpdate(payload);
  if (event === "check_run") {
    return toCheckUpdate(payload, ignored, env.BUILD_LABELS);
  }
  return toUpdate(payload, ignored);
}

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/health") {
      return text("ok");
    }
    if (pathname !== "/github") {
      return text("Not found", 404);
    }
    if (request.method !== "POST") {
      return new Response("Method not allowed", {
        status: 405,
        headers: { allow: "POST" },
      });
    }

    const body = await request.arrayBuffer();
    const signature = request.headers.get("x-hub-signature-256");
    if (!(await verifySignature(env.GITHUB_WEBHOOK_SECRET, body, signature))) {
      return text("Bad signature", 401);
    }

    const event = request.headers.get("x-github-event");
    if (event === "ping") {
      return text("pong");
    }
    if (event === "release") {
      let payload: ReleaseWebhookPayload;
      try {
        payload = JSON.parse(
          new TextDecoder().decode(body),
        ) as ReleaseWebhookPayload;
      } catch {
        return text("Invalid JSON", 400);
      }
      const marker = toReleaseMarker(payload);
      if (!marker) return text("Skipped", 202);
      const token = env.TALLY_RELEASE_TOKEN?.trim();
      if (!token) {
        // oxlint-disable-next-line no-console -- warning in Worker logs; no secrets printed
        console.warn("TALLY_RELEASE_TOKEN is not set; release marker skipped");
        return text("Skipped", 202);
      }
      try {
        const res = await postRelease(token, marker);
        if (!res.ok) {
          // oxlint-disable-next-line no-console -- status only
          console.error(`Tally release failed: HTTP ${res.status}`);
          return text("Tally release failed", 502);
        }
      } catch (e) {
        // oxlint-disable-next-line no-console -- error name only
        console.error(
          `Tally release failed: ${e instanceof Error ? e.name : "error"}`,
        );
        return text("Tally release failed", 502);
      }
      return text("Release recorded", 202);
    }
    if (
      event !== "workflow_run" &&
      event !== "pull_request" &&
      event !== "check_run"
    ) {
      return text(`Ignored event: ${event ?? "none"}`, 202);
    }

    let payload: WorkflowRunPayload & PullRequestPayload & CheckRunPayload;
    try {
      payload = JSON.parse(new TextDecoder().decode(body)) as typeof payload;
    } catch {
      return text("Invalid JSON", 400);
    }
    const update = updateFrom(event, payload, env);
    if (!update) {
      return text("Skipped", 202);
    }

    const stub = env.COMMITS.getByName(
      groupKey(update.commit.repo, update.commit.sha),
    );
    const changed = await stub.update(update);
    return text(changed ? "Updated" : "Stale", 202);
  },
} satisfies ExportedHandler<Env>;
