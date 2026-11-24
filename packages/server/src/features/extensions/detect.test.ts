import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { detectExtensions } from "./detect";

const fixtures = join(import.meta.dirname, "testing", "fixtures");
const tmp = await mkdtemp(join(tmpdir(), "canopy-detect-"));
afterAll(() => rm(tmp, { recursive: true, force: true }));

describe("detectExtensions", () => {
  it("lists global files, project folders, and installed settings packages without running them", async () => {
    const home = join(tmp, "home");
    const project = join(tmp, "project");
    const agentDir = join(home, ".pi", "agent");
    await mkdir(join(agentDir, "extensions", "notes"), { recursive: true });
    // A throwing factory proves detection never runs code.
    await cp(join(fixtures, "unsupported.js"), join(agentDir, "extensions", "boom.js"));
    await writeFile(join(agentDir, "extensions", "readme.md"), "not an extension");
    await mkdir(join(project, ".pi", "extensions", "guard"), { recursive: true });
    await cp(join(fixtures, "guard.js"), join(project, ".pi", "extensions", "guard", "index.ts"));
    await mkdir(join(project, ".pi", "extensions", "empty"), { recursive: true });
    await cp(join(fixtures, "pkg"), join(agentDir, "npm", "node_modules", "fixture-pkg"), {
      recursive: true,
    });
    await writeFile(
      join(agentDir, "settings.json"),
      JSON.stringify({ packages: ["npm:fixture-pkg", { source: "npm:not-installed" }] }),
    );

    const found = await detectExtensions({ homeDir: home, projectPath: project });

    expect(found).toEqual([
      { id: "global:boom", path: join(agentDir, "extensions", "boom.js"), source: "global" },
      { id: "project:guard", path: join(project, ".pi", "extensions", "guard"), source: "project" },
      {
        id: "package:npm:fixture-pkg",
        path: join(agentDir, "npm", "node_modules", "fixture-pkg"),
        source: "package",
      },
    ]);
  });

  it("returns nothing when no folders or settings exist", async () => {
    expect(
      await detectExtensions({ homeDir: join(tmp, "nohome"), projectPath: join(tmp, "nope") }),
    ).toEqual([]);
  });
});
