import { describe, expect, it } from "vitest";
import { denyReason, switchedOff } from "../session-deny";

describe("switchedOff", () => {
  it.each([
    ["package:user:npm:@scope/name", "@scope/name", "global", "npm:@scope/name"],
    ["package:project:npm:pi-btw@0.8.1", "pi-btw", "project", "npm:pi-btw@0.8.1"],
    ["package:user:npm:@scope/name@2.0.0", "@scope/name", "global", "npm:@scope/name@2.0.0"],
    ["package:user:../contribs/pi-x", "pi-x", "global", "../contribs/pi-x"],
  ])("%s names the package in its scope", (id, name, scope, source) => {
    expect(switchedOff({ [id]: false })).toEqual([
      { name, reason: "switched off in Settings", only: { kind: "package", scope, source } },
    ]);
  });

  it("names a top-level extension as a folder and as a file", () => {
    const entries = switchedOff({ "global:guard": false });
    expect(entries.map((entry) => entry.name)).toEqual(["guard", "guard.ts", "guard.js"]);
    expect(entries.every((entry) => entry.only?.scope === "global")).toBe(true);
    expect(switchedOff({ "project:guard": false })[0]?.only).toEqual({
      kind: "folder",
      scope: "project",
    });
  });

  it("skips what is on and ids of no known form", () => {
    expect(switchedOff({ "global:guard": true, guard: false })).toEqual([]);
  });
});

describe("denyReason", () => {
  const deny = [
    { name: "pi-notify.ts", reason: "headless" },
    { name: "@scope/name", reason: "replaced" },
  ];
  const reason = (id: string, path: string) => denyReason({ extension: { id, path }, deny });

  it("finds a file by its file name and a package by its name", () => {
    expect(reason("global:pi-notify", "/a/extensions/pi-notify.ts")).toBe("headless");
    expect(reason("package:user:npm:@scope/name@1.0.0", "/n/@scope/name")).toBe("replaced");
  });

  it("does not take a folder for the file on the list", () => {
    expect(reason("global:pi-notify", "/a/extensions/pi-notify")).toBeUndefined();
  });
});
