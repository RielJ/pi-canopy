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

export interface DenyEntry {
  /**
   * A top-level extension's folder or file name under `extensions/` (`idle`, `pi-notify.ts`), or
   * a package's name (`pi-vim`, `@juicesharp/rpiv-ask-user-question`).
   */
  name: string;
  reason: string;
}

/** What one session left out, for Settings and the open result. */
export interface DeniedExtension {
  name: string;
  reason: string;
  /** The entry file, or the package source for a package. */
  target: string;
}

const PROCESS_STATE = "keeps process-wide state that breaks with two sessions in one host";
const HEADLESS = "does nothing without a terminal, or writes to stdout";

/** Nodes share a host, so process-wide state and terminal-only extensions stay out (SP4, SP15). */
export const NODE_DENY_LIST: readonly DenyEntry[] = [
  { name: "idle", reason: `${PROCESS_STATE}: one heartbeat per pid; /idle close stops the host` },
  { name: "subagents", reason: `${PROCESS_STATE}: each load aborts the previous session's poller` },
  { name: "peers", reason: `${PROCESS_STATE}: a second session evicts the first's registry entry` },
  { name: "lens-lite", reason: `${PROCESS_STATE}: keys state by process.cwd() at load` },
  { name: "pi-skill-toggle", reason: `${PROCESS_STATE}: keys state by process.cwd() at load` },
  {
    name: "image-preview.off",
    reason: `${HEADLESS}; also adds exit listeners on every session`,
  },
  { name: "pi-notify.ts", reason: HEADLESS },
  { name: "pi-tmux-scrollback", reason: HEADLESS },
  {
    name: "@juicesharp/rpiv-ask-user-question",
    reason: "canopy's ask card replaces it",
  },
  { name: "@ogulcancelik/pi-minimal-footer", reason: HEADLESS },
  { name: "@tmustier/pi-tab-status", reason: HEADLESS },
  { name: "pi-vim", reason: HEADLESS },
  { name: "git-worktrees", reason: "canopy owns worktrees" },
  {
    name: "pi-lens",
    reason: "answers from another session's worktree in a shared host (needs the rpc host class)",
  },
  {
    name: "pi-agent-browser-native",
    reason: "keys its lock by pid and reads process.cwd() (needs the rpc host class)",
  },
];

/** A terminal tab has its own host, so only what cannot work outside pi's TUI stays out. */
export const TERMINAL_DENY_LIST: readonly DenyEntry[] = [
  { name: "idle", reason: "/idle close would stop canopy's host, not a terminal" },
  { name: "git-worktrees", reason: "canopy owns worktrees" },
  { name: "pi-tmux-scrollback", reason: HEADLESS },
  { name: "@ogulcancelik/pi-minimal-footer", reason: HEADLESS },
  { name: "@tmustier/pi-tab-status", reason: HEADLESS },
  { name: "pi-vim", reason: HEADLESS },
];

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
type Transform = (scope: "global" | "project", settings: SettingsJson) => SettingsJson;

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
      // A missing project file stays missing; a missing global file still gets the transform.
      fn(scope === "global" ? JSON.stringify(this.transform(scope, {})) : undefined);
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

  const byName = new Map(deny.map((entry) => [entry.name, entry]));
  const denied: DeniedExtension[] = [];
  const excludes = { global: new Set<string>(), project: new Set<string>() };
  const deniedSources = new Set<string>();
  for (const resource of resolved.extensions) {
    if (!resource.enabled) continue;
    const entry = byName.get(extensionName(resource));
    if (!entry) continue;
    if (resource.metadata.origin === "package") {
      if (!deniedSources.has(resource.metadata.source)) {
        deniedSources.add(resource.metadata.source);
        denied.push({ ...entry, target: resource.metadata.source });
      }
    } else {
      excludes[resource.metadata.scope === "project" ? "project" : "global"].add(resource.path);
      denied.push({ ...entry, target: resource.path });
    }
  }

  const withDenyList: Transform = (scope, settings) => {
    const base = withOverrides(scope, settings);
    const exclude = [...excludes[scope]].map((path) => `-${path}`);
    return {
      ...base,
      ...(base.packages && deniedSources.size > 0
        ? {
            packages: base.packages.map((pkg) => {
              const source = typeof pkg === "string" ? pkg : pkg.source;
              if (!deniedSources.has(source)) return pkg;
              return typeof pkg === "string"
                ? { source, extensions: [] }
                : { ...pkg, extensions: [] };
            }),
          }
        : {}),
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

/** The deny-list name of a resolved extension: its package's name, or its top-level folder or file. */
export function extensionName(resource: ResolvedResource): string {
  const { metadata, path } = resource;
  if (metadata.origin === "package") return packageName(metadata.source);
  if (metadata.baseDir) {
    const rel = relative(join(metadata.baseDir, "extensions"), path);
    if (rel && !rel.startsWith("..")) return rel.split(sep)[0] ?? rel;
  }
  const file = basename(path);
  return /^index\.[cm]?[jt]s$/.test(file) ? basename(dirname(path)) : file;
}

/** `npm:@scope/name@1.2.3` → `@scope/name`; `git:github.com/a/b.git` and paths → last segment. */
export function packageName(source: string): string {
  if (source.startsWith("npm:")) {
    const spec = source.slice(4);
    const at = spec.indexOf("@", 1);
    return at === -1 ? spec : spec.slice(0, at);
  }
  const trimmed = source.replace(/[/\\]+$/, "").replace(/\.git$/, "");
  return trimmed.split(/[/\\:]/).pop() ?? trimmed;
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
