import { readFileSync } from "node:fs";
import semver from "semver";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { BUNDLED_PI_VERSION, TESTED_PI_RANGE } from "@/features/protocol/versions";

const PackageJson = z.object({
  dependencies: z.record(z.string(), z.string()).default({}),
  devDependencies: z.record(z.string(), z.string()).default({}),
});

/**
 * The host outlives server restarts and may run a different commit than the server, so it never
 * loads server code. `bun lint` rejects the import (`bunfig.toml`, "No package imports
 * @pi-canopy/server"); this test keeps the dependency list clean, which lint cannot see.
 */
describe("host package boundary", () => {
  it("does not depend on @pi-canopy/server", () => {
    const pkg = PackageJson.parse(
      JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")),
    );
    const names = [...Object.keys(pkg.dependencies), ...Object.keys(pkg.devDependencies)];
    expect(names).not.toContain("@pi-canopy/server");
  });

  it("pins the bundled pi SDK to a release in the tested range", () => {
    const pkg = PackageJson.parse(
      JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")),
    );
    expect(pkg.dependencies["@earendil-works/pi-coding-agent"]).toBe(BUNDLED_PI_VERSION);
    expect(semver.satisfies(BUNDLED_PI_VERSION, TESTED_PI_RANGE)).toBe(true);
  });
});
