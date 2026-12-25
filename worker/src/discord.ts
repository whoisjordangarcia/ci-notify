import type { DiscordMessage } from "./embed";

export type SyncResult =
  | { ok: true; messageId: string | null }
  | { ok: false; retryAfterMs: number };

/** Without a limit, one hung connection would hold the alarm open. */
const TIMEOUT_MS = 10_000;
/** Longer: a create that is cut off may still have worked, and its retry posts a second message. */
const CREATE_TIMEOUT_MS = 60_000;

function send(
  url: URL,
  init: RequestInit,
  timeoutMs = TIMEOUT_MS,
): Promise<Response> {
  return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
}

function endpoint(webhookUrl: string, messageId?: string): URL {
  const url = new URL(webhookUrl);
  url.pathname = url.pathname.replace(/\/$/, "");
  if (messageId) {
    url.pathname += `/messages/${messageId}`;
  }
  return url;
}

function retryAfter(res: Response): number {
  const seconds = Number(res.headers.get("retry-after") ?? "1");
  return (
    Math.min(Math.max(Number.isFinite(seconds) ? seconds : 1, 1), 60) * 1000
  );
}

/** Its message is safe to log: never the webhook URL, which is a credential. */
export class DiscordError extends Error {}

function failure(method: string, res: Response): DiscordError {
  return new DiscordError(`Discord ${method} failed: HTTP ${res.status}`);
}

/**
 * Makes Discord show `message`: creates it, edits `messageId`, or deletes it
 * when `message` is null. Returns the id that now exists (or null).
 */
export async function syncMessage(
  webhookUrl: string,
  messageId: string | null,
  message: DiscordMessage | null,
): Promise<SyncResult> {
  if (!message) {
    if (messageId) {
      const res = await send(endpoint(webhookUrl, messageId), {
        method: "DELETE",
      });
      if (res.status === 429) {
        return { ok: false, retryAfterMs: retryAfter(res) };
      }
      if (!res.ok && res.status !== 404) {
        throw failure("DELETE", res);
      }
    }
    return { ok: true, messageId: null };
  }

  const body = JSON.stringify(message);
  const headers = { "content-type": "application/json" };
  if (messageId) {
    const res = await send(endpoint(webhookUrl, messageId), {
      method: "PATCH",
      headers,
      body,
    });
    if (res.status === 429) {
      return { ok: false, retryAfterMs: retryAfter(res) };
    }
    if (res.ok) {
      return { ok: true, messageId };
    }
    if (res.status !== 404) {
      throw failure("PATCH", res);
    }
    // Deleted by hand: post a fresh one.
  }

  const url = endpoint(webhookUrl);
  url.searchParams.set("wait", "true");
  const res = await send(
    url,
    { method: "POST", headers, body },
    CREATE_TIMEOUT_MS,
  );
  if (res.status === 429) {
    return { ok: false, retryAfterMs: retryAfter(res) };
  }
  if (!res.ok) {
    throw failure("POST", res);
  }
  const created: { id?: string } = await res.json();
  if (!created.id) {
    throw new DiscordError("Discord POST returned no message id");
  }
  return { ok: true, messageId: created.id };
}
