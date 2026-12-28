import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

import worker, { MAX_BODY_BYTES } from "../src/index";
import { verifySignature } from "../src/signature";
import { SECRET, sign } from "./helpers";

const ORIGIN = "https://ci.sahgood.com";
const encode = (s: string) => new TextEncoder().encode(s).buffer;

describe("verifySignature", () => {
  it("accepts GitHub's HMAC-SHA256 of the raw body", async () => {
    const body = '{"zen":"Keep it logically awesome."}';
    expect(await verifySignature(SECRET, encode(body), await sign(body))).toBe(
      true,
    );
  });

  it("rejects a signature made with another secret or over another body", async () => {
    const body = '{"a":1}';
    expect(
      await verifySignature(SECRET, encode(body), await sign(body, "other")),
    ).toBe(false);
    expect(
      await verifySignature(SECRET, encode('{"a":2}'), await sign(body)),
    ).toBe(false);
  });

  it("rejects missing, malformed or sha1 headers and a missing secret", async () => {
    const body = "{}";
    const good = await sign(body);
    expect(await verifySignature(SECRET, encode(body), null)).toBe(false);
    expect(await verifySignature(SECRET, encode(body), "sha256=zz")).toBe(
      false,
    );
    expect(
      await verifySignature(
        SECRET,
        encode(body),
        good.replace("sha256", "sha1"),
      ),
    ).toBe(false);
    expect(await verifySignature(undefined, encode(body), good)).toBe(false);
    expect(await verifySignature("", encode(body), good)).toBe(false);
  });
});

describe("POST /github", () => {
  const post = async (body: string, headers: Record<string, string>) =>
    exports.default.fetch(`${ORIGIN}/github`, {
      method: "POST",
      body,
      headers,
    });

  it("401s without a valid signature", async () => {
    const res = await post("{}", { "x-github-event": "ping" });
    expect(res.status).toBe(401);
    const bad = await post("{}", {
      "x-github-event": "ping",
      "x-hub-signature-256": await sign("{}", "wrong"),
    });
    expect(bad.status).toBe(401);
  });

  it("refuses an unsigned request without reading its body", async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled += 1;
          controller.enqueue(new Uint8Array(1024));
          if (pulled > 50) controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const res = await worker.fetch(
      new Request(`${ORIGIN}/github`, { method: "POST", body }),
      env,
    );
    expect(res.status).toBe(401);
    expect(pulled).toBe(0);
  });

  it("413s a body over the limit", async () => {
    const body = "x".repeat(MAX_BODY_BYTES + 1);
    const res = await post(body, {
      "x-github-event": "ping",
      "x-hub-signature-256": await sign(body),
    });
    expect(res.status).toBe(413);
  });

  it("400s signed JSON that is not an object", async () => {
    for (const event of ["workflow_run", "pull_request", "release"]) {
      for (const body of ["null", "1", '"x"', "[]", "{"]) {
        const res = await post(body, {
          "x-github-event": event,
          "x-hub-signature-256": await sign(body),
        });
        expect(res.status, `${event} ${body}`).toBe(400);
      }
    }
  });

  it("skips a workflow_run without a commit", async () => {
    const body = JSON.stringify({
      action: "requested",
      repository: { full_name: "a/b" },
      workflow_run: {},
    });
    const res = await post(body, {
      "x-github-event": "workflow_run",
      "x-hub-signature-256": await sign(body),
    });
    expect(await res.text()).toBe("Skipped");
  });

  it("skips a merged pull request without a commit", async () => {
    const body = JSON.stringify({
      action: "closed",
      repository: { full_name: "a/b" },
      pull_request: { merged: true },
    });
    const res = await post(body, {
      "x-github-event": "pull_request",
      "x-hub-signature-256": await sign(body),
    });
    expect(await res.text()).toBe("Skipped");
  });

  it("answers a signed ping with 200", async () => {
    const body = '{"zen":"hi","hook_id":1}';
    const res = await post(body, {
      "x-github-event": "ping",
      "x-hub-signature-256": await sign(body),
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("pong");
  });

  it("ignores other events and other paths", async () => {
    const res = await post("{}", {
      "x-github-event": "push",
      "x-hub-signature-256": await sign("{}"),
    });
    expect(res.status).toBe(202);
    expect((await exports.default.fetch(`${ORIGIN}/`)).status).toBe(404);
    expect((await exports.default.fetch(`${ORIGIN}/github`)).status).toBe(405);
  });
});
