/**
 * The package installer (install spec W3, W5, W6; FR-9, FR-12–FR-14, FR-23, FR-25–FR-30) on pi's
 * own `DefaultPackageManager`. pi writes the scope's `settings.json` and its `npm/` folder; this
 * file stages previews, turns lifecycle scripts off unless allowed, keeps the canopy record and
 * rolls back a failed install.
 *
 * Scripts (FR-14): pi runs `[...npmCommand, "install", <spec>, "--prefix", …]` with `npmCommand`
 * from `settingsManager.getNpmCommand()`. The installer hands pi a proxy of the settings manager
 * whose `getNpmCommand` returns `["npm", "--ignore-scripts"]`, so the flag is never written to
 * the user's settings file. npm accepts config flags before the subcommand.
 */
import { execFile } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { DefaultPackageManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import {
  type AvailableUpdate,
  INSTALL_OUTPUT_TAIL_MAX,
  type InstallRef,
  type InstallTarget,
  type PackagePreview,
  type PackageProvides,
  type UpdatePreview,
} from "@pi-canopy/shared/installs/install";
import { createTwoFilesPatch } from "diff";
import {
  type InstallOutcome,
  InstallError,
  type PackageInstaller,
  type ResolvedTarget,
  type Staged,
} from "../installer";
import {
  type FetchLike,
  fetchVersionDoc,
  fetchWeeklyDownloads,
  type NpmSource,
  NPM_DOWNLOADS_URL,
  NPM_REGISTRY_URL,
  type PackageVersionDoc,
  packageScripts,
  parseNpmSource,
  pinnedSource,
  RegistryError,
  repositoryUrl,
  updateDiffDoc,
} from "./package-manifest";
import {
  listPackageRecords,
  type PackageRecord,
  scopeDirs,
  setPackageRecord,
  unversionedSource,
} from "../records";

const run = promisify(execFile);

export type PackageInstallerOptions = {
  /** Home folder for the global scope (`<homeDir>/.pi/agent`). Default `os.homedir()`. */
  readonly homeDir?: string;
  /** Registry and downloads reads. Default global `fetch`. */
  readonly fetch?: FetchLike;
  /** Where version documents are read. Default `https://registry.npmjs.org`. */
  readonly registryUrl?: string;
  /** Where weekly downloads are read. Default `https://api.npmjs.org`. */
  readonly downloadsUrl?: string;
  /**
   * The npm command and leading args, e.g. `["npm", "--registry=…"]`. Default `["npm"]`. pi's
   * own `npmCommand` setting is not used: `--ignore-scripts` is verified for npm only.
   */
  readonly npmCommand?: readonly string[];
  /** Parent of the preview staging folders. Default `os.tmpdir()`. */
  readonly stagingRoot?: string;
  readonly now?: () => number;
};

type StagedPackage = {
  readonly name: string;
  readonly version: string;
  readonly provides: PackageProvides;
};

type StagedUpdate = {
  readonly name: string;
  readonly version: string;
  /** Reinstalled when the update fails (FR-30). */
  readonly previous: PackageRecord;
};

function refKey(ref: InstallRef): string {
  return ref.kind === "package" ? ref.source : ref.name;
}

/** What a package folder provides, counted with pi's own resolver. */
async function providesAt(packageDir: string): Promise<PackageProvides> {
  const resolver = new DefaultPackageManager({
    cwd: packageDir,
    agentDir: packageDir,
    settingsManager: SettingsManager.inMemory(),
    commandOutput: "capture",
  });
  const resolved = await resolver.resolveExtensionSources([packageDir], { temporary: true });
  return {
    extensions: resolved.extensions.length,
    skills: resolved.skills.length,
    prompts: resolved.prompts.length,
    themes: resolved.themes.length,
  };
}

/** pi's `projectTrusted` option is set: the user picked the project in canopy. */
function piScope(target: ResolvedTarget): { local: boolean; scope: "project" | "user" } {
  return target.scope === "project"
    ? { local: true, scope: "project" }
    : { local: false, scope: "user" };
}

function publicTarget(target: ResolvedTarget): InstallTarget {
  if (target.scope === "global") return { scope: "global" };
  if (target.projectId === undefined) {
    throw new InstallError({ code: "bad_request", message: "A project target needs a project" });
  }
  return { scope: "project", projectId: target.projectId };
}

/** The settings manager pi sees: the real one, with only `getNpmCommand` replaced in memory. */
function withNpmCommand(settings: SettingsManager, command: readonly string[]): SettingsManager {
  return new Proxy(settings, {
    get(target, property) {
      if (property === "getNpmCommand") return () => [...command];
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** FR-31: the last output lines; pi's captured failures end with the command's output. */
function outputTail(error: unknown): string[] {
  const text = error instanceof Error ? error.message : String(error);
  return text.split("\n").slice(-INSTALL_OUTPUT_TAIL_MAX);
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export function createPackageInstaller(options: PackageInstallerOptions = {}): PackageInstaller {
  const fetchImpl = options.fetch ?? ((url: string) => fetch(url));
  const registryUrl = options.registryUrl ?? NPM_REGISTRY_URL;
  const downloadsUrl = options.downloadsUrl ?? NPM_DOWNLOADS_URL;
  const npmCommand = options.npmCommand ?? ["npm"];
  const stagingRoot = options.stagingRoot ?? tmpdir();
  const now = options.now ?? Date.now;
  const agentDir = scopeDirs({ scope: "global", homeDir: options.homeDir }).piDir;
  const stagedData = new WeakMap<Staged<PackagePreview>, StagedPackage>();
  const stagedUpdates = new WeakMap<Staged<UpdatePreview>, StagedUpdate>();

  /** The record behind `ref`; `conflict` when canopy did not install it (FR-24, FR-28). */
  async function recordFor(
    ref: InstallRef,
    target: ResolvedTarget,
  ): Promise<{ record: PackageRecord; parsed: NpmSource }> {
    if (ref.kind !== "package") {
      throw new InstallError({ code: "bad_request", message: "Not a package" });
    }
    const key = unversionedSource(ref.source);
    const record = (await listPackageRecords(target.piDir)).get(key);
    const parsed = parseNpmSource(key);
    if (record === undefined || parsed === undefined) {
      throw new InstallError({
        code: "conflict",
        message: `${key} was not installed by canopy; manage it with pi`,
      });
    }
    return { record, parsed };
  }

  function npm(args: readonly string[], cwd: string) {
    const [command, ...leading] = npmCommand;
    if (command === undefined) throw new Error("npmCommand is empty");
    return run(command, [...leading, ...args], { cwd, maxBuffer: 16 * 1024 * 1024 });
  }

  /** FR-12: pi's manager for one scope, with scripts off unless allowed (FR-14). */
  function managerFor(target: ResolvedTarget, scriptsAllowed: boolean) {
    const cwd = target.projectPath ?? target.piDir;
    const settings = SettingsManager.create(cwd, agentDir, { projectTrusted: true });
    const command = scriptsAllowed ? npmCommand : [...npmCommand, "--ignore-scripts"];
    const manager = new DefaultPackageManager({
      cwd,
      agentDir,
      settingsManager: withNpmCommand(settings, command),
      commandOutput: "capture",
    });
    return { manager, settings };
  }

  async function readDoc(name: string, version: string | undefined): Promise<PackageVersionDoc> {
    try {
      return await fetchVersionDoc({ fetch: fetchImpl, registryUrl, name, version });
    } catch (error) {
      if (error instanceof RegistryError) {
        throw new InstallError({ code: "not_found", message: error.message });
      }
      throw new InstallError({
        code: "install_failed",
        message: `Could not reach the npm registry for ${name}`,
        outputTail: outputTail(error),
      });
    }
  }

  /** Packs the exact version into a staging folder and counts its resources with pi's resolver. */
  async function stagePackage(doc: PackageVersionDoc): Promise<{
    dir: string;
    provides: PackageProvides;
  }> {
    const dir = await mkdtemp(join(stagingRoot, "canopy-package-"));
    try {
      const { stdout } = await npm(
        [
          "pack",
          `${doc.name}@${doc.version}`,
          "--pack-destination",
          dir,
          "--json",
          "--ignore-scripts",
        ],
        dir,
      );
      const packed: unknown = JSON.parse(stdout);
      const filename =
        Array.isArray(packed) && typeof packed[0]?.filename === "string"
          ? String(packed[0].filename)
          : undefined;
      if (filename === undefined) throw new Error(`npm pack: unexpected output ${stdout}`);
      await run("tar", ["-xzf", join(dir, filename), "-C", dir]);
      return { dir, provides: await providesAt(join(dir, "package")) };
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      throw new InstallError({
        code: "install_failed",
        message: `Could not stage ${doc.name}@${doc.version}`,
        outputTail: outputTail(error),
      });
    }
  }

  /**
   * FR-12, FR-14, FR-30: `installAndPersist`. pi replaces a matching settings entry in place, so
   * an update keeps a filtered entry's filters (FR-26). On failure: an update reinstalls
   * `previous`; a new install is removed again with `removeAndPersist`, and the scope's `npm/`
   * folder is deleted when this install created it.
   */
  async function installPinned({
    source,
    target,
    scriptsAllowed,
    previous,
  }: {
    source: string;
    target: ResolvedTarget;
    scriptsAllowed: boolean;
    previous?: PackageRecord;
  }): Promise<string> {
    const { local, scope } = piScope(target);
    const { manager, settings } = managerFor(target, scriptsAllowed);
    const npmRoot = join(target.piDir, "npm");
    const npmRootExisted = await exists(npmRoot);
    try {
      await manager.installAndPersist(source, { local });
      await settings.flush();
      const settingsError = settings.drainErrors()[0];
      if (settingsError !== undefined) throw settingsError.error;
      const path = manager.getInstalledPath(source, scope);
      if (path === undefined) throw new Error(`pi did not report an install path for ${source}`);
      return path;
    } catch (error) {
      try {
        if (previous === undefined) {
          await manager.removeAndPersist(source, { local });
          await settings.flush();
        } else {
          const restore = managerFor(target, previous.scriptsAllowed);
          await restore.manager.installAndPersist(previous.source, { local });
          await restore.settings.flush();
        }
      } catch {
        // The install failure below is the error the user needs; rollback is best effort.
      }
      if (!npmRootExisted) await rm(npmRoot, { recursive: true, force: true });
      throw new InstallError({
        code: "install_failed",
        message: `Installing ${source} failed`,
        outputTail: outputTail(error),
      });
    }
  }

  async function writeRecord({
    target,
    source,
    version,
    scriptsAllowed,
  }: {
    target: ResolvedTarget;
    source: string;
    version: string;
    scriptsAllowed: boolean;
  }): Promise<void> {
    await setPackageRecord({
      piDir: target.piDir,
      key: unversionedSource(source),
      record: { source, version, scriptsAllowed, installedAt: now() },
    });
  }

  return {
    async preview({ source, target, previewId, expiresAt }) {
      const parsed = parseNpmSource(source);
      if (parsed === undefined) {
        throw new InstallError({
          code: "bad_request",
          message: "Package sources look like npm:<name> or npm:<name>@<version>",
        });
      }
      const publicScope = publicTarget(target);
      const doc = await readDoc(parsed.name, parsed.version);
      const [staging, weeklyDownloads] = await Promise.all([
        stagePackage(doc),
        fetchWeeklyDownloads({ fetch: fetchImpl, downloadsUrl, name: doc.name }),
      ]);
      const preview: PackagePreview = {
        harness: "pi",
        kind: "package",
        previewId,
        source: pinnedSource(doc),
        name: doc.name,
        version: doc.version,
        description: doc.description ?? "",
        weeklyDownloads,
        repositoryUrl: repositoryUrl(doc.repository),
        manifest: doc.pi ?? null,
        dependencies: doc.dependencies ?? {},
        scripts: packageScripts(doc.scripts),
        provides: staging.provides,
        target: publicScope,
        targetPath: join(target.piDir, "settings.json"),
        expiresAt,
      };
      const staged: Staged<PackagePreview> = {
        preview,
        dispose: () => rm(staging.dir, { recursive: true, force: true }),
      };
      stagedData.set(staged, { name: doc.name, version: doc.version, provides: staging.provides });
      return staged;
    },

    async install({ staged, target, scriptsAllowed }): Promise<InstallOutcome> {
      const data = stagedData.get(staged);
      if (data === undefined) {
        throw new InstallError({ code: "not_found", message: "The preview has expired" });
      }
      const source = staged.preview.source;
      const path = await installPinned({ source, target, scriptsAllowed });
      try {
        await writeRecord({ target, source, version: data.version, scriptsAllowed });
      } catch (error) {
        const { manager, settings } = managerFor(target, false);
        await manager.removeAndPersist(source, piScope(target)).catch(() => false);
        await settings.flush();
        throw new InstallError({
          code: "install_failed",
          message: `Recording ${source} failed`,
          outputTail: outputTail(error),
        });
      }
      return {
        installed: [{ kind: "package", name: data.name, scope: target.scope, path }],
        toolsNeedRestart: data.provides.extensions > 0,
      };
    },

    /** FR-25: canopy-recorded packages whose `latest` differs from the recorded version. */
    async checkUpdates(target) {
      const updates: AvailableUpdate[] = [];
      const failed: { ref: InstallRef; message: string }[] = [];
      const records = [...(await listPackageRecords(target.piDir))];
      await Promise.all(
        records.map(async ([key, record]) => {
          const ref: InstallRef = { kind: "package", source: key };
          const parsed = parseNpmSource(key);
          if (parsed === undefined) {
            failed.push({ ref, message: `Unsupported package source ${key}` });
            return;
          }
          try {
            const latest = await fetchVersionDoc({
              fetch: fetchImpl,
              registryUrl,
              name: parsed.name,
              version: undefined,
            });
            if (latest.version !== record.version) {
              updates.push({ ref, current: record.version, latest: latest.version });
            }
          } catch (error) {
            failed.push({ ref, message: error instanceof Error ? error.message : String(error) });
          }
        }),
      );
      const byKey = (a: { ref: InstallRef }, b: { ref: InstallRef }) =>
        refKey(a.ref).localeCompare(refKey(b.ref));
      return { updates: updates.toSorted(byKey), failed: failed.toSorted(byKey) };
    },

    /** FR-26: a unified diff of the version, `pi` manifest, dependencies and scripts. */
    async previewUpdate({ ref, target, previewId, expiresAt }) {
      const { record, parsed } = await recordFor(ref, target);
      const [current, latest] = await Promise.all([
        readDoc(parsed.name, record.version),
        readDoc(parsed.name, undefined),
      ]);
      if (latest.version === record.version) {
        throw new InstallError({
          code: "conflict",
          message: `${parsed.name} is already at ${record.version}`,
        });
      }
      const diff = createTwoFilesPatch(
        `${parsed.name}@${current.version}`,
        `${parsed.name}@${latest.version}`,
        updateDiffDoc(current),
        updateDiffDoc(latest),
      );
      const preview: UpdatePreview = {
        previewId,
        ref: { kind: "package", source: unversionedSource(record.source) },
        target: publicTarget(target),
        from: record.version,
        to: latest.version,
        diff,
        expiresAt,
      };
      const staged: Staged<UpdatePreview> = { preview, dispose: async () => {} };
      stagedUpdates.set(staged, { name: latest.name, version: latest.version, previous: record });
      return staged;
    },

    async applyUpdate({ staged, target, scriptsAllowed }) {
      const data = stagedUpdates.get(staged);
      if (data === undefined) {
        throw new InstallError({ code: "not_found", message: "The preview has expired" });
      }
      const source = pinnedSource(data);
      const path = await installPinned({
        source,
        target,
        scriptsAllowed,
        previous: data.previous,
      });
      try {
        await writeRecord({ target, source, version: data.version, scriptsAllowed });
      } catch (error) {
        const restore = managerFor(target, data.previous.scriptsAllowed);
        await restore.manager
          .installAndPersist(data.previous.source, { local: piScope(target).local })
          .catch(() => undefined);
        await restore.settings.flush();
        throw new InstallError({
          code: "install_failed",
          message: `Recording ${source} failed`,
          outputTail: outputTail(error),
        });
      }
      const provides = await providesAt(path);
      return {
        installed: [{ kind: "package", name: data.name, scope: target.scope, path }],
        toolsNeedRestart: provides.extensions > 0,
      };
    },

    /** FR-27, FR-28: only packages canopy recorded; pi removes the folder and settings entry. */
    async uninstall({ ref, target }) {
      const { record } = await recordFor(ref, target);
      const { local, scope } = piScope(target);
      const { manager, settings } = managerFor(target, false);
      const path = manager.getInstalledPath(record.source, scope);
      const provides = path === undefined ? undefined : await providesAt(path);
      try {
        await manager.removeAndPersist(record.source, { local });
        await settings.flush();
      } catch (error) {
        throw new InstallError({
          code: "install_failed",
          message: `Removing ${record.source} failed`,
          outputTail: outputTail(error),
        });
      }
      await setPackageRecord({
        piDir: target.piDir,
        key: unversionedSource(record.source),
        record: undefined,
      });
      return { toolsNeedRestart: (provides?.extensions ?? 0) > 0 };
    },
  };
}
