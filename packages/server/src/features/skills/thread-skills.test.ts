import { parseSkillBlock } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import type { CatalogSkill, SkillCatalog } from "./catalog";
import {
  type ReadSkillFile,
  renderThreadSkills,
  runFirstPrefix,
  skillBlock,
  THREAD_SKILLS_BUDGET_BYTES,
  withRunFirst,
} from "./thread-skills";

const files = new Map<string, string>();
const read: ReadSkillFile = (path) => {
  const content = files.get(path);
  if (content === undefined) throw new Error(`ENOENT: ${path}`);
  return content;
};

function skill(name: string, body: string): CatalogSkill {
  const baseDir = `/skills/${name}`;
  const path = `${baseDir}/SKILL.md`;
  files.set(path, `---\nname: ${name}\ndescription: ${name} skill\n---\n\n${body}\n`);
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
  };
}

function catalog(...skills: CatalogSkill[]): SkillCatalog {
  return { skills, duplicates: [] };
}

describe("renderThreadSkills (FR-S4)", () => {
  it("inlines picks in pick order as pi skill blocks, without frontmatter", () => {
    const a = skill("a", "Body A");
    const b = skill("b", "Body B");
    const out = renderThreadSkills({ picked: ["b", "a"], runFirst: [] }, catalog(a, b), read);
    expect(out.missing).toEqual([]);
    expect(out.text).toBe(`${skillBlock(b, "Body B")}\n\n${skillBlock(a, "Body A")}`);
    expect(out.text).not.toContain("description:");
  });

  it("lists picks past the 24 KB budget as REQUIRED reads, from the first that does not fit", () => {
    const big = skill("big", "x".repeat(THREAD_SKILLS_BUDGET_BYTES - 500));
    const over = skill("over", "y".repeat(1000));
    const small = skill("small", "tiny");
    const out = renderThreadSkills(
      { picked: ["big", "over", "small"], runFirst: [] },
      catalog(big, over, small),
      read,
    );
    const text = out.text ?? "";
    expect(text.startsWith(`<skill name="big"`)).toBe(true);
    expect(text).not.toContain(`<skill name="over"`);
    expect(text).not.toContain(`<skill name="small"`);
    expect(
      text.endsWith(
        `REQUIRED: read ${over.path} before you start\n\nREQUIRED: read ${small.path} before you start`,
      ),
    ).toBe(true);
    const inlined = text.slice(0, text.indexOf("\n\nREQUIRED"));
    expect(Buffer.byteLength(inlined, "utf8")).toBeLessThanOrEqual(THREAD_SKILLS_BUDGET_BYTES);
  });

  it("counts bytes, not characters", () => {
    // 3 bytes per character: 9000 characters is 27,000 bytes, over the budget.
    const wide = skill("wide", "€".repeat(9000));
    const out = renderThreadSkills({ picked: ["wide"], runFirst: [] }, catalog(wide), read);
    expect(out.text).toBe(`REQUIRED: read ${wide.path} before you start`);
  });

  it("leaves out runFirst skills and reports missing picks", () => {
    const a = skill("a", "Body A");
    const first = skill("first", "Run me first");
    const gone = skill("gone", "Was here");
    files.delete(gone.path);
    const out = renderThreadSkills(
      { picked: ["first", "a", "gone", "never"], runFirst: ["first"] },
      catalog(a, first, gone),
      read,
    );
    expect(out.text).toBe(skillBlock(a, "Body A"));
    expect(out.missing).toEqual(["gone", "never"]);
  });

  it("renders nothing for no picks", () => {
    expect(renderThreadSkills({ picked: [], runFirst: [] }, catalog(), read)).toEqual({
      text: undefined,
      missing: [],
    });
  });
});

describe("runFirstPrefix (FR-S5)", () => {
  it("round-trips through pi's parseSkillBlock with the brief as the user message", () => {
    const tdd = skill("tdd", "Write the test first.\n\nThen the fix.");
    const prefix = runFirstPrefix(["tdd"], catalog(tdd), read);
    expect(prefix.missing).toEqual([]);
    const turn = withRunFirst(prefix.text, "Goal: fix the login bug.");

    expect(parseSkillBlock(turn)).toEqual({
      name: "tdd",
      location: tdd.path,
      content: `References are relative to ${tdd.baseDir}.\n\nWrite the test first.\n\nThen the fix.`,
      userMessage: "Goal: fix the login bug.",
    });
  });

  it("chains several skills in order, each parseable in turn", () => {
    const one = skill("one", "First");
    const two = skill("two", "Second");
    const turn = withRunFirst(
      runFirstPrefix(["one", "two"], catalog(one, two), read).text,
      "Brief",
    );

    const outer = parseSkillBlock(turn);
    expect(outer?.name).toBe("one");
    const inner = parseSkillBlock(outer?.userMessage ?? "");
    expect(inner?.name).toBe("two");
    expect(inner?.userMessage).toBe("Brief");
  });

  it("reports a missing runFirst skill and leaves the message alone without a prefix", () => {
    const out = runFirstPrefix(["gone"], catalog(), read);
    expect(out).toEqual({ text: undefined, missing: ["gone"] });
    expect(withRunFirst(out.text, "Brief")).toBe("Brief");
  });
});
