import { configDefaults, defineConfig } from "vitest/config";
import webConfig from "./packages/web/vite.config.ts";

const { test: webTest = {}, ...webVite } = webConfig;

/**
 * `just bench`: the timing budgets, one file at a time so they do not compete for the CPU.
 * The web config excludes `*.bench.test.ts(x)`, so this one replaces its `include` and `exclude`.
 * Spread, not `extends`, which would concatenate the arrays and keep the exclusion.
 */
export default defineConfig({
  test: {
    projects: [
      {
        ...webVite,
        root: "./packages/web",
        test: {
          ...webTest,
          include: ["src/**/*.bench.test.{ts,tsx}"],
          exclude: configDefaults.exclude,
        },
      },
    ],
    fileParallelism: false,
  },
});
