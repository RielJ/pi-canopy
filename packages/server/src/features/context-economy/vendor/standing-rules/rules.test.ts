// source: ~/.pi/agent/extensions/standing-rules/test/rules.test.ts, ported from node:test to vitest.
import { describe, expect, it } from "vitest";
import { extractRules, rulesSection } from "./rules";

describe("extractRules", () => {
  it("keeps a rule sentence and attaches its qualifier", () => {
    expect(
      extractRules(
        "Looks good. From now on, run lint before tests. Unless the change is docs only.",
      ),
    ).toEqual(["From now on, run lint before tests. Unless the change is docs only."]);
  });

  it("drops questions, plain requests and pasted code", () => {
    expect(
      extractRules(
        'Should we never cache this?\nFix the login bug.\n{\n  "noCache": true,\n}\n  const x = never();',
      ),
    ).toEqual([]);
  });

  it("skips injected skill text", () => {
    expect(extractRules("<skill name=x>Always do Y.</skill>")).toEqual([]);
  });

  it("treats curly and straight apostrophes the same", () => {
    expect(extractRules("Don\u2019t touch the lockfile.")).toEqual([
      "Don\u2019t touch the lockfile.",
    ]);
    expect(extractRules("Let\u2019s go with the queue approach.")).toEqual([
      "Let\u2019s go with the queue approach.",
    ]);
  });

  it("keeps casual decisions and constraints", () => {
    for (const s of [
      "go with option B",
      "no tables, only bullet lists in the report",
      "use pnpm for every package script",
      "the footer should stay pinned to the bottom",
      "we'd want the sidebar collapsed by default",
      "not the whole solution in one reply",
      "pls commit by file",
    ])
      expect({ s, rules: extractRules(s) }).toEqual({ s, rules: [s] });
  });

  it("keeps questions that propose a standing rule", () => {
    for (const s of [
      "Can we only run the slow tests on main?",
      "can you make sure every page has a skip link?",
      "I think we'd want dark mode on, but maybe softer colors?",
    ])
      expect({ s, rules: extractRules(s) }).toEqual({ s, rules: [s] });
  });

  it("drops information questions and chat", () => {
    for (const s of [
      "So must I write the parser myself?",
      "How can we make sure the cache only grows?",
      "Do you think we need a queue here?",
      "Can you help me with the setup we need?",
      "I don't know why the build is slow.",
      "I don't think it's needed",
      "It worked yesterday but i don't",
      "The only issue is the slow start.",
      "it should've picked up the new config",
      "Please stop it and run the command again.",
      "instead of",
    ])
      expect({ s, rules: extractRules(s) }).toEqual({ s, rules: [] });
  });

  it("drops log lines", () => {
    expect(extractRules("Warning: packages must declare peers\nError: never resolved")).toEqual([]);
  });

  it("trims a long rule around its trigger instead of dropping it", () => {
    const filler = "we went through the whole layout together ".repeat(10);
    const [rule, ...rest] = extractRules(
      `${filler}and from now on keep every card the same height ${filler}`,
    );
    expect(rest.length).toBe(0);
    expect(rule!.length).toBeLessThanOrEqual(302);
    expect(rule).toMatch(/^….*from now on keep every card the same height.*…$/);
  });

  it("reads only the lead-in and closing of a pasted document", () => {
    const pasted = Array.from(
      { length: 12 },
      (_, i) => `Candidates must complete section ${i} without outside help.`,
    ).join("\n\n");
    expect(
      extractRules(
        `Help me answer this email, use a friendly tone.\n\n${pasted}\n\nKeep it short.`,
      ),
    ).toEqual(["Help me answer this email, use a friendly tone.", "Keep it short."]);
  });
});

describe("rulesSection", () => {
  it("dedupes and keeps the newest rules within budget", () => {
    const entries = ["Always use tabs.", "Always use tabs.", "Never push on Fridays."];
    const big = rulesSection(entries, 1000);
    expect(big.found).toBe(2);
    expect(big.kept).toBe(2);
    const small = rulesSection(entries, 30);
    expect(small.kept).toBe(1);
    expect(small.text).toMatch(/Never push on Fridays\./);
    expect(small.text).not.toMatch(/tabs/);
  });
});
