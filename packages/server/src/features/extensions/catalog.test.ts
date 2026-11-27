/**
 * The dispatcher's catalog keeps only extensions that are switched on somewhere: the catalog
 * filter, the "enabled anywhere" rule, and that a disabled extension's module never runs.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import { buildCatalog, enabledAnywhere, enabledRefs } from "./catalog";
import type { DetectedExtension } from "./detect";
import { createExtensionInstances } from "./instances/instances";

let home: string;

beforeEach(async () => {
  home = await tempDir("pi-canopy-catalog-");
  Reflect.set(globalThis, "__factoryCalls", []);
});

afterEach(async () => {
  await removeDir(home);
});

/** An extension file that records its factory call and registers one tool named after it. */
async function installMarker(name: string): Promise<void> {
  const dir = join(home, ".pi", "agent", "extensions");
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, `${name}.js`),
    `export default function ext(pi) {
  globalThis.__factoryCalls.push(${JSON.stringify(name)});
  pi.registerTool({
    name: ${JSON.stringify(`${name}_tool`)},
    label: "Marker",
    description: "Marker.",
    parameters: { type: "object", properties: {} },
    async execute() { return { content: [{ type: "text", text: "ok" }] }; },
  });
}
`,
  );
}

const factoryCalls = (): string[] => {
  const calls: unknown = Reflect.get(globalThis, "__factoryCalls");
  return Array.isArray(calls) ? calls.map(String) : [];
};

describe("enabledAnywhere", () => {
  const none = { extensions: {} };

  it("is on for a global switch, a project switch, or a thread row", () => {
    const enabled = enabledAnywhere({
      global: { extensions: { "global:a": true } },
      projects: [{ extensions: { "global:b": true } }, none],
      threadExtensions: ["global:c"],
    });
    expect(["global:a", "global:b", "global:c", "global:d"].map(enabled)).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });

  it("keeps an extension on globally when one project switches it off", () => {
    const enabled = enabledAnywhere({
      global: { extensions: { "global:a": true } },
      projects: [{ extensions: { "global:a": false } }],
      threadExtensions: [],
    });
    expect(enabled("global:a")).toBe(true);
  });
});

describe("enabledRefs", () => {
  it("never loads a package pi-canopy runs its own version of, even when switched on", () => {
    const detected = ["npm:@tomooshi/caveman-milk-pi", "npm:@ff-labs/pi-fff"].map(
      (source): DetectedExtension => ({
        id: `package:user:${source}`,
        path: `/home/.pi/agent/npm/node_modules/${source.slice(4)}`,
        source: "package",
        scope: "global",
        installedBy: "local",
      }),
    );
    expect(enabledRefs(detected, () => true).map((ref) => ref.id)).toEqual([
      "package:user:npm:@ff-labs/pi-fff",
    ]);
  });
});

describe("the catalog filter", () => {
  it("registers only the enabled extension's tools and never calls a disabled factory", async () => {
    for (const name of ["alpha", "beta", "gamma"]) await installMarker(name);
    const isEnabled = enabledAnywhere({
      global: { extensions: {} },
      projects: [{ extensions: { "global:beta": true } }],
      threadExtensions: [],
    });

    const catalog = await buildCatalog({ homeDir: home, projectPaths: [], isEnabled });
    expect(catalog.map((ref) => ref.id)).toEqual(["global:beta"]);

    const logs: string[] = [];
    const instances = await createExtensionInstances({
      catalog,
      enabledFor: () => undefined,
      log: {
        info: (line) => logs.push(line),
        warn: (line) => logs.push(line),
        debug: (line) => logs.push(line),
      },
      postSystemEntry: () => undefined,
    });
    try {
      expect((instances.extension.tools ?? []).map((tool) => tool.name)).toEqual(["beta_tool"]);
      expect(factoryCalls()).toEqual(["beta"]);
      expect(logs.filter((line) => /alpha|gamma/.test(line))).toEqual([]);
    } finally {
      await instances.dispose();
    }
  });

  it("lists every detected extension when no filter is given", async () => {
    for (const name of ["alpha", "beta"]) await installMarker(name);
    const catalog = await buildCatalog({ homeDir: home, projectPaths: [] });
    expect(catalog.map((ref) => ref.id).sort()).toEqual(["global:alpha", "global:beta"]);
    expect(factoryCalls()).toEqual([]);
  });
});
