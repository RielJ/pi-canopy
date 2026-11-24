import { defineConfig } from "vitest/config";

/**
 * `just bench`: the timing budgets, one file at a time so they do not compete for the CPU. The
 * recipe passes `.bench.test` as a file filter, so only `*.bench.test.ts(x)` run.
 */
export default defineConfig({
  test: {
    projects: ["packages/server", "packages/web"],
    fileParallelism: false,
  },
});
