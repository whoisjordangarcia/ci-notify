import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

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
