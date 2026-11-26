/** `GET /api/projects/:id/skills` (contract `listSkills`) on a real server with a temp home. */
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { ListSkillsResponseSchema } from "@pi-canopy/shared/api/endpoints";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { removeDir, tempDir } from "@/features/runs/tools/testing/temp-repo";
import { NO_SWITCHES, type SkillSwitches } from "./catalog";
import { createSkillsFeature } from "./feature";
import { writeSkill } from "./testing/skill-files";

let dir: string;
let home: string;
let project: string;
let server: CanopyServer | undefined;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-skills-route-");
  home = join(dir, "home");
  project = join(dir, "project");
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  await removeDir(dir);
});

async function get(path: string): Promise<{ status: number; json: unknown }> {
  if (server === undefined) throw new Error("no server");
  const { token } = await pair(server);
  const res = await server.app.request(`${TEST_ORIGIN}/api${path}`, {
    headers: { authorization: `Bearer ${token}`, origin: TEST_ORIGIN },
  });
  return { status: res.status, json: await res.json() };
}

describe("listSkills route", () => {
  it("lists detected skills with switches, duplicates and missing rows", async () => {
    const globalDir = join(home, ".pi", "agent", "skills");
    await writeSkill({ dir: globalDir, folder: "tdd", description: "Test first" });
    const gone = await writeSkill({ dir: globalDir, folder: "gone", description: "Leaves" });
    const kept = await writeSkill({
      dir: join(project, ".agents", "skills"),
      folder: "local",
      description: "Local one",
    });
    const dup = await writeSkill({
      dir: join(project, ".pi", "skills"),
      folder: "local",
      description: "Local two",
    });
    const projects = new Map([["p1", { id: "p1", path: project }]]);
    const skills = createSkillsFeature({
      homeDir: home,
      projectById: (id) => projects.get(id),
      switches: (projectId): SkillSwitches =>
        projectId === "p1" ? { skills: { tdd: "off", gone: "auto" } } : NO_SWITCHES,
    });
    server = await bootTestServer({ dir, features: [modelsFeature, skills] });

    const first = ListSkillsResponseSchema.parse((await get("/projects/p1/skills")).json);
    // Order inside one directory is the filesystem's; compare the global rows by name.
    const rows = first.skills.map((s) => [s.name, s.scope, s.mode, s.missing]);
    expect(rows.slice(0, 2).toSorted()).toEqual([
      ["gone", "global", "auto", false],
      ["tdd", "global", "off", false],
    ]);
    expect(rows[2]).toEqual(["local", "project", "manual", false]);
    expect(first.duplicates).toEqual([
      { name: "local", path: dup, scope: "project", keptPath: kept },
    ]);

    await rm(join(globalDir, "gone"), { recursive: true });
    const second = ListSkillsResponseSchema.parse((await get("/projects/p1/skills")).json);
    expect(second.skills.at(-1)).toEqual({
      name: "gone",
      description: "Leaves",
      path: gone,
      scope: "global",
      mode: "auto",
      missing: true,
      installedBy: "local",
    });
  });

  it("shows a skill deleted while the server was down as missing (F16)", async () => {
    const globalDir = join(home, ".pi", "agent", "skills");
    const gone = await writeSkill({ dir: globalDir, folder: "gone", description: "Leaves" });
    const projects = new Map([["p1", { id: "p1", path: project }]]);
    const feature = () =>
      createSkillsFeature({
        homeDir: home,
        projectById: (id) => projects.get(id),
        switches: (): SkillSwitches => ({ skills: { gone: "auto" } }),
      });
    server = await bootTestServer({ dir, features: [modelsFeature, feature()] });
    const first = ListSkillsResponseSchema.parse((await get("/projects/p1/skills")).json);
    expect(first.skills.map((s) => [s.name, s.missing])).toEqual([["gone", false]]);
    await server.close();
    server = undefined;

    await rm(join(globalDir, "gone"), { recursive: true });
    server = await bootTestServer({ dir, features: [modelsFeature, feature()] });
    const second = ListSkillsResponseSchema.parse((await get("/projects/p1/skills")).json);
    expect(second.skills).toEqual([
      {
        name: "gone",
        description: "Leaves",
        path: gone,
        scope: "global",
        mode: "auto",
        missing: true,
        installedBy: "local",
      },
    ]);
  });

  it("answers 404 for a project the registry does not know", async () => {
    server = await bootTestServer({
      dir,
      features: [modelsFeature, createSkillsFeature({ homeDir: home })],
    });
    const res = await get("/projects/nope/skills");
    expect(res.status).toBe(404);
  });
});
