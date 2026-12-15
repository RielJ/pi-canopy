// Child process for extension-cache.test.ts, started with `node --import tsx`. Load hooks are
// process-wide, so each mode gets a fresh process. Prints one JSON line: the hook state and how
// often the counting extension was evaluated across two sessions in two cwds.
//
// Modes:
// - bundled: no hooks; the bundled SDK carries the pnpm patch.
// - hook: a first hook undoes the pnpm patch (standing in for an installed, unpatched release),
//   then the canopy hook patches it again.
// - control: the undo hook only. Proves the test sees the bug.
// - changed: the loader's code differs from both snippets; the canopy hook must leave it alone.
import { mkdtempSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { LOADER_URL_SUFFIX, ORIGINAL_SNIPPET, PATCHED_SNIPPET } from "../extension-cache-patch";
import { installLoaderHook, sourceText } from "../loader-hook";

const CHANGED_SNIPPET = `    if (extensionCacheCwd !== undefined && !pathsEqual(resolvedCwd, extensionCacheCwd)) clearExtensionCache();
`;

const mode = process.argv[2];
const unpatchWith =
  mode === "hook" || mode === "control"
    ? ORIGINAL_SNIPPET
    : mode === "changed"
      ? CHANGED_SNIPPET
      : undefined;
if (unpatchWith !== undefined) {
  registerHooks({
    load(url, context, nextLoad) {
      const result = nextLoad(url, context);
      const text = url.endsWith(LOADER_URL_SUFFIX) ? sourceText(result.source) : undefined;
      if (text === undefined) return result;
      if (!text.includes(PATCHED_SNIPPET)) throw new Error("bundled SDK is not patched");
      return { ...result, source: text.replace(PATCHED_SNIPPET, unpatchWith) };
    },
  });
}
const hook = mode === "hook" || mode === "changed" ? installLoaderHook() : undefined;

const sdk = await import("@earendil-works/pi-coding-agent");
const extension = fileURLToPath(new URL("./counting-extension.ts", import.meta.url));
const agentDir = mkdtempSync(join(tmpdir(), "canopy-ext-cache-agent-"));
const errors: string[] = [];
for (const name of ["a", "b"]) {
  const cwd = mkdtempSync(join(tmpdir(), `canopy-ext-cache-${name}-`));
  const loader = new sdk.DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager: sdk.SettingsManager.inMemory(),
    additionalExtensionPaths: [extension],
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  });
  await loader.reload();
  errors.push(...loader.getExtensions().errors.map((e) => e.error));
}

const evaluations: unknown = Reflect.get(globalThis, "canopyFixtureEvaluations");
process.stdout.write(
  JSON.stringify({
    hook: hook?.state().status ?? null,
    evaluations: typeof evaluations === "number" ? evaluations : 0,
    errors,
  }) + "\n",
);
