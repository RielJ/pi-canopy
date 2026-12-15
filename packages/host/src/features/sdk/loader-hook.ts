import { registerHooks } from "node:module";
import { LOADER_URL_SUFFIX, patchLoaderSource, type PatchOutcome } from "./extension-cache-patch";

export type LoaderHookState =
  /** The hook is installed but pi's `loader.js` has not loaded yet. */
  { status: "waiting" } | { status: PatchOutcome; url: string };

export interface LoaderHook {
  /** What happened to pi's `loader.js`. Read it after the SDK import. */
  state(): LoaderHookState;
}

/** A load result's source as text. `undefined` for builtins and other sourceless modules. */
export function sourceText(
  source: string | ArrayBuffer | NodeJS.TypedArray | undefined,
): string | undefined {
  if (source === undefined || typeof source === "string") return source;
  return new TextDecoder().decode(source);
}

/**
 * Patch pi's extension loader as Node loads it. Install before the first SDK import: Node runs
 * the hook only for modules loaded after it. A release whose code changed loads unpatched and
 * the state says `not-found`; the caller logs it and Settings warns. Never throws for that.
 */
export function installLoaderHook(): LoaderHook {
  let state: LoaderHookState = { status: "waiting" };
  registerHooks({
    load(url, context, nextLoad) {
      const result = nextLoad(url, context);
      if (!url.endsWith(LOADER_URL_SUFFIX)) return result;
      const text = sourceText(result.source);
      if (text === undefined) {
        state = { status: "not-found", url };
        return result;
      }
      const patched = patchLoaderSource(text);
      state = { status: patched.outcome, url };
      return patched.outcome === "applied" ? { ...result, source: patched.source } : result;
    },
  });
  return { state: () => state };
}
