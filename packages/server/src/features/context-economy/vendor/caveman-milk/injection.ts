// SPDX-License-Identifier: MIT
// Copyright (c) 2026 tomooshi. Based on caveman (MIT) by Julius Brussee. License text: ./LICENSE.
// source: @tomooshi/caveman-milk-pi@0.2.0 src/injection.ts, src/types.ts
// pi-canopy: kept the pure parts only. The skill text comes from ./skill.ts instead of a file
// read, and `sourceHash` is dropped (nothing in pi-canopy reads it).

export type CavemanMode =
  | "off"
  | "lite"
  | "full"
  | "ultra"
  | "wenyan-lite"
  | "wenyan"
  | "wenyan-ultra";

export const VALID_MODES: readonly CavemanMode[] = [
  "off",
  "lite",
  "full",
  "ultra",
  "wenyan-lite",
  "wenyan",
  "wenyan-ultra",
] as const;

const FRONTMATTER_REGEX = /^---[\s\S]*?---\s*/;
const TABLE_ROW_REGEX = /^\|\s*\*\*(\S+?)\*\*\s*\|/;
const EXAMPLE_LINE_REGEX = /^- (\S+?):\s/;

function canonicalModeLabel(mode: CavemanMode): string {
  return mode === "wenyan" ? "wenyan-full" : mode;
}

function filterSkillBody(body: string, activeLabel: string): string {
  const lines = body.split("\n");
  const kept = lines.filter((line) => {
    const tableMatch = line.match(TABLE_ROW_REGEX);
    if (tableMatch) {
      // Keep only the active mode's intensity row, drop others
      return tableMatch[1] === activeLabel;
    }
    const exampleMatch = line.match(EXAMPLE_LINE_REGEX);
    if (exampleMatch) {
      // Keep only the active mode's example lines
      return exampleMatch[1] === activeLabel;
    }
    // Everything else (prose, headings, code, blank lines) stays
    return true;
  });
  return kept.join("\n");
}

/** The injection text for `mode`, "" for "off". Pure: same input, same bytes. */
export function computeInjection(mode: CavemanMode, skillContent: string): string {
  if (mode === "off") return "";
  const activeLabel = canonicalModeLabel(mode);
  const body = skillContent.replace(FRONTMATTER_REGEX, "");
  const filtered = filterSkillBody(body, activeLabel);
  const header = `CAVEMAN MODE ACTIVE — level: ${activeLabel}\n\n`;
  return "\n\n" + header + filtered;
}
