import { env, exports } from "cloudflare:workers";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";

import { TALLY_RELEASES_URL, toReleaseMarker } from "../src/tally";
import { sign } from "./helpers";

let fetchSpy: MockInstance<typeof fetch>;

beforeEach(() => {
  fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(() => Promise.resolve(Response.json({ id: 1 })));
});

afterEach(() => {
  vi.restoreAllMocks();
});

const payload = (over = {}) => ({
  action: "published",
  repository: { full_name: "whoisjordangarcia/sahgoodgroup" },
  release: {
    tag_name: "v1.2.0",
    name: "Pricing relaunch",
    body: "New pricing page and homepage hero.",
    published_at: "2026-12-21T01:00:00Z",
  },
  ...over,
});

const deliverRelease = async (body: unknown) => {
  const text = JSON.stringify(body);
  return exports.default.fetch("https://ci.sahgood.com/github", {
    method: "POST",
    body: text,
    headers: {
      "content-type": "application/json",
      "x-github-event": "release",
      "x-hub-signature-256": await sign(text),
    },
  });
};

describe("GitHub release -> Tally marker", () => {
  it("never cuts an emoji in half", () => {
    for (const pad of ["", "a"]) {
      const marker = toReleaseMarker(
        payload({
          release: {
            tag_name: "v1",
            name: pad + "😀".repeat(100),
            body: pad + "😀".repeat(1500),
          },
        }),
      );
      expect(marker?.name.isWellFormed()).toBe(true);
      expect(marker?.name.length).toBeLessThanOrEqual(120);
      expect(marker?.description.isWellFormed()).toBe(true);
      expect(marker?.description.length).toBeLessThanOrEqual(2000);
    }
  });

  it("posts a published release with tag, notes and timestamp to Tally", async () => {
    const res = await deliverRelease(payload());
    expect(res.status).toBe(202);
    expect(await res.text()).toBe("Release recorded");
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(TALLY_RELEASES_URL);
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("authorization")).toBe(
      "Bearer test-release-token",
    );
    expect(JSON.parse(init.body as string)).toEqual({
      site: "214fad9a-343c-4abb-9dab-59be137fb826",
      ts: Date.parse("2026-12-21T01:00:00Z"),
      name: "v1.2.0 · Pricing relaunch",
      description: "New pricing page and homepage hero.",
    });
  });

  it("skips edited releases, unknown repos and a missing token", async () => {
    expect(
      await (await deliverRelease(payload({ action: "edited" }))).text(),
    ).toBe("Skipped");
    expect(
      await (
        await deliverRelease(
          payload({ repository: { full_name: "whoisjordangarcia/other" } }),
        )
      ).text(),
    ).toBe("Skipped");
    const prev = env.TALLY_RELEASE_TOKEN;
    try {
      (env as { TALLY_RELEASE_TOKEN?: string }).TALLY_RELEASE_TOKEN = "";
      expect(await (await deliverRelease(payload())).text()).toBe("Skipped");
    } finally {
      (env as { TALLY_RELEASE_TOKEN?: string }).TALLY_RELEASE_TOKEN = prev;
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns 502 when Tally rejects the marker", async () => {
    fetchSpy.mockResolvedValueOnce(new Response("", { status: 401 }));
    const res = await deliverRelease(payload());
    expect(res.status).toBe(502);
  });

  it("maps tag/name fallbacks and truncates long fields", () => {
    const marker = toReleaseMarker(
      {
        action: "published",
        repository: { full_name: "whoisjordangarcia/omniscope" },
        release: {
          tag_name: "",
          name: "n".repeat(200),
          body: "b".repeat(3000),
        },
      },
      123,
    );
    expect(marker?.site).toBe("61707cc5-5e71-4237-a8dc-4b7ecc902c9a");
    expect(marker?.ts).toBe(123);
    expect(marker?.name).toHaveLength(120);
    expect(marker?.description).toHaveLength(2000);
    expect(toReleaseMarker(payload(), 123)?.name).toBe(
      "v1.2.0 · Pricing relaunch",
    );
  });
});
