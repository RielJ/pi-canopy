import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PackagePreview } from "@pi-canopy/shared/installs/install";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  InstallError,
  type PackageInstaller,
  type ResolvedTarget,
  type Staged,
} from "../../installer";
import { type FixtureRegistry, startFixtureRegistry } from "../package-fixtures/registry";
import { createPackageInstaller } from "../package-installer";
import { listPackageRecords, scopeDirs } from "../../records";

const SKILL = "---\nname: demo-skill\ndescription: A demo skill.\n---\n\nBody.\n";
const EXTENSION = "export default function (pi) {}\n";
const MARKER_SCRIPT = "node -e \"require('fs').writeFileSync('ran.txt','1')\"";

let registry: FixtureRegistry;
let root: string;
let installer: PackageInstaller;
let globalTarget: ResolvedTarget;
let projectTarget: ResolvedTarget;

beforeAll(async () => {
  registry = await startFixtureRegistry();
  await registry.publish({
    name: "pi-demo",
    version: "1.0.0",
    packageJson: {
      description: "Demo package",
      repository: "git+https://github.com/acme/pi-demo.git",
      pi: { extensions: ["./extensions"], skills: ["./skills"] },
    },
    files: { "extensions/demo.ts": EXTENSION, "skills/demo-skill/SKILL.md": SKILL },
  });
  await registry.publish({
    name: "pi-scripted",
    version: "2.0.0",
    packageJson: { scripts: { postinstall: MARKER_SCRIPT, test: "vitest" } },
    files: { "skills/x/SKILL.md": SKILL },
  });
  await registry.publish({
    name: "pi-broken",
    version: "1.0.0",
    packageJson: { dependencies: { "pi-missing-dependency": "1.0.0" } },
  });
}, 120_000);

afterAll(() => registry.close());

let previewCount = 0;
function preview(source: string, target: ResolvedTarget): Promise<Staged<PackagePreview>> {
  previewCount += 1;
  return installer.preview({
    source,
    target,
    previewId: `p${previewCount}`,
    expiresAt: Date.now() + 60_000,
  });
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8"));
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "canopy-package-installer-"));
  const homeDir = join(root, "home");
  const projectPath = join(root, "project");
  installer = createPackageInstaller({
    homeDir,
    registryUrl: registry.url,
    downloadsUrl: registry.url,
    npmCommand: ["npm", ...registry.npmArgs],
    stagingRoot: root,
    now: () => 1_000,
  });
  globalTarget = { scope: "global", ...scopeDirs({ scope: "global", homeDir }) };
  projectTarget = {
    scope: "project",
    projectId: "proj",
    projectPath,
    ...scopeDirs({ scope: "project", projectPath }),
  };
});

afterEach(() => rm(root, { recursive: true, force: true }));

describe("preview", () => {
  it("shows the exact version, manifest, scripts and what the package provides", async () => {
    const staged = await preview("npm:pi-demo", globalTarget);
    expect(staged.preview).toMatchObject({
      kind: "package",
      source: "npm:pi-demo@1.0.0",
      name: "pi-demo",
      version: "1.0.0",
      description: "Demo package",
      weeklyDownloads: 1234,
      repositoryUrl: "https://github.com/acme/pi-demo",
      manifest: { extensions: ["./extensions"], skills: ["./skills"] },
      dependencies: {},
      scripts: [],
      provides: { extensions: 1, skills: 1, prompts: 0, themes: 0 },
      target: { scope: "global" },
      targetPath: join(globalTarget.piDir, "settings.json"),
    });
    await staged.dispose();
  }, 60_000);

  it("flags lifecycle scripts", async () => {
    const staged = await preview("npm:pi-scripted@2.0.0", projectTarget);
    expect(staged.preview.scripts).toEqual([
      { name: "postinstall", command: MARKER_SCRIPT, lifecycle: true },
      { name: "test", command: "vitest", lifecycle: false },
    ]);
    expect(staged.preview.target).toEqual({ scope: "project", projectId: "proj" });
    // FR-5: no `pi` field, so pi's resolver falls back to the conventional folders.
    expect(staged.preview.manifest).toBeNull();
    expect(staged.preview.provides).toEqual({ extensions: 0, skills: 1, prompts: 0, themes: 0 });
    await staged.dispose();
  }, 60_000);

  it("refuses a non-npm source and an unknown package", async () => {
    await expect(preview("pi-demo", globalTarget)).rejects.toMatchObject({ code: "bad_request" });
    await expect(preview("npm:pi-nope", globalTarget)).rejects.toMatchObject({ code: "not_found" });
  });
});

