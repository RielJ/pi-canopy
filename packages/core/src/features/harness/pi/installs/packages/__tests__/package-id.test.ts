import { describe, expect, it } from "vitest";
import { migrateExtensionId, migrateExtensionSwitches, packageExtensionId } from "../package-id";

describe("package extension ids (install FR-32, §9)", () => {
  it("qualifies a package id with pi's scope name", () => {
    expect(packageExtensionId({ scope: "global", source: "npm:pi-foo" })).toBe(
      "package:user:npm:pi-foo",
    );
    expect(packageExtensionId({ scope: "project", source: "git:github.com/a/b" })).toBe(
      "package:project:git:github.com/a/b",
    );
  });

  it("leaves an npm version out, so a switch survives a version change (F161)", () => {
    expect(packageExtensionId({ scope: "global", source: "npm:@scope/pi-foo@1.2.3" })).toBe(
      "package:user:npm:@scope/pi-foo",
    );
    expect(migrateExtensionId("package:project:npm:pi-foo@1.2.3")).toBe(
      "package:project:npm:pi-foo",
    );
    expect(migrateExtensionId("package:npm:pi-foo@1.2.3")).toBe("package:user:npm:pi-foo");
  });

  it("maps an old package id to the user scope and leaves every other id alone", () => {
    expect(migrateExtensionId("package:npm:pi-foo")).toBe("package:user:npm:pi-foo");
    expect(migrateExtensionId("package:./local/pkg")).toBe("package:user:./local/pkg");
    expect(migrateExtensionId("package:user:npm:pi-foo")).toBe("package:user:npm:pi-foo");
    expect(migrateExtensionId("package:project:npm:pi-foo")).toBe("package:project:npm:pi-foo");
    expect(migrateExtensionId("global:guard")).toBe("global:guard");
    expect(migrateExtensionId("project:package:x")).toBe("project:package:x");
  });

  it("renames old switches; on a conflict the new id's value wins", () => {
    expect(
      migrateExtensionSwitches({
        "package:npm:a": true,
        "package:npm:b": true,
        "package:user:npm:b": false,
        "global:guard": false,
      }),
    ).toEqual({ "package:user:npm:a": true, "package:user:npm:b": false, "global:guard": false });
    expect(migrateExtensionSwitches({})).toEqual({});
  });
});
