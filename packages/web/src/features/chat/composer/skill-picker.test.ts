import type { SkillView } from "@pi-canopy/shared/skills/skill-view";
import { describe, expect, it } from "vitest";
import { matchSkills, skillPickBlock, slashQuery } from "./skill-picker";

function skill(name: string, extra: Partial<SkillView> = {}): SkillView {
  return {
    name,
    description: `${name} skill`,
    path: `/home/u/.pi/agent/skills/${name}/SKILL.md`,
    scope: "global",
    enabled: true,
    missing: false,
    ...extra,
  };
}

describe("slashQuery", () => {
  it("reads the word after a leading slash, with or without pi's skill: prefix", () => {
    expect(slashQuery("/")).toBe("");
    expect(slashQuery("/td")).toBe("td");
    expect(slashQuery("/skill:td")).toBe("td");
  });

  it("is undefined once the draft is more than a slash word", () => {
    expect(slashQuery("")).toBeUndefined();
    expect(slashQuery("hi /td")).toBeUndefined();
    expect(slashQuery("/tdd fix it")).toBeUndefined();
    expect(slashQuery("/tdd\n")).toBeUndefined();
  });
});

describe("matchSkills", () => {
  it("keeps only enabled, present skills, name prefix matches first", () => {
    const skills = [
      skill("design", { description: "UI polish and tdd-friendly layout" }),
      skill("pi-tdd"),
      skill("tdd"),
      skill("off-tdd", { enabled: false }),
      skill("gone-tdd", { missing: true }),
    ];
    expect(matchSkills(skills, "TDD").map((s) => s.name)).toEqual(["tdd", "pi-tdd", "design"]);
    expect(matchSkills(skills, "").map((s) => s.name)).toEqual(["design", "pi-tdd", "tdd"]);
  });
});

describe("skillPickBlock", () => {
  it("writes the server's skill block shape with the SKILL.md path", () => {
    expect(skillPickBlock(skill("tdd"))).toBe(
      '<skill name="tdd" location="/home/u/.pi/agent/skills/tdd/SKILL.md">\n' +
        "References are relative to /home/u/.pi/agent/skills/tdd.\n</skill>\n\n",
    );
  });
});
