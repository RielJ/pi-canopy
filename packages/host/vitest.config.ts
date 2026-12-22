import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { scopeGuard } from "../../scripts/vitest-scope-guard";

export default defineConfig({
  plugins: [scopeGuard()],
  resolve: { tsconfigPaths: true },
  test: {
    name: "host",
    // No test reaches the network or a model (scripts/vitest-offline-guard.ts).
    setupFiles: [fileURLToPath(new URL("../../scripts/vitest-offline-guard.ts", import.meta.url))],
    environment: "node",
    // Not `forks`: vitest starts those with an API that Bun lacks.
    pool: "threads",
    include: ["src/**/*.test.ts"],
  },
});
