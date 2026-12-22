/**
 * Loads the user's pi config for a session, minus the extensions canopy denies for that kind of
 * session (option1-rewrite.md, "Deny-list (D7)"; spikes/sp11.md).
 *
 * The deny list never reaches an `import`: pi's own resolver lists the extension entry files, the
 * denied ones become settings patterns (`-<entry>` for a top-level extension, `extensions: []` on
 * a package entry), and the loader skips them before evaluating anything. The settings storage
 * reads the user's files and never writes them back, so canopy cannot change `~/.pi`.
 */
import { readFileSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import type { ResolvedResource, SettingsManager } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import type { Sdk } from "@/features/sdk/load-sdk";
import { type DenyEntry, packageName } from "@/features/protocol/deny-defaults";

/** What one session left out, for Settings and the open result. */
export interface DeniedExtension {
  name: string;
  reason: string;
  /** The entry file, or the package source for a package. */
  target: string;
}

/** pi exports `SettingsManager` but not its storage interface. */
type SettingsStorage = Parameters<typeof SettingsManager.fromStorage>[0];

/** The parts of a settings file the deny list edits; everything else passes through. */
const SettingsJsonSchema = z.looseObject({
  packages: z
    .array(
      z.union([
        z.string(),
        z.looseObject({ source: z.string(), extensions: z.array(z.string()).optional() }),
      ]),
    )
    .optional(),
  extensions: z.array(z.string()).optional(),
});
type SettingsJson = z.infer<typeof SettingsJsonSchema>;
type Scope = "global" | "project";
type Transform = (scope: Scope, settings: SettingsJson) => SettingsJson;

/**
 * Reads `<agentDir>/settings.json` and `<cwd>/.pi/settings.json`, applies `transform`, and drops
 * every write. pi calls `withLock` for reads too; the result of `fn` is never stored.
 */
export class ReadOnlySettingsStorage implements SettingsStorage {
  constructor(
    private readonly paths: { global: string; project: string },
    private readonly transform: Transform = (_scope, settings) => settings,
  ) {}

  static forSession(agentDir: string, cwd: string, transform?: Transform): ReadOnlySettingsStorage {
    return new ReadOnlySettingsStorage(
      { global: join(agentDir, "settings.json"), project: join(cwd, ".pi", "settings.json") },
      transform,
    );
  }

  withLock(
    scope: "global" | "project",
    fn: (current: string | undefined) => string | undefined,
  ): void {
    const raw = readOptional(this.paths[scope]);
    if (raw === undefined) {
      // A missing file still gets the transform: the project's `extensions/` needs no settings file.
      const added = this.transform(scope, {});
      fn(Object.keys(added).length === 0 ? undefined : JSON.stringify(added));
      return;
    }
    const parsed = parseSettings(raw);
    fn(parsed === undefined ? raw : JSON.stringify(this.transform(scope, parsed)));
  }
}

export interface SessionSettings {
  settingsManager: SettingsManager;
  denied: DeniedExtension[];
}

/**
 * The settings a session loads with: the user's files, `overrides` merged on top (tests turn off
 * compaction and retry), and the deny list applied as patterns.
 */
export async function loadSessionSettings(options: {
  sdk: Sdk;
  agentDir: string;
  cwd: string;
  deny: readonly DenyEntry[];
  overrides?: SettingsJson;
}): Promise<SessionSettings> {
  const { sdk, agentDir, cwd, deny, overrides } = options;
  const withOverrides: Transform = (scope, settings) =>
    scope === "global" && overrides ? { ...settings, ...overrides } : settings;

  const plain = sdk.SettingsManager.fromStorage(
    ReadOnlySettingsStorage.forSession(agentDir, cwd, withOverrides),
  );
  const packageManager = new sdk.DefaultPackageManager({ cwd, agentDir, settingsManager: plain });
  // Never install from a session open: a missing package is skipped, as with PI_OFFLINE.
  const resolved = await packageManager.resolve(async () => "skip");

  const list = new DenyIndex(deny);
  const denied: DeniedExtension[] = [];
  const excludes = { global: new Set<string>(), project: new Set<string>() };
  const reported = new Set<string>();
  for (const resource of resolved.extensions) {
    if (!resource.enabled) continue;
    const { source, origin } = resource.metadata;
    const scope = resource.metadata.scope === "project" ? "project" : "global";
    const entry =
      origin === "package" ? list.ofPackage(scope, source) : list.ofTopLevel(scope, resource);
    if (!entry) continue;
    const target = origin === "package" ? source : resource.path;
    if (origin !== "package") excludes[scope].add(target);
    else if (reported.has(target)) continue;
    reported.add(target);
    denied.push({ name: entry.name, reason: entry.reason, target });
  }

  // pi loads one copy of a package both settings files list: the project's. With only that one
  // switched off, its entry goes, so that the user's copy loads.
  const userPackages = (plain.getGlobalSettings().packages ?? []).map(sourceOf);
  const isSamePackage = (user: string, project: string): boolean => {
    if (!isLocalPath(user) || !isLocalPath(project))
      return packageKey(user) === packageKey(project);
    // A relative path starts at its own settings file's folder.
    const path = packageManager.getInstalledPath(project, "project");
    return path !== undefined && path === packageManager.getInstalledPath(user, "user");
  };
  const userCopyLoads = (source: string): boolean =>
    userPackages.some(
      (other) => isSamePackage(other, source) && list.ofPackage("global", other) === undefined,
    );
  const withoutDenied = (
    scope: Scope,
    packages: NonNullable<SettingsJson["packages"]>,
  ): NonNullable<SettingsJson["packages"]> =>
    packages.flatMap((pkg) => {
      const source = sourceOf(pkg);
      if (list.ofPackage(scope, source) === undefined) return [pkg];
      if (scope === "project" && userCopyLoads(source)) return [];
      return [typeof pkg === "string" ? { source, extensions: [] } : { ...pkg, extensions: [] }];
    });

  const withDenyList: Transform = (scope, settings) => {
    const base = withOverrides(scope, settings);
    const exclude = [...excludes[scope]].map((path) => `-${path}`);
    return {
      ...base,
      ...(base.packages ? { packages: withoutDenied(scope, base.packages) } : {}),
      ...(exclude.length > 0 ? { extensions: [...(base.extensions ?? []), ...exclude] } : {}),
    };
  };
  return {
    settingsManager: sdk.SettingsManager.fromStorage(
      ReadOnlySettingsStorage.forSession(agentDir, cwd, withDenyList),
    ),
    denied,
  };
}

/** Finds the deny entry of an extension: one for every copy first, then one for this copy only. */
class DenyIndex {
  private readonly byName = new Map<string, DenyEntry>();
  private readonly byCopy = new Map<string, DenyEntry>();

  constructor(deny: readonly DenyEntry[]) {
    for (const entry of deny) {
      const { only, name } = entry;
      if (only === undefined) this.byName.set(name, entry);
      else if (only.kind === "package") {
        this.byCopy.set(`package:${only.scope}:${packageKey(only.source)}`, entry);
      } else this.byCopy.set(`folder:${only.scope}:${name}`, entry);
    }
  }

  ofPackage(scope: Scope, source: string): DenyEntry | undefined {
    return (
      this.byName.get(packageName(source)) ??
      this.byCopy.get(`package:${scope}:${packageKey(source)}`)
    );
  }

  /** An extension that is no package: in `extensions/`, or a path the settings list. */
  ofTopLevel(scope: Scope, resource: ResolvedResource): DenyEntry | undefined {
    const inFolder = nameInFolder(resource);
    if (inFolder === undefined) return this.byName.get(nameOfPath(resource.path));
    return this.byName.get(inFolder) ?? this.byCopy.get(`folder:${scope}:${inFolder}`);
  }
}

/** Its file or folder name under `extensions/`; undefined for an extension from elsewhere. */
function nameInFolder({ metadata, path }: ResolvedResource): string | undefined {
  if (!metadata.baseDir) return undefined;
  const rel = relative(join(metadata.baseDir, "extensions"), path);
  return rel && !rel.startsWith("..") ? rel.split(sep)[0] : undefined;
}

function nameOfPath(path: string): string {
  const file = basename(path);
  return /^index\.[cm]?[jt]s$/.test(file) ? basename(dirname(path)) : file;
}

function sourceOf(pkg: string | { source: string }): string {
  return typeof pkg === "string" ? pkg : pkg.source;
}

/** An npm source without its version, so a switch outlives an update; any other source as it is. */
function packageKey(source: string): string {
  return source.startsWith("npm:") ? `npm:${packageName(source)}` : source;
}

/** A relative source names another folder in each settings file. */
function isLocalPath(source: string): boolean {
  return !/^(npm:|git:|https?:|ssh:)/.test(source);
}

function readOptional(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** A file this does not match goes to pi untouched, and pi reports what is wrong with it. */
function parseSettings(raw: string): SettingsJson | undefined {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  const parsed = SettingsJsonSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
