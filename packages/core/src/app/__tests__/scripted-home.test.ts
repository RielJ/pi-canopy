import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installScriptedPi, scriptedStartRefusal } from "../scripted-home";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "scripted-home-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("scriptedStartRefusal", () => {
  it("refuses the account's home, also through a symlink, and a missing HOME", () => {
    const accountHome = join(root, "me");
    const link = join(root, "link");
    mkdirSync(accountHome);
    symlinkSync(accountHome, link);
    const dataDir = join(root, "data");
    for (const home of [accountHome, link, `${accountHome}/`, "", undefined]) {
      expect(scriptedStartRefusal({ home, accountHome, dataDir })).toMatch(/throwaway/);
    }
  });

  it("refuses the real data dir under a throwaway HOME, and accepts throwaway folders", () => {
    const accountHome = join(root, "me");
    const home = join(root, "scratch");
    const realData = join(accountHome, ".local/share/pi-canopy");
    expect(scriptedStartRefusal({ home, accountHome, dataDir: realData })).toMatch(/real data dir/);
    expect(
      scriptedStartRefusal({ home, accountHome, dataDir: join(home, "data") }),
    ).toBeUndefined();
  });
});

describe("installScriptedPi", () => {
  it("installs the extension and the scripted default model, keeping other settings", () => {
    const agentDir = join(root, ".pi/agent");
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(
      join(agentDir, "settings.json"),
      JSON.stringify({ defaultProvider: "x", theme: "dark" }),
    );
    expect(installScriptedPi(root)).toBe(agentDir);
    expect(JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"))).toEqual({
      defaultProvider: "scripted",
      defaultModel: "s1",
      theme: "dark",
    });
    expect(readFileSync(join(agentDir, "extensions/scripted.ts"), "utf8")).toMatch(
      /features\/testing\/scripted-extension\.ts/,
    );
  });
});
