import type { Env } from "./env";
import { parseIgnoreList, toUpdate, type WorkflowRunPayload } from "./github";
import { verifySignature } from "./signature";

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

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);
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
    if (event !== "workflow_run") {
      return text(`Ignored event: ${event ?? "none"}`, 202);
    }

    let payload: WorkflowRunPayload;
    try {
      payload = JSON.parse(
        new TextDecoder().decode(body),
      ) as WorkflowRunPayload;
    } catch {
      return text("Invalid JSON", 400);
    }
    const update = toUpdate(payload, parseIgnoreList(env.IGNORE_WORKFLOWS));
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
