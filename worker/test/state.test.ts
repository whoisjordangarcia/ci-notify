import { describe, expect, it } from "vitest";

import {
  parseIgnoreList,
  toCheckUpdate,
  toMergedUpdate,
  toUpdate,
} from "../src/github";
import { groupKey } from "../src/index";
import { isNewer, merge, type RunUpdate } from "../src/state";
import { checkRun, pullRequest, workflowRun } from "./helpers";

const ignored = parseIgnoreList(undefined);
const update = (...args: Parameters<typeof workflowRun>): RunUpdate => {
  const u = toUpdate(workflowRun(...args), ignored);
  if (!u) {
    throw new Error("expected an update");
  }
  return u;
};

describe("toUpdate", () => {
  it("drops dependabot branches, ignored workflows and other actions", () => {
    expect(
      toUpdate(workflowRun({ branch: "dependabot/npm/foo" }), ignored),
    ).toBeNull();
    expect(
      toUpdate(workflowRun({ name: "Actions minutes" }), ignored),
    ).toBeNull();
    expect(
      toUpdate(workflowRun({ name: "Deploy" }), parseIgnoreList(" Deploy , X")),
    ).toBeNull();
    expect(toUpdate(workflowRun({ action: "deleted" }), ignored)).toBeNull();
  });

  it("keeps the commit title's first line, author and PR link", () => {
    const u = update({ event: "pull_request", pr: 7 });
    expect(u.commit.title).toBe("feat: live CI message");
    expect(u.commit.author).toBe("Jordan Garcia");
    expect(u.commit.prUrl).toBe(
      "https://github.com/whoisjordangarcia/tally/pull/7",
    );
    expect(u.run.key).toBe("1:pull_request");
  });
});

describe("toCheckUpdate", () => {
  it("shows a build under its own label, or its name without one", () => {
    const labels = { "Workers Builds: tally-ci": "Browser tests" };
    const labelled = toCheckUpdate(checkRun(), ignored, labels);
    expect(labelled?.run.name).toBe("Browser tests");
    expect(labelled?.run.key).toBe("check:Workers Builds: tally-ci");
    expect(toCheckUpdate(checkRun(), ignored)?.run.name).toBe(
      "Workers Builds: tally-ci",
    );
  });
});

describe("toMergedUpdate", () => {
  it("takes merged pull requests only", () => {
    expect(toMergedUpdate(pullRequest())?.commit.sha).toBe(update().commit.sha);
    expect(toMergedUpdate(pullRequest({ merged: false }))).toBeNull();
    expect(toMergedUpdate(pullRequest({ action: "opened" }))).toBeNull();
    expect(
      toMergedUpdate(pullRequest({ branch: "dependabot/npm/foo" })),
    ).toBeNull();
  });

  it("stays merged through later runs and is said once", () => {
    const merged = toMergedUpdate(pullRequest());
    if (!merged) {
      throw new Error("expected an update");
    }
    const first = merge(undefined, merged, 1).group;
    expect(merge(first, merged, 2).changed).toBe(false);
    const { group } = merge(first, update(), 3);
    expect(group.merged?.number).toBe(9);
    expect(Object.keys(group.runs)).toEqual(["1:push"]);
  });
});

describe("grouping", () => {
  it("keys on repo + head SHA, so push and PR runs of a commit share a message", () => {
    const push = update({ event: "push", id: 1 });
    const pr = update({
      event: "pull_request",
      id: 2,
      pr: 3,
      branch: "feat/x",
    });
    expect(groupKey(push.commit.repo, push.commit.sha)).toBe(
      groupKey(pr.commit.repo, pr.commit.sha),
    );
    const { group } = merge(merge(undefined, push, 1).group, pr, 2);
    expect(Object.keys(group.runs).toSorted()).toEqual([
      "1:pull_request",
      "1:push",
    ]);
    expect(group.commit.prUrl).toContain("/pull/3");
    expect(group.commit.branch).toBe("main");
  });
});

describe("out-of-order updates", () => {
  const queued = update({
    status: "queued",
    updatedAt: "2026-12-20T10:00:00Z",
  });
  const running = update({
    action: "in_progress",
    status: "in_progress",
    updatedAt: "2026-12-20T10:00:05Z",
  });
  const done = update({
    action: "completed",
    status: "completed",
    conclusion: "success",
    updatedAt: "2026-12-20T10:01:00Z",
  });

  it("ignores an older event arriving after a newer one", () => {
    let { group } = merge(undefined, done, 1);
    const stale = merge(group, running, 2);
    expect(stale.changed).toBe(false);
    ({ group } = stale);
    expect(group.runs["1:push"]?.status).toBe("completed");
    expect(group.version).toBe(1);
    expect(merge(group, queued, 3).changed).toBe(false);
  });

  it("accepts newer events and ignores exact duplicates", () => {
    let { group } = merge(undefined, queued, 1);
    expect(merge(group, queued, 2).changed).toBe(false);
    ({ group } = merge(group, running, 2));
    ({ group } = merge(group, done, 3));
    expect(group.runs["1:push"]?.conclusion).toBe("success");
    expect(group.version).toBe(3);
  });

  it("breaks same-second ties by status, never regresses a completed attempt", () => {
    const sameSecond = { ...running.run, updatedAt: queued.run.updatedAt };
    expect(isNewer(queued.run, sameSecond)).toBe(true);
    expect(isNewer(sameSecond, queued.run)).toBe(false);
    const laterRunning = { ...running.run, updatedAt: "2026-12-20T11:00:00Z" };
    expect(isNewer(done.run, laterRunning)).toBe(false);
  });

  it("prefers a re-run attempt and a newer run of the same workflow", () => {
    const rerun = {
      ...queued.run,
      attempt: 2,
      updatedAt: "2026-12-20T09:00:00Z",
    };
    expect(isNewer(done.run, rerun)).toBe(true);
    expect(isNewer(rerun, done.run)).toBe(false);
    const newerRun = {
      ...queued.run,
      runId: 200,
      createdAt: "2026-12-20T12:00:00Z",
    };
    expect(isNewer(done.run, newerRun)).toBe(true);
    expect(isNewer(newerRun, done.run)).toBe(false);
  });
});
