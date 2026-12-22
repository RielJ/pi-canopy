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
import { type DenyEntry, packageName } from "@/features/protocol/deny-defaults";
import { loadSessionSettings } from "../deny-list-loader";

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

  describe("entries for one copy", () => {
    const load = async (deny: DenyEntry[]) =>
      enabledExtensions((await loadSessionSettings({ sdk, agentDir, cwd, deny })).settingsManager);
    const folder = (name: string, scope: "global" | "project"): DenyEntry => ({
      name,
      reason: "off",
      only: { kind: "folder", scope },
    });
    const pkg = (name: string, scope: "global" | "project", source: string): DenyEntry => ({
      name,
      reason: "off",
      only: { kind: "package", scope, source },
    });

    it("leaves out the global or the project extension of the same name, not both", async () => {
      const projectDir = join(cwd, ".pi");
      const globalGuard = writeFolderExtension(agentDir, "guard", "global_guard");
      const projectGuard = writeFileExtension(projectDir, "guard.ts", "project_guard");

      const withoutGlobal = await load([folder("guard", "global")]);
      expect(withoutGlobal).toContain(projectGuard);
      expect(withoutGlobal).not.toContain(globalGuard);
      const withoutProject = await load([folder("guard.ts", "project")]);
      expect(withoutProject).toContain(globalGuard);
      expect(withoutProject).not.toContain(projectGuard);
    });

    it("leaves a package alone when an extension folder of its name is off", async () => {
      const guard = writeFolderExtension(agentDir, "guard", "folder_guard");
      const source = writePackage(join(root, "pkgs"), "guard", "package_guard");
      writeSettings(agentDir, { packages: [source] });

      expect(await load([folder("guard", "global")])).toEqual([join(source, "ext.ts")]);
      expect(await load([pkg("guard", "global", source)])).toEqual([guard]);
    });

    it("goes by the package's scope, and loads the user's copy when the project's is off", async () => {
      const user = writePackage(join(agentDir, "npm", "node_modules"), "@acme/kit", "user_kit");
      const own = writePackage(join(cwd, ".pi", "npm", "node_modules"), "@acme/kit", "own_kit");
      writeSettings(agentDir, { packages: ["npm:@acme/kit"] });
      writeSettings(join(cwd, ".pi"), { packages: ["npm:@acme/kit@1.0.0"] });
      const userOff = pkg("@acme/kit", "global", "npm:@acme/kit");
      const ownOff = pkg("@acme/kit", "project", "npm:@acme/kit@1.0.0");

      expect(await load([])).toEqual([join(own, "ext.ts")]);
      expect(await load([userOff])).toEqual([join(own, "ext.ts")]);
      expect(await load([ownOff])).toEqual([join(user, "ext.ts")]);
      expect(await load([userOff, ownOff])).toEqual([]);
    });

    it("keeps an npm package off whatever version either side names", async () => {
      writePackage(join(agentDir, "npm", "node_modules"), "@acme/kit", "user_kit");
      const withVersion = "npm:@acme/kit@1.0.0";
      const without = "npm:@acme/kit";
      writeSettings(agentDir, { packages: [withVersion] });
      expect(await load([pkg("@acme/kit", "global", without)])).toEqual([]);
      writeSettings(agentDir, { packages: [without] });
      expect(await load([pkg("@acme/kit", "global", withVersion)])).toEqual([]);
    });

    it("loads the user's copy of a local package when the project's is off", async () => {
      const dir = writePackage(join(root, "pkgs"), "kit", "kit_tool");
      const other = writePackage(join(agentDir, "pkgs"), "kit", "other_kit");
      const fromProject = "../../pkgs/kit";
      writeSettings(join(cwd, ".pi"), { packages: [fromProject] });
      const ownOff = pkg("kit", "project", fromProject);

      writeSettings(agentDir, { packages: ["../pkgs/kit"] });
      expect(await load([ownOff])).toEqual([join(dir, "ext.ts")]);
      expect(await load([ownOff, pkg("kit", "global", "../pkgs/kit")])).toEqual([]);
      // Another folder of the same name is another package.
      writeSettings(agentDir, { packages: ["./pkgs/kit"] });
      expect(await load([ownOff])).toEqual([join(other, "ext.ts")]);
    });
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
