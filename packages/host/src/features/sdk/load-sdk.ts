import type * as PiSdk from "@earendil-works/pi-coding-agent";
import { pathToFileURL } from "node:url";
import { BUNDLED_PI_VERSION } from "@/features/protocol/versions";
import { installLoaderHook, type LoaderHookState } from "./loader-hook";
import { resolveRelease, type ReleaseChoice } from "@/features/protocol/release";

/** The SDK's runtime surface. Types always come from the bundled package (`import type`). */
export type Sdk = typeof PiSdk;

export interface LoadedSdk {
  sdk: Sdk;
  release: ReleaseChoice;
  /** What the extension-cache hook did to this SDK's `loader.js`. */
  extensionCache: LoaderHookState["status"];
  /** True when sessions in different cwds share extension factories (the patch is in effect). */
  patched: boolean;
  importMs: number;
  /**
   * pi's `killTrackedDetachedChildren` from this SDK copy (`dist/utils/shell.js`, not exported).
   * pi's bash tool starts every command in its own process group, so killing the host's group
   * misses them (SP12). A no-op when the file is missing; `shellCleanup` says which.
   */
  killDetachedChildren: () => void;
  shellCleanup: "loaded" | "missing";
}

let loading: Promise<LoadedSdk> | undefined;

/**
 * Import pi once per host process, from `release` (default: the installed release when it is in
 * the tested range). Installs the extension-cache hook first. An installed release that fails to
 * import falls back to the bundled SDK, so a host always starts. Later calls return the first
 * result: Node can hold only one copy of the SDK's module graph per process that canopy uses.
 */
export function loadSdk(release: ReleaseChoice = resolveRelease()): Promise<LoadedSdk> {
  loading ??= load(release);
  return loading;
}

async function load(release: ReleaseChoice): Promise<LoadedSdk> {
  const hook = installLoaderHook();
  const started = performance.now();
  let sdk: Sdk;
  let chosen = release;
  let entryUrl = import.meta.resolve("@earendil-works/pi-coding-agent");
  if (release.source === "installed") {
    try {
      sdk = await import(pathToFileURL(release.entry).href);
      entryUrl = pathToFileURL(release.entry).href;
    } catch (error) {
      chosen = {
        source: "bundled",
        version: BUNDLED_PI_VERSION,
        reason: "release-missing",
        note: `pi ${release.version} failed to load (${String(error)}); running bundled ${BUNDLED_PI_VERSION}.`,
      };
      sdk = await import("@earendil-works/pi-coding-agent");
    }
  } else {
    sdk = await import("@earendil-works/pi-coding-agent");
  }
  const extensionCache = hook.state().status;
  const shell = await importShellCleanup(entryUrl);
  return {
    sdk,
    release: chosen,
    extensionCache,
    patched: extensionCache === "applied" || extensionCache === "already-patched",
    importMs: Math.round(performance.now() - started),
    killDetachedChildren: shell ?? (() => {}),
    shellCleanup: shell ? "loaded" : "missing",
  };
}

async function importShellCleanup(entryUrl: string): Promise<(() => void) | undefined> {
  let shell: unknown;
  try {
    shell = await import(new URL("./utils/shell.js", entryUrl).href);
  } catch {
    return undefined;
  }
  if (typeof shell !== "object" || shell === null || !("killTrackedDetachedChildren" in shell)) {
    return undefined;
  }
  const kill = shell.killTrackedDetachedChildren;
  return typeof kill === "function" ? () => void kill() : undefined;
}

/** One line for logs and `pnpm load-sdk`: `installed 1.10.0 patched=true`. */
export function describeLoadedSdk(loaded: LoadedSdk): string {
  const line = `${loaded.release.source} ${loaded.release.version} patched=${loaded.patched} (${loaded.extensionCache}, ${loaded.importMs} ms)`;
  return loaded.release.source === "bundled" ? `${line}\n${loaded.release.note}` : line;
}
