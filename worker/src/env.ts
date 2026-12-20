import type { CommitMessage } from "./commit-message";

export interface Env {
  COMMITS: DurableObjectNamespace<CommitMessage>;
  DISCORD_WEBHOOK_URL: string;
  GITHUB_WEBHOOK_SECRET: string;
  /** Comma list of workflow names to ignore. */
  IGNORE_WORKFLOWS?: string;
}
