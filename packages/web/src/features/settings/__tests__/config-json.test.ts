import {
  GlobalSettingsViewSchema,
  ProjectSettingsViewSchema,
} from "@pi-canopy/shared/settings/project-settings";
import { describe, expect, it } from "vitest";
import { formatConfig, formatIssuePath, parseConfig } from "../config-json";

describe("parseConfig", () => {
  it("parses valid settings and fills the defaults", () => {
    const result = parseConfig(
      '{"harness":"pi","name":"shop","baseBranch":"main"}',
      ProjectSettingsViewSchema,
    );
    expect(result).toEqual({
      ok: true,
      value: {
        harness: "pi",
        name: "shop",
        baseBranch: "main",
        skills: {},
        extensions: {},
        driverWaveCap: 5,
        runCommands: [],
        readFolders: [],
        previews: [],
        checkCommands: {},
        worktreeSetup: { install: null, copyFiles: [] },
      },
    });
  });

  it("rejects text that is not JSON", () => {
    const result = parseConfig("{name: shop}", ProjectSettingsViewSchema);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.errors[0]).toMatch(/^Invalid JSON: /);
  });

  it("lists schema errors with their field paths", () => {
    const result = parseConfig(
      JSON.stringify({
        harness: "pi",
        buildCap: 0,
        browseRoots: ["~/code"],
        skills: { tdd: "yes" },
      }),
      GlobalSettingsViewSchema,
    );
    expect(result.ok).toBe(false);
    const errors = result.ok ? [] : result.errors;
    expect(errors.some((line) => line.startsWith("buildCap: "))).toBe(true);
    expect(errors.some((line) => line.startsWith("browseRoots[0]: "))).toBe(true);
    expect(errors.some((line) => line.startsWith("skills.tdd: "))).toBe(true);
  });

  it("names the root when the value is not an object", () => {
    const result = parseConfig("[]", ProjectSettingsViewSchema);
    expect(!result.ok && result.errors[0]).toMatch(/^\(root\): /);
  });
});

describe("formatIssuePath", () => {
  it("joins keys with dots and indexes with brackets", () => {
    expect(formatIssuePath(["a", 0, "b"])).toBe("a[0].b");
  });
});

describe("formatConfig", () => {
  it("pretty-prints with a final newline", () => {
    expect(formatConfig({ a: 1 })).toBe('{\n  "a": 1\n}\n');
  });
});
