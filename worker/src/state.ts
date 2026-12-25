export interface CommitInfo {
  repo: string;
  sha: string;
  branch: string;
  title: string;
  author: string;
  commitUrl: string;
  prUrl: string | null;
}

/** Latest known state of one workflow (per trigger event) for a commit. */
export interface RunState {
  /** `${workflow_id}:${event}` — a push run and a PR run of one workflow are separate lines. */
  key: string;
  name: string;
  event: string;
  runId: number;
  attempt: number;
  status: string;
  conclusion: string | null;
  url: string;
  createdAt: string;
  startedAt: string | null;
  updatedAt: string;
}

export interface Update {
  commit: CommitInfo;
  run: RunState;
}

/** Everything one Durable Object (one repo + commit) stores. */
export interface Group {
  commit: CommitInfo;
  runs: Record<string, RunState>;
  messageId: string | null;
  /** Bumped on every accepted change. */
  version: number;
  /** The version last rendered to Discord. */
  synced: number;
  /** Epoch ms of the last accepted change. */
  lastUpdate: number;
  /** Discord calls failed in a row; missing on groups stored before this field. */
  failures?: number;
}

const STATUS_RANK: Record<string, number> = {
  requested: 0,
  pending: 0,
  waiting: 0,
  queued: 1,
  in_progress: 2,
  completed: 3,
};

function rank(status: string): number {
  return STATUS_RANK[status] ?? 0;
}

/** Whether `next` should replace `prev` (both for the same workflow + event). */
export function isNewer(prev: RunState, next: RunState): boolean {
  if (next.runId !== prev.runId) {
    const created = Date.parse(next.createdAt) - Date.parse(prev.createdAt);
    return created === 0 ? next.runId > prev.runId : created > 0;
  }
  if (next.attempt !== prev.attempt) {
    return next.attempt > prev.attempt;
  }
  if (prev.status === "completed" && next.status !== "completed") {
    return false;
  }
  const updated = Date.parse(next.updatedAt) - Date.parse(prev.updatedAt);
  if (updated !== 0) {
    return updated > 0;
  }
  return rank(next.status) > rank(prev.status);
}

/** Applies an update; `changed` is false when it was stale or a duplicate. */
export function merge(
  prev: Group | undefined,
  update: Update,
  now: number,
): { group: Group; changed: boolean } {
  if (!prev) {
    return {
      changed: true,
      group: {
        commit: update.commit,
        runs: { [update.run.key]: update.run },
        messageId: null,
        version: 1,
        synced: 0,
        lastUpdate: now,
      },
    };
  }
  const existing = prev.runs[update.run.key];
  if (existing && !isNewer(existing, update.run)) {
    return { group: prev, changed: false };
  }
  return {
    changed: true,
    group: {
      ...prev,
      commit: {
        ...prev.commit,
        prUrl: prev.commit.prUrl ?? update.commit.prUrl,
        title: prev.commit.title || update.commit.title,
        author: prev.commit.author || update.commit.author,
        branch:
          update.run.event === "push"
            ? update.commit.branch
            : prev.commit.branch,
      },
      runs: { ...prev.runs, [update.run.key]: update.run },
      version: prev.version + 1,
      lastUpdate: now,
    },
  };
}
