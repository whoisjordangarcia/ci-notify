import { describe, expect, it } from "vitest";

import { COLORS, formatDuration, render } from "../src/embed";
import { parseIgnoreList, toMergedUpdate, toUpdate } from "../src/github";
import { merge, type Group } from "../src/state";
import { pullRequest, workflowRun } from "./helpers";

type RunArgs = Parameters<typeof workflowRun>[0];

function group(...runs: RunArgs[]): Group {
  let g: Group | undefined;
  for (const run of runs) {
    const u = toUpdate(workflowRun(run), parseIgnoreList(""));
    if (!u) {
      throw new Error("expected an update");
    }
    ({ group: g } = merge(g, u, 0));
  }
  if (!g) {
    throw new Error("no runs");
  }
  return g;
}

const ok = {
  action: "completed",
  status: "completed",
  conclusion: "success",
  startedAt: "2026-12-20T10:00:00Z",
  updatedAt: "2026-12-20T10:01:12Z",
} as const;

describe("render", () => {
  it("is grey with ⏳ while any workflow runs", () => {
    const embed = render(
      group(
        { id: 1, name: "CI" },
        { ...ok, id: 2, workflowId: 2, name: "Deploy" },
      ),
    )?.embeds[0];
    expect(embed?.color).toBe(COLORS.running);
    expect(embed?.title).toBe("⏳ tally · main");
    expect(embed?.url).toBe(
      "https://github.com/whoisjordangarcia/tally/commit/0123456789abcdef0123456789abcdef01234567",
    );
    expect(embed?.description).toBe(
      [
        "[`0123456`](https://github.com/whoisjordangarcia/tally/commit/0123456789abcdef0123456789abcdef01234567) feat: live CI message — Jordan Garcia",
        "⏳ [CI](https://github.com/whoisjordangarcia/tally/actions/runs/1)",
        "✅ [Deploy](https://github.com/whoisjordangarcia/tally/actions/runs/2) (1m 12s)",
      ].join("\n"),
    );
  });

  it("is green when every workflow succeeded", () => {
    const embed = render(
      group({ ...ok, id: 1 }, { ...ok, id: 2, workflowId: 2, name: "Deploy" }),
    )?.embeds[0];
    expect(embed?.color).toBe(COLORS.success);
    expect(embed?.title.startsWith("✅")).toBe(true);
  });

  it("is red as soon as any workflow fails", () => {
    const embed = render(
      group(
        { id: 1 },
        { ...ok, conclusion: "failure", id: 2, workflowId: 2, name: "E2E" },
      ),
    )?.embeds[0];
    expect(embed?.color).toBe(COLORS.failure);
    expect(embed?.title.startsWith("❌")).toBe(true);
    expect(embed?.description).toContain("❌ [E2E]");
  });

  it("links the PR and labels duplicate workflow names by event", () => {
    const embed = render(
      group({ ...ok, id: 1 }, { ...ok, id: 2, event: "pull_request", pr: 9 }),
    )?.embeds[0];
    expect(embed?.url).toBe(
      "https://github.com/whoisjordangarcia/tally/pull/9",
    );
    expect(embed?.description).toContain("✅ [CI · PR](");
    expect(embed?.description).toContain("✅ [CI](");
  });

  it("returns null when every run was skipped or cancelled", () => {
    expect(
      render(
        group(
          { ...ok, conclusion: "skipped" },
          { ...ok, conclusion: "cancelled", workflowId: 2, id: 2 },
        ),
      ),
    ).toBeNull();
  });

  it("turns purple and says so when the pull request is merged", () => {
    const u = toMergedUpdate(pullRequest());
    if (!u) {
      throw new Error("expected an update");
    }
    const failed = {
      ...ok,
      conclusion: "failure",
      event: "pull_request",
      branch: "feat/x",
    };
    const embed = render(merge(group(failed), u, 0).group)?.embeds[0];
    expect(embed?.color).toBe(COLORS.merged);
    expect(embed?.title).toBe("🟣 tally · feat/x · merged");
    expect(embed?.description).toContain(
      "🟣 Merged [#9](https://github.com/whoisjordangarcia/tally/pull/9) into main by whoisjordangarcia",
    );
    expect(embed?.description).toContain("❌ [CI]");
    // No CI at all, or its message long gone: the merge still gets one.
    expect(render(merge(undefined, u, 0).group)?.embeds[0]?.color).toBe(
      COLORS.merged,
    );
  });

  it("never pings anyone and escapes markdown in names", () => {
    const message = render(group({ id: 1, name: "@everyone *bold*" }));
    expect(message?.allowed_mentions).toEqual({ parse: [] });
    expect(message?.embeds[0]?.description).toContain(
      String.raw`\@everyone \*bold\*`,
    );
  });
});

describe("formatDuration", () => {
  it("formats seconds, minutes and hours", () => {
    expect(formatDuration(42_000)).toBe("42s");
    expect(formatDuration(72_000)).toBe("1m 12s");
    expect(formatDuration(3_780_000)).toBe("1h 3m");
  });
});
