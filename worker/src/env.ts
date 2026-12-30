import type { CommitMessage } from "./commit-message";

export interface Env {
  COMMITS: DurableObjectNamespace<CommitMessage>;
  DISCORD_WEBHOOK_URL: string;
  GITHUB_WEBHOOK_SECRET: string;
  /** Bearer token for Tally POST /api/releases (release automation); unset skips Tally. */
  TALLY_RELEASE_TOKEN?: string;
  /** Comma list of workflow names to ignore. */
  IGNORE_WORKFLOWS?: string;
  /** Clearer names for Cloudflare builds, by the name GitHub gives them. */
  BUILD_LABELS?: Record<string, string>;
}
