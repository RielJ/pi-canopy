/**
 * Loads an extension so module-level state belongs to this load only (FR-E7).
 *
 * pi's loader imports through jiti with `moduleCache: false`
 * (`pi-coding-agent/dist/core/extensions/loader.js:503-507`). That gives a fresh module for files
 * jiti transpiles (`.ts`, `.cjs`, a `.js` outside a `"type": "module"` package). But jiti 2.7
 * imports native ESM (`.mjs`, or `.js` whose nearest `package.json` says `"type": "module"`)
 * with Node's own `import()` when loading asynchronously (`eval_evalModule` in `jiti/dist/jiti.cjs`),
 * and Node caches that module by URL for the life of the process. Two loads of the same path then
 * share one module.
 *
 * For a native ESM entry this writes a one-line `.mjs` wrapper, `export { default } from
 * "<entry URL>?canopy-instance=<n>"`, and loads the wrapper with `loadExtensionAt`. The query
 * makes Node evaluate the entry again. Limits: files the entry imports are still cached and so
 * shared, and every evaluated copy stays in Node's module map until the server stops.
 */
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Extension } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import { loadExtensionAt } from "../recorder/record";

type Loaded = { extensions: Extension[]; error?: string };

const packageTypeSchema = z.object({ type: z.string().optional() });

/** The `type` of the nearest `package.json` above `file`, the way jiti looks it up. */
async function packageType(file: string): Promise<string | undefined> {
  let dir = dirname(file);
  for (;;) {
    try {
      const parsed = packageTypeSchema.safeParse(
        JSON.parse(await readFile(join(dir, "package.json"), "utf8")),
      );
      return parsed.success ? parsed.data.type : undefined;
    } catch {
      const parent = dirname(dir);
      if (parent === dir) return undefined;
      dir = parent;
    }
  }
}

/** Whether jiti hands `file` to Node's `import()` (and so Node's module cache). */
export async function isNativeEsm(file: string): Promise<boolean> {
  const ext = extname(file);
  if (ext === ".mjs") return true;
  return ext === ".js" && (await packageType(file)) === "module";
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

export type FreshLoader = {
  /** Loads `path` (a file or a pi extension folder) with module state of its own. */
  load(path: string): Promise<Loaded>;
  /** Removes the wrapper folder. */
  close(): Promise<void>;
};

/** Process-wide: Node's module map outlives every loader, so a query is never reused. */
let next = 0;

export function createFreshLoader(): FreshLoader {
  let wrappers: Promise<string> | undefined;
  /** Entry files of folder extensions, from their first load. */
  const entries = new Map<string, readonly string[]>();

  async function loadFile(file: string): Promise<Loaded> {
    if (!(await isNativeEsm(file))) return loadExtensionAt(file);
    wrappers ??= mkdtemp(join(tmpdir(), "canopy-ext-instance-"));
    const n = (next += 1);
    const wrapper = join(await wrappers, `instance-${n}.mjs`);
    const url = `${pathToFileURL(file).href}?canopy-instance=${n}`;
    await writeFile(wrapper, `export { default } from ${JSON.stringify(url)};\n`);
    try {
      return await loadExtensionAt(wrapper);
    } finally {
      await rm(wrapper, { force: true });
    }
  }

  async function load(path: string): Promise<Loaded> {
    if (!(await isDirectory(path))) return loadFile(path);
    let known = entries.get(path);
    if (known === undefined) {
      // pi resolves a folder's entries (manifest, index.ts, index.js). That load may share a
      // cached module with the recorder, so it only names the entries and is thrown away.
      const discovered = await loadExtensionAt(path);
      if (discovered.error !== undefined) return discovered;
      known = discovered.extensions.map((e) => e.resolvedPath);
      entries.set(path, known);
    }
    const extensions: Extension[] = [];
    for (const entry of known) {
      const loaded = await loadFile(entry);
      if (loaded.error !== undefined) return { extensions: [], error: loaded.error };
      extensions.push(...loaded.extensions);
    }
    return { extensions };
  }

  return {
    load,
    close: async () => {
      if (wrappers !== undefined) await rm(await wrappers, { recursive: true, force: true });
    },
  };
}
