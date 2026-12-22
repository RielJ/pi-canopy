// Child process for extension-cache.test.ts, started with `bun`. Load hooks are
// process-wide, so each mode gets a fresh process. Prints one JSON line: the hook state and how
// often the counting extension was evaluated across two sessions in two cwds.
//
// Modes:
// - bundled: no hooks; the bundled SDK carries the bun patch.
// - hook: the canopy hook reads the loader without the bun patch (standing in for an installed,
//   unpatched release) and patches it.
// - control: the undo hook only. Proves the test sees the bug.
// - changed: the loader's code differs from both snippets; the canopy hook must leave it alone.
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { LOADER_PATH, ORIGINAL_SNIPPET, PATCHED_SNIPPET } from "../extension-cache-patch";
import { installLoaderHook } from "../loader-hook";

const CHANGED_SNIPPET = `    if (extensionCacheCwd !== undefined && !pathsEqual(resolvedCwd, extensionCacheCwd)) clearExtensionCache();
`;

const mode = process.argv[2];
const unpatchWith =
  mode === "hook" || mode === "control"
    ? ORIGINAL_SNIPPET
    : mode === "changed"
      ? CHANGED_SNIPPET
      : undefined;
/** The bundled loader's source with the bun patch swapped for the mode's snippet. */
function readUnpatched(path: string): string {
  const text = readFileSync(path, "utf8");
  if (unpatchWith === undefined) return text;
  if (!text.includes(PATCHED_SNIPPET)) throw new Error("bundled SDK is not patched");
  return text.replace(PATCHED_SNIPPET, unpatchWith);
}
if (mode === "control") {
  Bun.plugin({
    name: "undo the bun patch",
    setup(build) {
      build.onLoad({ filter: LOADER_PATH }, ({ path }) => ({
        contents: readUnpatched(path),
        loader: "js",
      }));
    },
  });
}
const hook = mode === "hook" || mode === "changed" ? installLoaderHook(readUnpatched) : undefined;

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
