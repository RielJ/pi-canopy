import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as sdk from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  writeFileExtension,
  writeFolderExtension,
  writePackage,
  writeSettings,
} from "@/features/testing/fixture-extensions";
import { loadSessionSettings, packageName } from "../deny-list-loader";

let root: string;
let agentDir: string;
let cwd: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "canopy-deny-"));
  agentDir = join(root, "agent");
  cwd = mkdtempSync(join(root, "cwd-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** The extension entry files pi would load with these settings. */
async function enabledExtensions(settingsManager: sdk.SettingsManager): Promise<string[]> {
  const packageManager = new sdk.DefaultPackageManager({ cwd, agentDir, settingsManager });
  const resolved = await packageManager.resolve(async () => "skip");
  return resolved.extensions
    .filter((resource) => resource.enabled)
    .map((resource) => resource.path);
}

describe("packageName", () => {
  it.each([
    ["npm:pi-vim", "pi-vim"],
    ["npm:pi-btw@0.8.1", "pi-btw"],
    ["npm:@juicesharp/rpiv-ask-user-question", "@juicesharp/rpiv-ask-user-question"],
    ["npm:@scope/name@2.0.0", "@scope/name"],
    ["../../personal/contribs/pi-agent-browser-native", "pi-agent-browser-native"],
    ["/abs/path/pkg/", "pkg"],
    ["git:github.com/owner/repo.git", "repo"],
  ])("%s → %s", (source, name) => {
    expect(packageName(source)).toBe(name);
  });
});

describe("loadSessionSettings", () => {
  it("leaves denied folder, file and package extensions out and keeps the rest", async () => {
    const kept = writeFolderExtension(agentDir, "kept", "kept_tool");
    const deniedFolder = writeFolderExtension(agentDir, "idle", "idle_tool");
    const deniedFile = writeFileExtension(agentDir, "pi-notify.ts", "notify_tool");
    const pkg = writePackage(join(root, "pkgs"), "pi-vim", "vim_tool");
    writeSettings(agentDir, { packages: [pkg] });

    const { settingsManager, denied } = await loadSessionSettings({
      sdk,
      agentDir,
      cwd,
      deny: [
        { name: "idle", reason: "r1" },
        { name: "pi-notify.ts", reason: "r2" },
        { name: "pi-vim", reason: "r3" },
        { name: "not-installed", reason: "r4" },
      ],
    });

    const enabled = await enabledExtensions(settingsManager);
    expect(enabled).toContain(kept);
    expect(enabled).not.toContain(deniedFolder);
    expect(enabled).not.toContain(deniedFile);
    expect(enabled).not.toContain(join(pkg, "ext.ts"));
    expect(denied.map((entry) => [entry.name, entry.reason])).toEqual(
      expect.arrayContaining([
        ["idle", "r1"],
        ["pi-notify.ts", "r2"],
        ["pi-vim", "r3"],
      ]),
    );
    expect(denied).toHaveLength(3);
  });

  it("loads everything when nothing is denied", async () => {
    const folder = writeFolderExtension(agentDir, "idle", "idle_tool");
    const { settingsManager, denied } = await loadSessionSettings({ sdk, agentDir, cwd, deny: [] });
    expect(await enabledExtensions(settingsManager)).toContain(folder);
    expect(denied).toEqual([]);
  });

  it("never writes the user's settings file", async () => {
    writeSettings(agentDir, { defaultThinkingLevel: "low", packages: [] });
    const path = join(agentDir, "settings.json");
    const before = { text: readFileSync(path, "utf8"), mtime: statSync(path).mtimeMs };

    const { settingsManager } = await loadSessionSettings({
      sdk,
      agentDir,
      cwd,
      deny: [{ name: "idle", reason: "r" }],
      overrides: { compaction: { enabled: false } },
    });
    settingsManager.setDefaultThinkingLevel("high");
    await settingsManager.flush();

    expect(readFileSync(path, "utf8")).toBe(before.text);
    expect(statSync(path).mtimeMs).toBe(before.mtime);
  });
});
