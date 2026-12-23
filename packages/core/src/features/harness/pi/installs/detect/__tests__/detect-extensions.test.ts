import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  NODE_DENY_LIST,
  REPLACED_DENY_LIST,
  TERMINAL_DENY_LIST,
} from "@pi-canopy/host/protocol/deny-defaults";
import { detectExtensions } from "../detect-extensions";

const DEFAULTS = {
  session: [...TERMINAL_DENY_LIST, ...REPLACED_DENY_LIST],
  agents: NODE_DENY_LIST,
};

const tmp = await mkdtemp(join(tmpdir(), "canopy-detect-"));
afterAll(() => rm(tmp, { recursive: true, force: true }));

const BOOM = '// Fixture: a factory that throws (FR-E3 "unsupported").\nthrow new Error("boom");\n';
const GUARD =
  "// Fixture: a guard that asks `ctx.ui.confirm` before every call (FR-E6 resolves it as denied).\nexport default () => {};\n";

/** An installed npm package with no description in its `package.json`. */
async function writePackage(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "package.json"), JSON.stringify({ name: "fixture-pkg" }));
  await writeFile(join(dir, "ext.js"), "export default () => {};\n");
}

describe("detectExtensions", () => {
  it("lists global files, project folders, and installed settings packages without running them", async () => {
    const home = join(tmp, "home");
    const project = join(tmp, "project");
    const agentDir = join(home, ".pi", "agent");
    await mkdir(join(agentDir, "extensions", "notes"), { recursive: true });
    // A throwing factory proves detection never runs code.
    await writeFile(join(agentDir, "extensions", "boom.js"), BOOM);
    await writeFile(join(agentDir, "extensions", "readme.md"), "not an extension");
    await mkdir(join(project, ".pi", "extensions", "guard"), { recursive: true });
    await writeFile(join(project, ".pi", "extensions", "guard", "index.ts"), GUARD);
    await mkdir(join(project, ".pi", "extensions", "empty"), { recursive: true });
    await writePackage(join(agentDir, "npm", "node_modules", "fixture-pkg"));
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({ packages: ["npm:fixture-pkg", { source: "npm:not-installed" }] }),
    );

    const found = await detectExtensions({ homeDir: home, projectPath: project, deny: DEFAULTS });

    expect(found).toEqual([
      {
        id: "global:boom",
        path: join(agentDir, "extensions", "boom.js"),
        source: "global",
        scope: "global",
        installedBy: "local",
        description: 'Fixture: a factory that throws (FR-E3 "unsupported").',
      },
      {
        id: "project:guard",
        path: join(project, ".pi", "extensions", "guard"),
        source: "project",
        scope: "project",
        installedBy: "local",
        description:
          "Fixture: a guard that asks `ctx.ui.confirm` before every call (FR-E6 resolves it as denied).",
      },
      {
        // No package.json description: no description.
        id: "package:user:npm:fixture-pkg",
        path: join(agentDir, "npm", "node_modules", "fixture-pkg"),
        source: "package",
        scope: "global",
        installedBy: "local",
      },
    ]);
  });

  it("lists global and project packages with their scope; a record makes one canopy's (FR-32, AC-14)", async () => {
    const home = join(tmp, "home-scoped");
    const project = join(tmp, "project-scoped");
    const agentDir = join(home, ".pi", "agent");
    const projectPi = join(project, ".pi");
    await writePackage(join(agentDir, "npm", "node_modules", "fixture-pkg"));
    // `pi install -l npm:fixture-pkg` outside canopy: a project install with no record (AC-14).
    await writePackage(join(projectPi, "npm", "node_modules", "fixture-pkg"));
    await writePackage(join(projectPi, "npm", "node_modules", "ours"));
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({ packages: ["npm:fixture-pkg"] }),
    );
    await writeFile(
      join(projectPi, "settings.json"),
      JSON.stringify({ packages: ["npm:fixture-pkg", "npm:ours@1.0.0"] }),
    );
    await writeFile(
      join(projectPi, "canopy-installs.json"),
      JSON.stringify({
        version: 1,
        packages: {
          "npm:ours": {
            source: "npm:ours@1.0.0",
            version: "1.0.0",
            scriptsAllowed: false,
            installedAt: 1,
          },
        },
      }),
    );

    const found = await detectExtensions({ homeDir: home, projectPath: project, deny: DEFAULTS });

    expect(found).toEqual([
      {
        id: "package:user:npm:fixture-pkg",
        path: join(agentDir, "npm", "node_modules", "fixture-pkg"),
        source: "package",
        scope: "global",
        installedBy: "local",
      },
      {
        id: "package:project:npm:fixture-pkg",
        path: join(projectPi, "npm", "node_modules", "fixture-pkg"),
        source: "package",
        scope: "project",
        installedBy: "local",
      },
      {
        id: "package:project:npm:ours",
        path: join(projectPi, "npm", "node_modules", "ours"),
        source: "package",
        scope: "project",
        installedBy: "canopy",
      },
    ]);
    // Detection never writes pi's settings.
    expect(await readFile(join(projectPi, "settings.json"), "utf8")).toBe(
      JSON.stringify({ packages: ["npm:fixture-pkg", "npm:ours@1.0.0"] }),
    );
  });

  it("reads a description from package.json, a block comment, or line comments (F5)", async () => {
    const home = join(tmp, "home-desc");
    const project = join(tmp, "project-desc");
    const dir = join(home, ".pi", "agent", "extensions");
    await mkdir(join(dir, "pkg"), { recursive: true });
    await writeFile(
      join(dir, "pkg", "package.json"),
      JSON.stringify({ name: "pkg", description: "  Guards   git pushes.  " }),
    );
    await writeFile(join(dir, "pkg", "index.ts"), "// Not this: package.json wins.\n");
    await writeFile(
      join(dir, "block.ts"),
      "#!/usr/bin/env node\n/**\n * Masks old tool output\n * to save tokens.\n *\n * Second paragraph.\n * @module block\n */\nexport default () => {};\n",
    );
    await writeFile(
      join(dir, "lines.js"),
      "// @ts-nocheck\n// Adds a /btw side chat.\n// Keeps the main run going.\n\n// Not this.\n",
    );
    await writeFile(join(dir, "bare.js"), "export default () => {};\n");
    await writeFile(join(dir, "long.js"), `// ${"x".repeat(300)}\n`);

    const found = await detectExtensions({ homeDir: home, projectPath: project, deny: DEFAULTS });
    const byId = Object.fromEntries(found.map((e) => [e.id, e.description]));

    expect(byId).toEqual({
      "global:bare": undefined,
      "global:block": "Masks old tool output to save tokens.",
      "global:lines": "Adds a /btw side chat. Keeps the main run going.",
      "global:long": `${"x".repeat(199)}…`,
      "global:pkg": "Guards git pushes.",
    });
    expect(found.find((e) => e.id === "global:bare")).not.toHaveProperty("description");
  });

  it("says why a denied extension never loads, and what runs in its place", async () => {
    const home = join(tmp, "home-builtin");
    const agentDir = join(home, ".pi", "agent");
    const ask = "@juicesharp/rpiv-ask-user-question";
    const modules = join(agentDir, "npm", "node_modules");
    await writePackage(join(modules, ask));
    await writePackage(join(modules, "pi-vim"));
    await writePackage(join(modules, "@sting8k", "pi-vcc"));
    await mkdir(join(agentDir, "extensions"), { recursive: true });
    await writeFile(join(agentDir, "extensions", "pi-notify.ts"), "export default () => {};\n");
    const packages = [`npm:${ask}`, "npm:pi-vim", "npm:@sting8k/pi-vcc"];
    await writeFile(join(agentDir, "settings.json"), JSON.stringify({ packages }));
    const detect = async (deny: Parameters<typeof detectExtensions>[0]["deny"]) =>
      (await detectExtensions({ homeDir: home, projectPath: join(tmp, "nope"), deny })).map((e) => [
        e.id,
        e.denied,
        e.builtIn,
        e.agentsWithout,
      ]);

    expect(await detect(DEFAULTS)).toEqual([
      // The session has a process of its own, so only its agents go without.
      ["global:pi-notify", undefined, undefined, expect.stringMatching(/terminal/)],
      [
        `package:user:npm:${ask}`,
        expect.stringMatching(/ask card/),
        expect.stringMatching(/ask_user/),
        undefined,
      ],
      ["package:user:npm:pi-vim", expect.stringMatching(/terminal/), undefined, undefined],
      ["package:user:npm:@sting8k/pi-vcc", undefined, undefined, undefined],
    ]);
    // The user's own list replaces canopy's.
    const mine = [{ name: "@sting8k/pi-vcc", reason: "mine" }];
    expect(await detect({ session: mine, agents: mine })).toEqual([
      ["global:pi-notify", undefined, undefined, undefined],
      [`package:user:npm:${ask}`, undefined, undefined, undefined],
      ["package:user:npm:pi-vim", undefined, undefined, undefined],
      ["package:user:npm:@sting8k/pi-vcc", "mine", undefined, undefined],
    ]);
  });

  it("returns nothing when no folders or settings exist", async () => {
    expect(
      await detectExtensions({
        homeDir: join(tmp, "nohome"),
        projectPath: join(tmp, "nope"),
        deny: DEFAULTS,
      }),
    ).toEqual([]);
  });
});