describe("install", () => {
  it("pins the source in pi's settings, records it and reports a restart for extensions", async () => {
    const staged = await preview("npm:pi-demo", globalTarget);
    const outcome = await installer.install({
      staged,
      target: globalTarget,
      picks: undefined,
      scriptsAllowed: false,
    });
    const path = join(globalTarget.piDir, "npm", "node_modules", "pi-demo");
    expect(outcome).toEqual({
      installed: [{ kind: "package", name: "pi-demo", scope: "global", path }],
      toolsNeedRestart: true,
    });
    expect(await readJson(join(globalTarget.piDir, "settings.json"))).toMatchObject({
      packages: ["npm:pi-demo@1.0.0"],
    });
    expect(await exists(join(path, "skills", "demo-skill", "SKILL.md"))).toBe(true);
    expect(Object.fromEntries(await listPackageRecords(globalTarget.piDir))).toEqual({
      "npm:pi-demo": {
        source: "npm:pi-demo@1.0.0",
        version: "1.0.0",
        scriptsAllowed: false,
        installedAt: 1_000,
      },
    });
  }, 60_000);

  it("does not run lifecycle scripts unless allowed", async () => {
    const off = await preview("npm:pi-scripted", projectTarget);
    const result = await installer.install({
      staged: off,
      target: projectTarget,
      picks: undefined,
      scriptsAllowed: false,
    });
    const packageDir = join(projectTarget.piDir, "npm", "node_modules", "pi-scripted");
    expect(result.installed[0]?.path).toBe(packageDir);
    expect(result.toolsNeedRestart).toBe(false);
    expect(await exists(join(packageDir, "ran.txt"))).toBe(false);
    // The `--ignore-scripts` npm command lives in memory only, never in the settings file.
    expect(await readJson(join(projectTarget.piDir, "settings.json"))).toEqual({
      packages: ["npm:pi-scripted@2.0.0"],
    });

    const on = await preview("npm:pi-scripted", globalTarget);
    await installer.install({
      staged: on,
      target: globalTarget,
      picks: undefined,
      scriptsAllowed: true,
    });
    const globalDir = join(globalTarget.piDir, "npm", "node_modules", "pi-scripted");
    expect(await exists(join(globalDir, "ran.txt"))).toBe(true);
    expect((await listPackageRecords(globalTarget.piDir)).get("npm:pi-scripted")).toMatchObject({
      scriptsAllowed: true,
    });
  }, 120_000);

  it("rolls back settings, records and the npm folder when npm fails", async () => {
    const staged = await preview("npm:pi-broken", globalTarget);
    const failure = await installer
      .install({ staged, target: globalTarget, picks: undefined, scriptsAllowed: false })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(InstallError);
    expect(failure).toMatchObject({ code: "install_failed" });
    expect(failure instanceof InstallError && failure.outputTail.length > 0).toBe(true);
    const settingsPath = join(globalTarget.piDir, "settings.json");
    const settings = (await exists(settingsPath)) ? await readJson(settingsPath) : {};
    expect(settings).not.toMatchObject({ packages: ["npm:pi-broken@1.0.0"] });
    expect(await exists(join(globalTarget.piDir, "npm"))).toBe(false);
    expect((await listPackageRecords(globalTarget.piDir)).size).toBe(0);
  }, 60_000);
});

async function installVersion(source: string, target: ResolvedTarget): Promise<void> {
  const staged = await preview(source, target);
  await installer.install({ staged, target, picks: undefined, scriptsAllowed: false });
}

