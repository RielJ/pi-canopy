import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import "../../scripts/vitest-real-git";
import { scopeGuard } from "../../scripts/vitest-scope-guard";

export default defineConfig({
  plugins: [scopeGuard()],
  resolve: { tsconfigPaths: true },
  test: {
    name: "core",
    setupFiles: [
      // No test reaches the network or a model.
      fileURLToPath(new URL("../../scripts/vitest-offline-guard.ts", import.meta.url)),
      fileURLToPath(new URL("../../scripts/vitest-patient-waits.ts", import.meta.url)),
    ],
    // These run real git, tmux and processes, which are several times slower on a busy machine.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    expect: { poll: { timeout: 5_000 } },
    environment: "node",
    // Not `forks`: vitest starts those with an API that Bun lacks.
    pool: "threads",
    include: ["src/**/*.test.ts"],
  },
});
