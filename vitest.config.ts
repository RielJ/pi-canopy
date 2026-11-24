import { configDefaults, defineConfig } from "vitest/config";

/**
 * Timing budgets (AC-9, the §6.7 layout budget, F20 projection startup) live in
 * `*.bench.test.ts(x)`. `pnpm test` skips them; `just bench` runs them with
 * `vitest.bench.config.ts`, so machine load cannot fail `just check`.
 */
export const BENCH_FILES = "**/*.bench.test.{ts,tsx}";

/** Each package's own config, plus the bench exclusion. */
function packageProject(name: string, config: string) {
  return {
    extends: `./packages/${name}/${config}`,
    root: `./packages/${name}`,
    test: { name, exclude: [...configDefaults.exclude, BENCH_FILES] },
  };
}

export default defineConfig({
  test: {
    projects: [
      packageProject("shared", "vitest.config.ts"),
      packageProject("server", "vitest.config.ts"),
      packageProject("web", "vite.config.ts"),
      { test: { name: "scripts", include: ["scripts/**/*.test.ts"], environment: "node" } },
    ],
  },
});
