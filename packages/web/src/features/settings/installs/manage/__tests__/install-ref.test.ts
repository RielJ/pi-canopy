import { describe, expect, it } from "vitest";
import { extensionRef, refKey, rowTarget, skillRef, unversionedSource } from "../install-ref";

describe("unversionedSource", () => {
  it.each([
    ["npm:pi-foo@1.2.3", "npm:pi-foo"],
    ["npm:@scope/pi-foo@1.2.3", "npm:@scope/pi-foo"],
    ["npm:pi-foo", "npm:pi-foo"],
    ["git:github.com/o/r@v1", "git:github.com/o/r@v1"],
    ["/Users/dev/pkg", "/Users/dev/pkg"],
  ])("%s → %s", (source, expected) => {
    expect(unversionedSource(source)).toBe(expected);
  });
});

describe("row refs", () => {
  it("gives actions only to canopy skills that are not bundled in a package", () => {
    expect(skillRef({ name: "tdd", installedBy: "canopy" })).toEqual({
      kind: "skill",
      name: "tdd",
    });
    expect(skillRef({ name: "tdd", installedBy: "local" })).toBeUndefined();
    expect(
      skillRef({ name: "lint", installedBy: "canopy", fromPackage: "npm:pi-lint@1.0.0" }),
    ).toBeUndefined();
  });

  it("gives actions only to canopy packages, keyed by the source without version", () => {
    expect(
      extensionRef({
        id: "package:npm:@acme/pi-x@2.0.1",
        source: "package",
        installedBy: "canopy",
      }),
    ).toEqual({ kind: "package", source: "npm:@acme/pi-x" });
    expect(
      extensionRef({ id: "package:npm:pi-x", source: "package", installedBy: "local" }),
    ).toBeUndefined();
    expect(extensionRef({ id: "guard", source: "global", installedBy: "canopy" })).toBeUndefined();
  });

  it("targets the row's own scope and keys refs per scope", () => {
    expect(rowTarget("global", "p-1")).toEqual({ scope: "global" });
    expect(rowTarget("project", "p-1")).toEqual({ scope: "project", projectId: "p-1" });
    const ref = { kind: "skill", name: "tdd" } as const;
    expect(refKey(ref, { scope: "global" })).not.toBe(
      refKey(ref, { scope: "project", projectId: "p-1" }),
    );
  });
});
