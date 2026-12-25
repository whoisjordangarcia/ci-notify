import { DurableObject } from "cloudflare:workers";

import { DiscordError, syncMessage, type SyncResult } from "./discord";
import { render } from "./embed";
import type { Env } from "./env";
import { merge, type Group, type Update } from "./state";

/** Coalesces bursts of events (requested + in_progress arrive together) into one edit. */
export const SYNC_DELAY_MS = 2000;
/** Storage is deleted this long after the last accepted update. */
export const RETAIN_MS = 7 * 24 * 60 * 60 * 1000;
/** Longest wait between tries while Discord is failing. */
const MAX_BACKOFF_MS = 60 * 60 * 1000;

/** 2 s, 4 s, 8 s, … up to an hour. */
function backoff(failures: number): number {
  return Math.min(SYNC_DELAY_MS * 2 ** (failures - 1), MAX_BACKOFF_MS);
}

const KEY = "group";

/**
 * One instance per repo + commit SHA. Webhook events only update storage and
 * schedule the alarm; the alarm is the only code that talks to Discord, so
 * there is never more than one message per commit and failures are retried.
 */
export class CommitMessage extends DurableObject<Env> {
  async update(update: Update): Promise<boolean> {
    const kv = this.ctx.storage.kv;
    const { group, changed } = merge(kv.get<Group>(KEY), update, Date.now());
    if (!changed) {
      return false;
    }
    kv.put(KEY, group);
    await this.ctx.storage.setAlarm(Date.now() + SYNC_DELAY_MS);
    return true;
  }

  /** Test/debug helper: the stored state. */
  getGroup(): Group | undefined {
    return this.ctx.storage.kv.get<Group>(KEY);
  }

  override async alarm(): Promise<void> {
    const { storage } = this.ctx;
    const group = storage.kv.get<Group>(KEY);
    if (!group) {
      await storage.deleteAll();
      return;
    }

    // First, so a commit Discord never accepted is cleaned up too.
    if (Date.now() >= group.lastUpdate + RETAIN_MS) {
      await storage.deleteAll();
      return;
    }

    if (group.synced < group.version) {
      const { version } = group;
      let result: SyncResult;
      try {
        result = await syncMessage(
          this.env.DISCORD_WEBHOOK_URL,
          group.messageId,
          render(group),
        );
      } catch (e) {
        // A thrown alarm is retried by the platform only a few times, then
        // dropped for good. Scheduling our own survives a long outage.
        await this.retryLater(group, e);
        return;
      }
      if (!result.ok) {
        await storage.setAlarm(Date.now() + result.retryAfterMs);
        return;
      }
      // Re-read: updates may have landed while Discord was answering.
      const latest = storage.kv.get<Group>(KEY) ?? group;
      let action = "edit";
      if (!result.messageId) {
        action = "delete";
      } else if (result.messageId !== group.messageId) {
        action = "create";
      }
      // oxlint-disable-next-line no-console -- message ids in the logs make live checks possible
      console.log(
        JSON.stringify({
          discord: action,
          repo: latest.commit.repo,
          sha: latest.commit.sha,
          version,
          messageId: result.messageId ?? group.messageId,
        }),
      );
      latest.messageId = result.messageId;
      latest.synced = Math.max(latest.synced, version);
      latest.failures = 0;
      storage.kv.put(KEY, latest);
      await storage.setAlarm(
        latest.synced < latest.version
          ? Date.now() + SYNC_DELAY_MS
          : latest.lastUpdate + RETAIN_MS,
      );
      return;
    }

    await storage.setAlarm(group.lastUpdate + RETAIN_MS);
  }

  private async retryLater(group: Group, error: unknown): Promise<void> {
    const { storage } = this.ctx;
    // Re-read: updates may have landed while Discord was failing.
    const latest = storage.kv.get<Group>(KEY) ?? group;
    const failures = (latest.failures ?? 0) + 1;
    storage.kv.put(KEY, { ...latest, failures });
    // oxlint-disable-next-line no-console -- status or error name only, never the webhook URL
    console.error(
      JSON.stringify({
        discord: "failed",
        repo: latest.commit.repo,
        sha: latest.commit.sha,
        failures,
        error:
          error instanceof DiscordError
            ? error.message
            : error instanceof Error
              ? error.name
              : "error",
      }),
    );
    await storage.setAlarm(
      Date.now() +
        (latest.version > group.version ? SYNC_DELAY_MS : backoff(failures)),
    );
  }
}
