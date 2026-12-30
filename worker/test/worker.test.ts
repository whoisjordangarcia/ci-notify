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
import type {
  CheckRunPayload,
  PullRequestPayload,
  WorkflowRunPayload,
} from "../src/github";
import { groupKey } from "../src/index";
import type { Group } from "../src/state";
import { checkRun, pullRequest, SHA, sign, workflowRun } from "./helpers";

const WEBHOOK = "https://discord.test/api/webhooks/1/token";
// Durable Object storage persists across tests in a file, so each test uses its own commit.
let sha = SHA;
let shaCounter = 0;
const stub = () =>
  env.COMMITS.getByName(groupKey("whoisjordangarcia/tally", sha));
const run = (options: Parameters<typeof workflowRun>[0] = {}) =>
  workflowRun({ sha, ...options });

function eventOf(payload: object): string {
  if ("check_run" in payload) return "check_run";
  return "pull_request" in payload ? "pull_request" : "workflow_run";
}

async function deliver(
  payload: WorkflowRunPayload | PullRequestPayload | CheckRunPayload,
): Promise<Response> {
  const body = JSON.stringify(payload);
  return exports.default.fetch("https://ci.sahgood.com/github", {
    method: "POST",
    body,
    headers: {
      "content-type": "application/json",
      "x-github-event": eventOf(payload),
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
        conclusion: "success",
        updatedAt: "2026-12-20T10:00:30Z",
      }),
    );
    expect(await runDurableObjectAlarm(stub())).toBe(true);
    expect(calls()).toHaveLength(2);
    const edit = calls()[1];
    expect(edit?.method).toBe("PATCH");
    expect(edit?.url).toBe(`${WEBHOOK}/messages/${messageId}`);
    expect(edit?.body?.embeds[0]?.color).toBe(0x2e_cc_71);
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

  it("shows a Cloudflare build in the commit's message", async () => {
    await deliver(run());
    expect(await (await deliver(checkRun({ sha }))).text()).toBe("Updated");
    await runDurableObjectAlarm(stub());
    expect(calls()[0]?.body?.embeds[0]?.description).toContain(
      "⏳ [Workers Builds: tally-ci](https://dash.cloudflare.com/builds/500)",
    );
    await deliver(
      checkRun({
        sha,
        action: "completed",
        status: "completed",
        conclusion: "failure",
        completedAt: "2026-12-20T10:01:12Z",
      }),
    );
    await runDurableObjectAlarm(stub());
    // A failure is posted again, because Discord does not alert for an edit.
    expect(calls().map((c) => c.method)).toEqual(["POST", "POST"]);
    const embed = calls()[1]?.body?.embeds[0];
    expect(embed?.color).toBe(0xe7_4c_3c);
    expect(embed?.description).toContain("❌ [Workers Builds: tally-ci]");
    expect(embed?.description).toContain("(1m 12s)");
    expect(embed?.description).toContain("feat: live CI message");
  });

  it("posts a failure as a new message, once, and deletes the old one", async () => {
    const failed = (attempt: number, updatedAt: string) =>
      run({
        action: "completed",
        status: "completed",
        conclusion: "failure",
        attempt,
        updatedAt,
      });
    const other = { id: 2, workflowId: 2, name: "Deploy" };
    await deliver(run());
    await runDurableObjectAlarm(stub());
    const oldId = String(nextId);

    await deliver(failed(1, "2026-12-20T10:01:00Z"));
    await runDurableObjectAlarm(stub());
    const newId = String(nextId);
    fetchSpy.mockResolvedValueOnce(
      new Response("", { status: 429, headers: { "retry-after": "3" } }),
    );
    await runDurableObjectAlarm(stub());
    await runDurableObjectAlarm(stub());
    expect(calls().map((c) => c.method)).toEqual([
      "POST",
      "POST",
      "DELETE",
      "DELETE",
    ]);
    expect(calls()[3]?.url).toBe(`${WEBHOOK}/messages/${oldId}`);

    // Another job of the commit edits the new message: no second alert.
    await deliver(run(other));
    await runDurableObjectAlarm(stub());
    expect(calls()[4]?.method).toBe("PATCH");
    expect(calls()[4]?.url).toBe(`${WEBHOOK}/messages/${newId}`);

    // A repeat that fails too is news.
    await deliver(failed(2, "2026-12-20T10:09:00Z"));
    await runDurableObjectAlarm(stub());
    expect(calls()[5]?.method).toBe("POST");
  });

  it("posts one message for a commit that failed before its first message", async () => {
    await deliver(
      run({ action: "completed", status: "completed", conclusion: "failure" }),
    );
    await runDurableObjectAlarm(stub());
    await runDurableObjectAlarm(stub());
    expect(calls().map((c) => c.method)).toEqual(["POST"]);
  });

  it("posts a Cloudflare build that has no workflow run beside it", async () => {
    await deliver(checkRun({ sha, branch: "feat/x" }));
    await runDurableObjectAlarm(stub());
    expect(calls().map((c) => c.method)).toEqual(["POST"]);
    expect(calls()[0]?.body?.embeds[0]?.title).toBe("⏳ tally · feat/x");
  });

  it("shows a repeated Cloudflare build in place of the first", async () => {
    const done = { sha, action: "completed", status: "completed" };
    await deliver(
      checkRun({
        ...done,
        conclusion: "failure",
        completedAt: "2026-12-20T10:01:00Z",
      }),
    );
    await deliver(
      checkRun({
        ...done,
        id: 501,
        conclusion: "success",
        startedAt: "2026-12-20T10:05:00Z",
        completedAt: "2026-12-20T10:06:00Z",
      }),
    );
    await runDurableObjectAlarm(stub());
    const description = calls()[0]?.body?.embeds[0]?.description;
    expect(description).toContain("✅ [Workers Builds: tally-ci]");
    expect(description).not.toContain("❌");
  });

  it("skips checks of other apps and of dependabot branches", async () => {
    // Every Actions job is a check too, and its workflow already has a line.
    for (const options of [
      { app: "github-actions" },
      { branch: "dependabot/npm_and_yarn/x" },
      { action: "rerequested" },
    ]) {
      const res = await deliver(checkRun({ sha, ...options }));
      expect(await res.text()).toBe("Skipped");
    }
    expect(await runDurableObjectAlarm(stub())).toBe(false);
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
