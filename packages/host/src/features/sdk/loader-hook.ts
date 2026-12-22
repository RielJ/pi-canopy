import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { LOADER_PATH, patchLoaderSource, type PatchOutcome } from "./extension-cache-patch";

export type LoaderHookState =
  /** The hook is installed but pi's `loader.js` has not loaded yet. */
  { status: "waiting" } | { status: PatchOutcome; url: string };

export interface LoaderHook {
  /** What happened to pi's `loader.js`. Read it after the SDK import. */
  state(): LoaderHookState;
}

/**
 * Patch pi's extension loader as Bun loads it. Install before the first SDK import: Bun
 * runs the hook only for modules loaded after it. A release whose code changed loads unpatched and
 * the state says `not-found`; the caller logs it and Settings warns. Never throws for that.
 * `read` stands in for the file on disk in tests.
 */
export function installLoaderHook(
  read: (path: string) => string = (path) => readFileSync(path, "utf8"),
): LoaderHook {
  let state: LoaderHookState = { status: "waiting" };
  Bun.plugin({
    name: "pi-canopy extension cache",
    setup(build) {
      build.onLoad({ filter: LOADER_PATH }, ({ path }) => {
        const patched = patchLoaderSource(read(path));
        state = { status: patched.outcome, url: pathToFileURL(path).href };
        return { contents: patched.source, loader: "js" };
      });
    },
  });
  return { state: () => state };
}
