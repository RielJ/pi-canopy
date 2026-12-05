import { describe, expect, it } from "vitest";
import type { CatalogSkill } from "./catalog";
import { readsSkill, threadSkillsView } from "./thread-skills-view";
import type { ReadSkillFile } from "./thread-skills";

const files = new Map<string, string>();
const read: ReadSkillFile = (path) => {
  const content = files.get(path);
  if (content === undefined) throw new Error(`ENOENT: ${path}`);
  return content;
};

function skill(name: string, body: string, baseDir = `/home/me/.pi/agent/skills/${name}`) {
  const path = `${baseDir}/SKILL.md`;
  files.set(path, body);
  return {
    name,
    description: `${name} skill`,
    path,
    baseDir,
    scope: "global",
    installedBy: "local",
    mode: "auto",
    enabled: true,
    skill: {
      name,
      description: `${name} skill`,
      filePath: path,
      baseDir,
      sourceInfo: { path, source: "global", scope: "user", origin: "top-level", baseDir },
      disableModelInvocation: false,
    },
  } satisfies CatalogSkill;
}

describe("readsSkill", () => {
  const path = "/repo/.agents/skills/tdd/SKILL.md";

  it("matches the same absolute path, a ~/ path, and a relative path the skill path ends with", () => {
    expect(readsSkill(path, path, "/home/me")).toBe(true);
    expect(readsSkill("~/x/SKILL.md", "/home/me/x/SKILL.md", "/home/me")).toBe(true);
    expect(readsSkill(".agents/skills/tdd/SKILL.md", path, "/home/me")).toBe(true);
    expect(readsSkill("./.agents/skills/tdd/SKILL.md", path, "/home/me")).toBe(true);
  });

  it("does not match another file, a partial name, or a path that climbs out", () => {
    expect(readsSkill("/repo/.agents/skills/tdd/README.md", path, "/home/me")).toBe(false);
    expect(readsSkill("dd/SKILL.md", path, "/home/me")).toBe(false);
    expect(readsSkill("../skills/tdd/SKILL.md", path, "/home/me")).toBe(false);
  });
});

describe("threadSkillsView (SP-11)", () => {
  it("lists picks with size and run first, skills read during the run, and missing picks", () => {
    const a = skill("a", "x".repeat(2048));
    const b = skill("b", "short");
    const c = skill("c", "C", "/repo/.agents/skills/c");
    skill("off", "Off");
    const view = threadSkillsView({
      skills: { picked: ["a", "b", "d", "off"], runFirst: ["a"] },
      catalog: {
        enabled: { skills: [a, b, c], duplicates: [] },
        onDisk: new Set(["a", "b", "c", "off"]),
        switchedOff: new Set(["off"]),
      },
      readPaths: [".agents/skills/c/SKILL.md", a.path, "/repo/src/app.ts"],
      homeDir: "/home/me",
      read,
    });
    expect(view).toEqual({
      picked: [
        { name: "a", bytes: 2048, runFirst: true },
        { name: "b", bytes: 5, runFirst: false },
      ],
      read: ["c"],
      missing: [
        { name: "d", reason: "missing" },
        { name: "off", reason: "switched_off" },
      ],
    });
  });

  it("reports a pick whose file cannot be read as missing, and is empty with no picks", () => {
    const gone = skill("gone", "G");
    files.delete(gone.path);
    const catalog = {
      enabled: { skills: [gone], duplicates: [] },
      onDisk: new Set(["gone"]),
      switchedOff: new Set<string>(),
    };
    const base = { catalog, readPaths: [], homeDir: "/home/me", read };
    expect(
      threadSkillsView({ ...base, skills: { picked: ["gone"], runFirst: [] } }).missing,
    ).toEqual([{ name: "gone", reason: "missing" }]);
    expect(threadSkillsView({ ...base, skills: undefined })).toEqual({
      picked: [],
      read: [],
      missing: [],
    });
  });
});
