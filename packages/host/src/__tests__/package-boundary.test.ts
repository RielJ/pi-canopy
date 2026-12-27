import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import semver from "semver";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { BUNDLED_PI_VERSION, TESTED_PI_RANGE } from "@/features/protocol/versions";

const PackageJson = z.object({
  dependencies: z.record(z.string(), z.string()).default({}),
  devDependencies: z.record(z.string(), z.string()).default({}),
});

/**
 * The host outlives server restarts and may run a different commit than the server
 * (`packages/core`), so it never loads server code. Installs are isolated, so an undeclared import
 * fails; this test keeps the dependency list clean.
 */
describe("host package boundary", () => {
  it("does not depend on @pi-canopy/core", () => {
    const pkg = PackageJson.parse(
      JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")),
    );
    const names = [...Object.keys(pkg.dependencies), ...Object.keys(pkg.devDependencies)];
    expect(names).not.toContain("@pi-canopy/core");
  });

  it("imports only workspace code that the host's code id covers", () => {
    const src = fileURLToPath(new URL("../", import.meta.url));
    const importing = readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((path) => path.endsWith(".ts") && !path.includes("__tests__"))
      .filter((path) =>
        /(?:from|import)\s*\(?\s*["']@pi-canopy\/(?!shared\/work-folders\/)/.test(
          readFileSync(join(src, path), "utf8"),
        ),
      );
    // Add the folder to `features/protocol/host-code.ts` before allowing one here.
    expect(importing).toEqual([]);
  });

  it("pins the bundled pi SDK to a release in the tested range", () => {
    const pkg = PackageJson.parse(
      JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")),
    );
    expect(pkg.dependencies["@earendil-works/pi-coding-agent"]).toBe(BUNDLED_PI_VERSION);
    expect(semver.satisfies(BUNDLED_PI_VERSION, TESTED_PI_RANGE)).toBe(true);
  });
});
