import {
  listDurableObjectIds,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test";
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

import { RETAIN_MS, type CommitMessage } from "../src/commit-message";
import type { PullRequestPayload, WorkflowRunPayload } from "../src/github";
import { groupKey } from "../src/index";
import type { Group } from "../src/state";
import { pullRequest, SHA, sign, workflowRun } from "./helpers";

const WEBHOOK = "https://discord.test/api/webhooks/1/token";
// Durable Object storage persists across tests in a file, so each test uses its own commit.
let sha = SHA;
let shaCounter = 0;
const stub = () =>
  env.COMMITS.getByName(groupKey("whoisjordangarcia/tally", sha));
const run = (options: Parameters<typeof workflowRun>[0] = {}) =>
  workflowRun({ sha, ...options });

async function deliver(
  payload: WorkflowRunPayload | PullRequestPayload,
): Promise<Response> {
  const body = JSON.stringify(payload);
  return exports.default.fetch("https://ci.sahgood.com/github", {
    method: "POST",
    body,
    headers: {
      "content-type": "application/json",
      "x-github-event":
        "pull_request" in payload ? "pull_request" : "workflow_run",
      "x-hub-signature-256": await sign(body),
    },
  });
}

const urlOf = (input: RequestInfo | URL): string =>
  input instanceof Request ? input.url : input.toString();

let fetchSpy: MockInstance<typeof fetch>;
let nextId = 1000;

beforeEach(() => {
  sha = `${SHA.slice(0, -4)}${String(++shaCounter).padStart(4, "0")}`;
  fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url = new URL(urlOf(input));
    if (init?.method === "POST") {
      return Promise.resolve(Response.json({ id: String(++nextId) }));
    }
    if (init?.method === "PATCH" && url.pathname.endsWith("/messages/404")) {
      return Promise.resolve(new Response("Unknown Message", { status: 404 }));
    }
    return Promise.resolve(Response.json({}));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const calls = () =>
  fetchSpy.mock.calls.map(([input, init]) => ({
    method: init?.method,
    url: urlOf(input),
    body:
      typeof init?.body === "string"
        ? (JSON.parse(init.body) as {
            embeds: { color: number; title: string; description: string }[];
          })
        : null,
  }));

describe("one live message per commit", () => {
  it("creates the message once, then edits it in place", async () => {
    expect((await deliver(run({ id: 1, name: "CI" }))).status).toBe(202);
    expect(
      (
        await deliver(
          run({
            id: 2,
            workflowId: 2,
            name: "Deploy",
            event: "pull_request",
            pr: 4,
          }),
        )
      ).status,
    ).toBe(202);
    expect(fetchSpy).not.toHaveBeenCalled(); // Discord is only called from the alarm

    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(calls()).toHaveLength(1);
    const [create] = calls();
    expect(create?.method).toBe("POST");
    expect(create?.url).toBe(`${WEBHOOK}?wait=true`);
    expect(create?.body?.embeds[0]?.description).toContain("⏳ [CI]");
    expect(create?.body?.embeds[0]?.description).toContain("⏳ [Deploy]");

    const messageId = String(nextId);
    await deliver(
      run({
        id: 1,
        action: "completed",
        status: "completed",
        conclusion: "success",
        updatedAt: "2026-12-20T10:01:12Z",
      }),
    );
    await deliver(
      run({
        id: 2,
        workflowId: 2,
        name: "Deploy",
        event: "pull_request",
        pr: 4,
        action: "completed",
        status: "completed",
        conclusion: "failure",
        updatedAt: "2026-12-20T10:00:30Z",
      }),
    );
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(calls()).toHaveLength(2);
    const edit = calls()[1];
    expect(edit?.method).toBe("PATCH");
    expect(edit?.url).toBe(`${WEBHOOK}/messages/${messageId}`);
    expect(edit?.body?.embeds[0]?.color).toBe(0xe7_4c_3c);
    expect(edit?.body?.embeds[0]?.description).toContain("✅ [CI]");
    expect(edit?.body?.embeds[0]?.description).toContain("(1m 12s)");

    const group = await runInDurableObject(stub(), (o: CommitMessage) =>
      o.getGroup(),
    );
    expect(group?.messageId).toBe(messageId);
    expect(group?.synced).toBe(group?.version);
    const ids = (await listDurableObjectIds(env.COMMITS)).map(String);
    expect(ids).toContain(
      env.COMMITS.idFromName(
        groupKey("whoisjordangarcia/tally", sha),
      ).toString(),
    );
  });

  it("edits the pull request's message when it is merged", async () => {
    await deliver(run({ event: "pull_request", branch: "feat/x", pr: 9 }));
    await runDurableObjectAlarm(stub());
    const closed = await deliver(pullRequest({ sha, merged: false }));
    expect(await closed.text()).toBe("Skipped");
    expect(await (await deliver(pullRequest({ sha }))).text()).toBe("Updated");
    await runDurableObjectAlarm(stub());
    expect(calls().map((c) => c.method)).toEqual(["POST", "PATCH"]);
    expect(calls()[1]?.body?.embeds[0]?.color).toBe(0x89_57_e5);
  });

  it("does not touch Discord for stale, ignored or dependabot events", async () => {
    await deliver(
      run({
        action: "completed",
        status: "completed",
        conclusion: "success",
        updatedAt: "2026-12-20T10:05:00Z",
      }),
    );
    await runDurableObjectAlarm(stub());
    expect(calls()).toHaveLength(1);

    const stale = await deliver(
      run({
        action: "in_progress",
        status: "in_progress",
        updatedAt: "2026-12-20T10:01:00Z",
      }),
    );
    expect(await stale.text()).toBe("Stale");
    expect(
      await (
        await deliver(run({ name: "Actions minutes", workflowId: 9 }))
      ).text(),
    ).toBe("Skipped");
    expect(
      await (
        await deliver(run({ branch: "dependabot/npm_and_yarn/x" }))
      ).text(),
    ).toBe("Skipped");
    // Only the 7-day retention alarm is left: it doesn't call Discord.
    await runDurableObjectAlarm(stub());
    expect(calls()).toHaveLength(1);
  });

  it("re-posts when the message was deleted by hand", async () => {
    await deliver(run({ id: 1 }));
    await runInDurableObject(stub(), (_o: CommitMessage, state) => {
      const g = state.storage.kv.get<Group>("group");
      if (g) {
        state.storage.kv.put("group", { ...g, messageId: "404" });
      }
    });
    await runDurableObjectAlarm(stub());
    expect(calls().map((c) => c.method)).toEqual(["PATCH", "POST"]);
  });

  it("deletes the message if every run ends up skipped or cancelled", async () => {
    await deliver(run({ id: 1 }));
    await runDurableObjectAlarm(stub());
    await deliver(
      run({
        id: 1,
        action: "completed",
        status: "completed",
        conclusion: "skipped",
        updatedAt: "2026-12-20T10:00:09Z",
      }),
    );
    await runDurableObjectAlarm(stub());
    const [, del] = calls();
    expect(del?.method).toBe("DELETE");
    expect(del?.url).toBe(`${WEBHOOK}/messages/${nextId}`);
  });

  it("retries later when Discord rate-limits", async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response("", { status: 429, headers: { "retry-after": "3" } }),
    );
    await deliver(run({ id: 1 }));
    await runDurableObjectAlarm(stub());
    expect(await runDurableObjectAlarm(stub())).toBe(true); // rescheduled
    expect(calls().map((c) => c.method)).toEqual(["POST", "POST"]);
    const group = await runInDurableObject(stub(), (o: CommitMessage) =>
      o.getGroup(),
    );
    expect(group?.messageId).toBe(String(nextId));
  });

  it("keeps retrying, with a growing delay, while Discord is down", async () => {
    fetchSpy
      .mockResolvedValueOnce(new Response("", { status: 503 }))
      .mockRejectedValueOnce(new TypeError("network"));
    await deliver(run({ id: 1 }));
    const nextAlarmIn = () =>
      runInDurableObject(stub(), async (_o: CommitMessage, state) => {
        const at = await state.storage.getAlarm();
        return at === null ? null : at - Date.now();
      });

    expect(await runDurableObjectAlarm(stub())).toBe(true);
    const first = await nextAlarmIn();
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    const second = await nextAlarmIn();
    expect(first).toBeGreaterThan(0);
    expect(second).toBeGreaterThan(first ?? 0);

    expect(await runDurableObjectAlarm(stub())).toBe(true); // Discord is back
    expect(calls().map((c) => c.method)).toEqual(["POST", "POST", "POST"]);
    const group = await runInDurableObject(stub(), (o: CommitMessage) =>
      o.getGroup(),
    );
    expect(group?.messageId).toBe(String(nextId));
    expect(group?.failures).toBe(0);
  });

  it("posts one message when Discord is slow to answer the first call", async () => {
    // A hundred times faster than real: Discord creates the message at once and answers after "11 s".
    const timeout = AbortSignal.timeout.bind(AbortSignal);
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
      timeout(ms / 100),
    );
    fetchSpy.mockImplementationOnce(
      (_input, init) =>
        new Promise((resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new Error("timed out"));
          });
          setTimeout(() => {
            resolve(Response.json({ id: "slow" }));
          }, 110);
        }),
    );
    await deliver(run({ id: 1 }));
    await runDurableObjectAlarm(stub());
    await deliver(run({ id: 1, status: "completed", conclusion: "success" }));
    await runDurableObjectAlarm(stub());
    expect(calls().map((c) => c.method)).toEqual(["POST", "PATCH"]);
  });

  it("deletes its storage after 7 days even if Discord never answered", async () => {
    fetchSpy.mockResolvedValue(new Response("", { status: 401 }));
    await deliver(run({ id: 1 }));
    await runDurableObjectAlarm(stub());
    await runInDurableObject(stub(), (_o: CommitMessage, state) => {
      const g = state.storage.kv.get<Group>("group");
      if (g) {
        state.storage.kv.put("group", {
          ...g,
          lastUpdate: Date.now() - RETAIN_MS - 1,
        });
      }
    });
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(calls()).toHaveLength(1);
    expect(
      await runInDurableObject(stub(), (o: CommitMessage) => o.getGroup()),
    ).toBeUndefined();
  });

  it("deletes its storage 7 days after the last update", async () => {
    await deliver(run({ id: 1 }));
    await runDurableObjectAlarm(stub());
    expect(
      await runInDurableObject(stub(), (o: CommitMessage) => o.getGroup()),
    ).toBeDefined();
    await runInDurableObject(stub(), (_o: CommitMessage, state) => {
      const g = state.storage.kv.get<Group>("group");
      if (g) {
        state.storage.kv.put("group", {
          ...g,
          lastUpdate: Date.now() - RETAIN_MS - 1,
        });
      }
    });
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(
      await runInDurableObject(stub(), (o: CommitMessage) => o.getGroup()),
    ).toBeUndefined();
  });
});

describe("health", () => {
  it("answers ok without a webhook signature", async () => {
    const res = await exports.default.fetch("https://ci.sahgood.com/health");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok");
  });
});
