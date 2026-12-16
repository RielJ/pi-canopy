import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createLastSeenStore, type SeenSkill } from "../last-seen";

const skill = (name: string, scope: SeenSkill["scope"]): SeenSkill => ({
  name,
  description: `${name} skill`,
  path: `/skills/${name}/SKILL.md`,
  scope,
});

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("forget (install spec FR-28)", () => {
  it("drops a project skill from that project only", async () => {
    const store = createLastSeenStore();
    await store.record("p1", [skill("lint", "project")]);
    await store.record("p2", [skill("lint", "project")]);
    await store.forget({ scope: "project", projectId: "p1", name: "lint" });
    expect([...store.get("p1").keys()]).toEqual([]);
    expect([...store.get("p2").keys()]).toEqual(["lint"]);
  });

  it("drops a global skill from every project, and leaves a project skill of the same name", async () => {
    const store = createLastSeenStore();
    await store.record("p1", [skill("tdd", "global")]);
    await store.record("", [skill("tdd", "global")]);
    await store.record("p2", [skill("tdd", "project")]);
    await store.forget({ scope: "global", name: "tdd" });
    expect(store.get("p1").size).toBe(0);
    expect(store.get("").size).toBe(0);
    expect([...store.get("p2").keys()]).toEqual(["tdd"]);
  });

  it("writes the file once loaded", async () => {
    const dir = await mkdtemp(join(tmpdir(), "last-seen-"));
    dirs.push(dir);
    const store = createLastSeenStore();
    await store.load(dir);
    await store.record("p1", [skill("lint", "project"), skill("keep", "project")]);
    await store.forget({ scope: "project", projectId: "p1", name: "lint" });
    const file: unknown = JSON.parse(await readFile(join(dir, "skills-last-seen.json"), "utf8"));
    expect(file).toEqual({ p1: { keep: skill("keep", "project") } });
  });
});
