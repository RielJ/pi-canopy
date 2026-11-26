/**
 * `GET /api/projects/:id/skills` (contract `listSkills`) and `GET …/skills/:scope/:name/file`
 * (`readSkillFile`) on a real server with a temp home.
 */
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { ListSkillsResponseSchema, SkillFileResponseSchema } from "@pi-canopy/shared/api/endpoints";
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

describe("readSkillFile route", () => {
  it("returns a detected skill's whole SKILL.md, found by scope and name", async () => {
    const globalPath = await writeSkill({
      dir: join(home, ".pi", "agent", "skills"),
      folder: "tdd",
      description: "Test first",
    });
    const localPath = await writeSkill({
      dir: join(project, ".agents", "skills"),
      folder: "local",
      description: "Local one",
    });
    const projects = new Map([["p1", { id: "p1", path: project }]]);
    server = await bootTestServer({
      dir,
      features: [
        modelsFeature,
        createSkillsFeature({ homeDir: home, projectById: (id) => projects.get(id) }),
      ],
    });

    const global = await get("/projects/p1/skills/global/tdd/file");
    expect(global.status).toBe(200);
    expect(SkillFileResponseSchema.parse(global.json).text).toBe(
      await readFile(globalPath, "utf8"),
    );
    const local = SkillFileResponseSchema.parse(
      (await get("/projects/p1/skills/project/local/file")).json,
    );
    expect(local.text).toBe(await readFile(localPath, "utf8"));

    // The scope must match: a global skill is not found as a project one.
    expect((await get("/projects/p1/skills/project/tdd/file")).status).toBe(404);
    expect((await get("/projects/p1/skills/global/nope/file")).status).toBe(404);
    expect((await get("/projects/nope/skills/global/tdd/file")).status).toBe(404);
    // The name is only matched against detected skills, never joined into a path.
    expect((await get("/projects/p1/skills/global/..%2F..%2Fetc%2Fpasswd/file")).status).toBe(404);

    await rm(join(home, ".pi", "agent", "skills", "tdd"), { recursive: true });
    expect((await get("/projects/p1/skills/global/tdd/file")).status).toBe(404);
  });
});
