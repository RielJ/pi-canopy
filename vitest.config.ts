import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig, type TestProjectInlineConfiguration } from "vitest/config";
import webConfig from "./packages/web/vite.config.ts";
import "./scripts/vitest-real-git.ts";
import { scopeGuard } from "./scripts/vitest-scope-guard.ts";

/**
 * Timing budgets (the §6.7 layout budget) live in `*.bench.test.ts(x)`. `bun run test` skips
 * them; `just bench` runs them with `vitest.bench.config.ts`, so machine load cannot fail
 * `just check`.
 */
export const BENCH_FILES = "**/*.bench.test.{ts,tsx}";

const EXCLUDE = [...configDefaults.exclude, BENCH_FILES];

/** Every project loads it first: no test reaches the network or a model (PI_CANOPY_LIVE=1 opts out). */
const OFFLINE_GUARD = fileURLToPath(new URL("./scripts/vitest-offline-guard.ts", import.meta.url));

/*
 * Speed (measured in .pi/bench/vitest-ledger.tsv; full suite 61–81 s, 460–527 s CPU before,
 * 43–44 s, 173–175 s CPU after):
 * - Node-only tests share their workers across files (`isolate: false`). A test that changes
 *   module state or globals must undo it in `afterEach`.
 * - Web `*.test.ts` files run in plain Node. A web test that needs the DOM is `*.test.tsx`, even
 *   without JSX ("window is not defined" means: rename it).
 * - The `*.test.tsx` files run in `threads`, each with its own jsdom. `vmThreads` never gave memory
 *   back on Bun: 7.8 GB and 87 s, against 2.3 GB and 68 s, for 12% less CPU.
 * - `vitest-real-git.ts` skips the macOS git launcher, which took about 40% of the core tests' CPU.
 * - At most half the cores, so a run beside other agents does not starve the machine.
 */
/** Every project, or vitest refuses to group them ("different 'maxWorkers'"). Root `maxWorkers`
 * does not reach projects built with `extends`. */
const WORKERS = { maxWorkers: "50%" } as const;
const NODE_ONLY = { ...WORKERS, pool: "threads", isolate: false } as const;

/** The shared, host and core packages: their own config, plus the bench exclusion. */
function packageProject(name: "shared" | "host" | "core"): TestProjectInlineConfiguration {
  return {
    extends: `./packages/${name}/vitest.config.ts`,
    root: `./packages/${name}`,
    test: { name, exclude: EXCLUDE, ...NODE_ONLY },
  };
}

/**
 * The web package's Vite config (plugins, `@/` alias) with one test block. Spread, not `extends`:
 * `extends` concatenates arrays, so `include` would keep the package's own pattern.
 */
function webProject(test: NonNullable<TestProjectInlineConfiguration["test"]>) {
  const { test: packageTest = {}, ...vite } = webConfig;
  return {
    ...vite,
    root: "./packages/web",
    test: { ...packageTest, exclude: EXCLUDE, ...test },
  } satisfies TestProjectInlineConfiguration;
}

export default defineConfig({
  test: {
    projects: [
      packageProject("shared"),
      packageProject("host"),
      packageProject("core"),
      webProject({
        name: "web-unit",
        include: ["src/**/*.test.ts"],
        environment: "node",
        setupFiles: [OFFLINE_GUARD],
        ...NODE_ONLY,
      }),
      webProject({
        name: "web-dom",
        include: ["src/**/*.test.tsx"],
        ...WORKERS,
        pool: "threads",
        setupFiles: [OFFLINE_GUARD, "./src/test/setup.ts"],
      }),
      {
        plugins: [scopeGuard()],
        test: {
          name: "scripts",
          include: ["scripts/**/*.test.ts"],
          setupFiles: [OFFLINE_GUARD],
          environment: "node",
          ...NODE_ONLY,
        },
      },
    ],
  },
});
