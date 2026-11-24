import { defineConfig } from "vitest/config";
import { scopeGuard } from "../../scripts/vitest-scope-guard";

export default defineConfig({
  plugins: [scopeGuard()],
  resolve: { tsconfigPaths: true },
  test: {
    name: "shared",
    include: ["src/**/*.test.ts"],
  },
});
