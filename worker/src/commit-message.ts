import { DurableObject } from "cloudflare:workers";

import { syncMessage } from "./discord";
import { failedRuns, render } from "./embed";
import type { Env } from "./env";
import { merge, type Group, type Update } from "./state";

/** Coalesces bursts of events (requested + in_progress arrive together) into one edit. */
export const SYNC_DELAY_MS = 2000;
/** Storage is deleted this long after the last accepted update. */
export const RETAIN_MS = 7 * 24 * 60 * 60 * 1000;

const KEY = "group";

/**
 * One instance per repo + commit SHA. Webhook events only update storage and
 * schedule the alarm; the alarm is the only code that talks to Discord, so
 * there is never more than one message per commit and failures are retried.
 *
 * Discord does not alert for an edit, so a run that fails is posted as a new
 * message. The next alarm deletes the one it replaced.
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
    let group = storage.kv.get<Group>(KEY);
    if (!group) {
      await storage.deleteAll();
      return;
    }

    if (group.replacedId) {
      const result = await syncMessage(
        this.env.DISCORD_WEBHOOK_URL,
        group.replacedId,
        null,
      );
      if (!result.ok) {
        await storage.setAlarm(Date.now() + result.retryAfterMs);
        return;
      }
      group = { ...(storage.kv.get<Group>(KEY) ?? group), replacedId: null };
      storage.kv.put(KEY, group);
    }

    if (group.synced < group.version) {
      const { version } = group;
      const message = render(group);
      const failed = failedRuns(group);
      const known = new Set(group.alerted);
      const replace =
        message !== null &&
        group.messageId !== null &&
        failed.some((run) => !known.has(run));
      const result = await syncMessage(
        this.env.DISCORD_WEBHOOK_URL,
        replace ? null : group.messageId,
        message,
      );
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
      latest.replacedId = replace ? group.messageId : null;
      latest.alerted = failed;
      latest.messageId = result.messageId;
      latest.synced = Math.max(latest.synced, version);
      storage.kv.put(KEY, latest);
      await storage.setAlarm(
        latest.replacedId || latest.synced < latest.version
          ? Date.now() + SYNC_DELAY_MS
          : latest.lastUpdate + RETAIN_MS,
      );
      return;
    }

    if (Date.now() >= group.lastUpdate + RETAIN_MS) {
      await storage.deleteAll();
      return;
    }
    await storage.setAlarm(group.lastUpdate + RETAIN_MS);
  }
}
