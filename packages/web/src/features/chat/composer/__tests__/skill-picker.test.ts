import type { SkillView } from "@pi-canopy/shared/contract/installs/skills-extensions";
import { describe, expect, it } from "vitest";
import { insertSkillRef, matchSkills, skillPickRef, slashQuery } from "../skill-picker";

function skill(name: string, extra: Partial<SkillView> = {}): SkillView {
  return {
    name,
    description: `${name} skill`,
    path: `/home/u/.pi/agent/skills/${name}/SKILL.md`,
    scope: "global",
    mode: "auto",
    missing: false,
    installedBy: "local",
    ...extra,
  };
}

describe("slashQuery", () => {
  it("reads the word after a leading slash, with or without pi's skill: prefix", () => {
    expect(slashQuery("/")?.query).toBe("");
    expect(slashQuery("/td")?.query).toBe("td");
    expect(slashQuery("/skill:td")?.query).toBe("td");
  });

  it("reads a slash word after whitespace, up to the caret (F54)", () => {
    expect(slashQuery("hi /td")).toEqual({ query: "td", start: 3, end: 6 });
    expect(slashQuery("fix it\n/sk")).toEqual({ query: "sk", start: 7, end: 10 });
    // Typed at the start of a draft that has words: only the part before the caret counts.
    expect(slashQuery("/tdfix it", 3)).toEqual({ query: "td", start: 0, end: 3 });
    expect(slashQuery("a /td b", 5)).toEqual({ query: "td", start: 2, end: 5 });
  });

  it("is undefined when the caret is not on a slash word", () => {
    expect(slashQuery("")).toBeUndefined();
    expect(slashQuery("/tdd fix it")).toBeUndefined();
    expect(slashQuery("/tdd\n")).toBeUndefined();
    expect(slashQuery("see a/td")).toBeUndefined();
    expect(slashQuery("at /usr/bin")).toBeUndefined();
    expect(slashQuery("hi /td", 2)).toBeUndefined();
  });
});

describe("insertSkillRef (F54)", () => {
  it("replaces the typed slash word and keeps the rest of the draft", () => {
    const at = (text: string, caret?: number) => {
      const token = slashQuery(text, caret);
      if (token === undefined) throw new Error(`no slash word in ${text}`);
      return insertSkillRef(text, token, "/skill:tdd ");
    };
    expect(at("/td")).toEqual({ text: "/skill:tdd ", caret: 11 });
    expect(at("fix it /td")).toEqual({ text: "fix it /skill:tdd ", caret: 18 });
    expect(at("/tdfix it", 3)).toEqual({ text: "/skill:tdd fix it", caret: 11 });
    // No doubled space when the draft already has one after the word.
    expect(at("a /td b", 5)).toEqual({ text: "a /skill:tdd b", caret: 12 });
  });
});

describe("matchSkills", () => {
  it("keeps present Auto and Manual skills, name prefix matches first", () => {
    const skills = [
      skill("design", { description: "UI polish and tdd-friendly layout" }),
      skill("pi-tdd"),
      skill("tdd"),
      skill("off-tdd", { mode: "off" }),
      skill("hand-tdd", { mode: "manual" }),
      skill("gone-tdd", { missing: true }),
    ];
    expect(matchSkills(skills, "TDD").map((s) => s.name)).toEqual([
      "tdd",
      "pi-tdd",
      "hand-tdd",
      "design",
    ]);
    expect(matchSkills(skills, "").map((s) => s.name)).toEqual([
      "design",
      "pi-tdd",
      "tdd",
      "hand-tdd",
    ]);
  });

  it("lists every skill while the word is still being typed toward pi's /skill: prefix", () => {
    const plain = (name: string, extra: Partial<SkillView> = {}) =>
      skill(name, { description: `About ${name}`, ...extra });
    const skills = [plain("design"), plain("shadcn"), plain("tdd"), plain("off", { mode: "off" })];
    // `/skil` matches no name or description, yet the user is typing `/skill:`.
    expect(matchSkills(skills, "skil").map((s) => s.name)).toEqual(["design", "shadcn", "tdd"]);
    expect(matchSkills(skills, "skill").map((s) => s.name)).toEqual(["design", "shadcn", "tdd"]);
    // Real matches still come first.
    expect(matchSkills(skills, "s").map((s) => s.name)).toEqual(["shadcn", "design", "tdd"]);
    expect(matchSkills(skills, "sx")).toEqual([]);
  });
});

describe("skillPickRef (F26)", () => {
  it("writes pi's short reference and a space, not the SKILL.md path", () => {
    expect(skillPickRef(skill("tdd"))).toBe("/skill:tdd ");
  });
});
