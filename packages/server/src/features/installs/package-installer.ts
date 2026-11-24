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
  INSTALL_OUTPUT_TAIL_MAX,
  type InstallTarget,
  type PackagePreview,
  type PackageProvides,
} from "@pi-canopy/shared/installs/install";
import {
  type InstallOutcome,
  InstallError,
  type PackageInstaller,
  type ResolvedTarget,
  type Staged,
} from "./installer";
import {
  type FetchLike,
  fetchVersionDoc,
  fetchWeeklyDownloads,
  NPM_DOWNLOADS_URL,
  NPM_REGISTRY_URL,
  type PackageVersionDoc,
  packageScripts,
  parseNpmSource,
  pinnedSource,
  RegistryError,
  repositoryUrl,
} from "./package-manifest";
import { scopeDirs, setPackageRecord, unversionedSource } from "./records";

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
      const resolver = new DefaultPackageManager({
        cwd: dir,
        agentDir: dir,
        settingsManager: SettingsManager.inMemory(),
        commandOutput: "capture",
      });
      const resolved = await resolver.resolveExtensionSources([join(dir, "package")], {
        temporary: true,
      });
      return {
        dir,
        provides: {
          extensions: resolved.extensions.length,
          skills: resolved.skills.length,
          prompts: resolved.prompts.length,
          themes: resolved.themes.length,
        },
      };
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
   * FR-12, FR-14, FR-30: `installAndPersist`; on failure `removeAndPersist` the same source and
   * scope, and delete the scope's `npm/` folder when this install created it.
   */
  async function installPinned({
    source,
    target,
    scriptsAllowed,
  }: {
    source: string;
    target: ResolvedTarget;
    scriptsAllowed: boolean;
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
        await manager.removeAndPersist(source, { local });
        await settings.flush();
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

    async checkUpdates() {
      throw new InstallError({ code: "bad_request", message: "Not implemented" });
    },
    async previewUpdate() {
      throw new InstallError({ code: "bad_request", message: "Not implemented" });
    },
    async applyUpdate() {
      throw new InstallError({ code: "bad_request", message: "Not implemented" });
    },
    async uninstall() {
      throw new InstallError({ code: "bad_request", message: "Not implemented" });
    },
  };
}
