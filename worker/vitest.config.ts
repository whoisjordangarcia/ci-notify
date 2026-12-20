import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          GITHUB_WEBHOOK_SECRET: "test-webhook-secret",
          DISCORD_WEBHOOK_URL: "https://discord.test/api/webhooks/1/token",
        },
      },
    }),
  ],
  test: { include: ["test/**/*.test.ts"] },
});