describe("updates", () => {
  beforeAll(async () => {
    await registry.publish({
      name: "pi-versions",
      version: "1.0.0",
      packageJson: { pi: { skills: ["./skills"] } },
      files: { "skills/x/SKILL.md": SKILL },
    });
    await registry.publish({
      name: "pi-versions",
      version: "2.0.0",
      packageJson: { pi: { skills: ["./skills"] }, scripts: { postinstall: MARKER_SCRIPT } },
      files: { "skills/x/SKILL.md": SKILL },
    });
  }, 120_000);

  it("lists recorded packages with a newer latest, and skips current ones", async () => {
    await installVersion("npm:pi-versions@1.0.0", globalTarget);
    await installVersion("npm:pi-demo", globalTarget);
    expect(await installer.checkUpdates(globalTarget)).toEqual({
      updates: [
        { ref: { kind: "package", source: "npm:pi-versions" }, current: "1.0.0", latest: "2.0.0" },
      ],
      failed: [],
    });
  }, 120_000);

  it("previews a diff, applies it in place and keeps a filtered settings entry", async () => {
    await installVersion("npm:pi-versions@1.0.0", projectTarget);
    const settingsPath = join(projectTarget.piDir, "settings.json");
    const filtered = { packages: [{ source: "npm:pi-versions@1.0.0", skills: [] }] };
    await writeFile(settingsPath, JSON.stringify(filtered));

    const ref = { kind: "package", source: "npm:pi-versions" } as const;
    const staged = await installer.previewUpdate({
      ref,
      target: projectTarget,
      previewId: "u1",
      expiresAt: 1,
    });
    expect(staged.preview).toMatchObject({ ref, from: "1.0.0", to: "2.0.0" });
    expect(staged.preview.diff).toContain('-  "version": "1.0.0"');
    expect(staged.preview.diff).toContain('+  "version": "2.0.0"');
    expect(staged.preview.diff).toContain(`+    "postinstall": ${JSON.stringify(MARKER_SCRIPT)}`);

    const outcome = await installer.applyUpdate({
      staged,
      target: projectTarget,
      scriptsAllowed: false,
    });
    expect(outcome.toolsNeedRestart).toBe(false);
    expect(await readJson(settingsPath)).toEqual({
      packages: [{ source: "npm:pi-versions@2.0.0", skills: [] }],
    });
    const packageDir = join(projectTarget.piDir, "npm", "node_modules", "pi-versions");
    expect(await readJson(join(packageDir, "package.json"))).toMatchObject({ version: "2.0.0" });
    expect(await exists(join(packageDir, "ran.txt"))).toBe(false);
    expect((await listPackageRecords(projectTarget.piDir)).get("npm:pi-versions")).toMatchObject({
      source: "npm:pi-versions@2.0.0",
      version: "2.0.0",
    });
  }, 120_000);

  it("restores the previous version when an update fails", async () => {
    await registry.publish({ name: "pi-flaky", version: "1.0.0" });
    await installVersion("npm:pi-flaky", globalTarget);
    await registry.publish({
      name: "pi-flaky",
      version: "1.1.0",
      packageJson: { dependencies: { "pi-missing-dependency": "1.0.0" } },
    });
    const ref = { kind: "package", source: "npm:pi-flaky" } as const;
    const staged = await installer.previewUpdate({
      ref,
      target: globalTarget,
      previewId: "u2",
      expiresAt: 1,
    });
    expect(staged.preview.to).toBe("1.1.0");
    await expect(
      installer.applyUpdate({ staged, target: globalTarget, scriptsAllowed: false }),
    ).rejects.toMatchObject({ code: "install_failed" });
    expect(await readJson(join(globalTarget.piDir, "settings.json"))).toMatchObject({
      packages: ["npm:pi-flaky@1.0.0"],
    });
    const packageJson = join(globalTarget.piDir, "npm", "node_modules", "pi-flaky", "package.json");
    expect(await readJson(packageJson)).toMatchObject({ version: "1.0.0" });
    expect((await listPackageRecords(globalTarget.piDir)).get("npm:pi-flaky")).toMatchObject({
      version: "1.0.0",
    });
  }, 120_000);
});

describe("uninstall", () => {
  it("removes the package, its settings entry and record, and reports extensions", async () => {
    await installVersion("npm:pi-demo", globalTarget);
    const result = await installer.uninstall({
      ref: { kind: "package", source: "npm:pi-demo" },
      target: globalTarget,
    });
    expect(result).toEqual({ toolsNeedRestart: true });
    expect(await readJson(join(globalTarget.piDir, "settings.json"))).toMatchObject({
      packages: [],
    });
    expect(await exists(join(globalTarget.piDir, "npm", "node_modules", "pi-demo"))).toBe(false);
    expect((await listPackageRecords(globalTarget.piDir)).size).toBe(0);
  }, 120_000);

  it("refuses a package canopy did not install", async () => {
    await expect(
      installer.uninstall({
        ref: { kind: "package", source: "npm:pi-demo" },
        target: globalTarget,
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    await expect(
      installer.previewUpdate({
        ref: { kind: "package", source: "npm:pi-demo" },
        target: globalTarget,
        previewId: "u4",
        expiresAt: 1,
      }),
    ).rejects.toMatchObject({ code: "conflict" });
  });
});
