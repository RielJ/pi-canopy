import type { UserMessage } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { expandSkillRefs, skillRefs } from "./skill-refs";

function user(content: UserMessage["content"]): UserMessage {
  return { role: "user", content, timestamp: 1 };
}

const blocks: Record<string, string> = { tdd: "<TDD>", debug: "<DEBUG>" };
const blockFor = (name: string) => blocks[name];

describe("skillRefs (F26)", () => {
  it("finds each name once, in order, at the start or after a space or paren", () => {
    expect(skillRefs("/skill:tdd then (/skill:debug), /skill:tdd.")).toEqual(["tdd", "debug"]);
  });

  it("ignores a path, a word joined to it, and a name inside an inlined block", () => {
    expect(skillRefs("see a/skill:tdd and x/skill:debug")).toEqual([]);
    const block = '<skill name="a" location="/a/SKILL.md">\nuse /skill:debug\n</skill>';
    expect(skillRefs(`${block}\n\n/skill:tdd`)).toEqual(["tdd"]);
  });
});

describe("expandSkillRefs (F26)", () => {
  it("puts one block per known name before the text and keeps the text", () => {
    const expanded = expandSkillRefs(user("/skill:tdd go /skill:tdd /skill:nope"), blockFor);
    expect(expanded.content).toBe("<TDD>\n\n/skill:tdd go /skill:tdd /skill:nope");
  });

  it("prefixes the first text part of a multi-part message", () => {
    const image = { type: "image" as const, data: "x", mimeType: "image/png" };
    const expanded = expandSkillRefs(
      user([image, { type: "text", text: "/skill:debug" }]),
      blockFor,
    );
    expect(expanded.content).toEqual([image, { type: "text", text: "<DEBUG>\n\n/skill:debug" }]);
  });

  it("returns the same message when nothing resolves", () => {
    const message = user("/skill:nope and plain text");
    expect(expandSkillRefs(message, blockFor)).toBe(message);
  });
});
