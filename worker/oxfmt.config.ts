import { defineConfig } from "oxfmt";
import { oxfmt } from "oxlint-config-sahgood";

export default defineConfig({
  ...oxfmt,
  ignorePatterns: ["bun.lock", "dist/**", ".wrangler/**"],
});
