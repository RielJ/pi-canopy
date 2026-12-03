// source: ~/.pi/agent/extensions/standing-rules/inject.ts (github.com/RielJ/dotfiles 1d6fc74)
// pi-canopy: `standingRules` takes the summarized messages' texts; the caller (../../compaction/user-words.ts)
// reads them from Durable entries. `withStandingRules` and `CUSTOM_TYPE` dropped: the block goes
// in the summary.
import { rulesSection } from "./rules";

/** Cap on the injected rules, in characters. The eval found 4k enough; most sessions use under 3k. */
export const DEFAULT_BUDGET_CHARS = 4000;

export const HEADER = [
  "Standing rules the user set earlier in this session, quoted verbatim.",
  "The messages they came from were compacted away, so they are not in the summary above.",
  "They still apply. When two conflict, the later one (lower in the list) wins.",
].join(" ");

export interface StandingRules {
  text: string;
  kept: number;
  found: number;
}

/**
 * Rules from the user messages the latest compaction summarized away. Rules in
 * messages compaction kept are already in context, so they are left out.
 * Undefined when no rules were found.
 */
export function standingRules(
  summarized: readonly string[],
  budgetChars = DEFAULT_BUDGET_CHARS,
): StandingRules | undefined {
  const section = rulesSection(summarized, budgetChars);
  if (section.kept === 0) return undefined;
  return {
    text: `${HEADER}${section.text}`,
    kept: section.kept,
    found: section.found,
  };
}
