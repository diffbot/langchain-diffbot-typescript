import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

/*
  This suite runs the package inside workerd, but it is not the check for "needs
  no nodejs_compat": wrangler.test.jsonc turns that flag on for the test pool's
  own internals. `pnpm check` (wrangler deploy --dry-run against wrangler.jsonc's
  empty compatibility_flags) is what proves that claim, and is what CI runs.

  CI does not run this suite yet. Under Vitest 3 and vitest-pool-workers 0.8 it
  failed to load langsmith's `node:worker_threads` import (vitejs/vite#18340);
  it passes with Vitest 4 and vitest-pool-workers 0.23, so it can be enabled.
*/
export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.test.jsonc" } })],
});
