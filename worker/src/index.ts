import type { Env } from "./env";
import {
  parseIgnoreList,
  toMergedUpdate,
  toUpdate,
  type PullRequestPayload,
  type WorkflowRunPayload,
} from "./github";
import { looksSigned, verifySignature } from "./signature";
import {
  postRelease,
  toReleaseMarker,
  type ReleaseWebhookPayload,
} from "./tally";

export { CommitMessage } from "./commit-message";

/** GitHub's `workflow_run`, `pull_request` and `release` payloads are far below this. */
export const MAX_BODY_BYTES = 2 * 1024 * 1024;

/** The body, or `null` as soon as it goes over the limit. */
async function readBody(request: Request): Promise<ArrayBuffer | null> {
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) {
    return null;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_BODY_BYTES) {
      return null;
    }
    chunks.push(chunk);
  }
  return new Blob(chunks).arrayBuffer();
}

/** The JSON object in `body`, or `null` for anything else. */
function parseObject(body: ArrayBuffer): object | null {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(body));
    return typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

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

    const signature = request.headers.get("x-hub-signature-256");
    if (!looksSigned(signature)) {
      return text("Bad signature", 401);
    }
    const body = await readBody(request);
    if (!body) {
      return text("Payload too large", 413);
    }
    if (!(await verifySignature(env.GITHUB_WEBHOOK_SECRET, body, signature))) {
      return text("Bad signature", 401);
    }

    const event = request.headers.get("x-github-event");
    if (event === "ping") {
      return text("pong");
    }
    if (event === "release") {
      const payload: ReleaseWebhookPayload | null = parseObject(body);
      if (!payload) {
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
    if (event !== "workflow_run" && event !== "pull_request") {
      return text(`Ignored event: ${event ?? "none"}`, 202);
    }

    const payload: (WorkflowRunPayload & PullRequestPayload) | null =
      parseObject(body);
    if (!payload) {
      return text("Invalid JSON", 400);
    }
    const update =
      event === "pull_request"
        ? toMergedUpdate(payload)
        : toUpdate(payload, parseIgnoreList(env.IGNORE_WORKFLOWS));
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
