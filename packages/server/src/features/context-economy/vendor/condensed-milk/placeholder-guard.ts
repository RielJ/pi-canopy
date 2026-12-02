// SPDX-License-Identifier: MIT
// Copyright (c) 2026 tomooshi. License text: ./LICENSE.
// source: @tomooshi/condensed-milk-pi@1.14.0 filters/placeholder-guard.ts
// changes: dropped the configurable `PlaceholderTemplates` (canopy has one fixed placeholder shape);
//   the tool name in the placeholder may be any tool name (canopy labels a result with its own tool name,
//   upstream only bash|read|recall|arg); a value of a placeholder line plus one head line also matches
//   (canopy's result placeholder carries the first line of the result on a second line);
//   `blockReason` takes the recall tool's name and names the id.
/**
 * Placeholder guard (CM-ADR-007, 1.13.1). Pure: tool-call arguments in, the first offending argument out.
 *
 * Field finding (docs/research/2026-11-02-next-features.md §13): once 1.13.0
 * masked the model's own earlier tool-call arguments, the model three times
 * copied the pattern into a new call with an invented id. One `write`
 * succeeded and replaced a 13.1 KB document with the 61-byte placeholder.
 * A placeholder is never real content, so a call whose string argument IS one
 * (the whole value) is blocked before it runs. A value that only
 * contains a placeholder among other text (documentation, a grep pattern) is
 * allowed.
 */

/** The placeholder line: `[cm-masked <tool> #<id>] …`, one line. Upstream's global flag is absent on purpose. */
const PLACEHOLDER_LINE = /^\[cm-masked ([a-z][\w-]*)( #[0-9a-f]{10})?\][^\n]*$/;
/** arbitrary: argument objects nest at most 3 levels in pi's tools; 8 bounds
 *  the walk for any other shape (same bound as args-mask.ts). */
const DEPTH_MAX = 8;
/** arbitrary: string leaves checked per call; an edit with more replacements
 *  than this is not seen in 30 days of sessions. */
const LEAVES_MAX = 512;
/** A result placeholder is the placeholder line plus at most one head line. */
const PLACEHOLDER_LINES_MAX = 2;

export interface PlaceholderArgument {
  key: string;
  value: string;
}

/** Whether a whole string value is a placeholder. Leading and trailing whitespace is ignored. */
export function isPlaceholderValue(value: string): boolean {
  const lines = value.trim().split("\n");
  if (lines.length > PLACEHOLDER_LINES_MAX) return false;
  return PLACEHOLDER_LINE.test(lines[0] ?? "");
}

/** The first string argument (walk order) that is a whole-value placeholder, or null. */
export function findPlaceholderArgument(args: unknown): PlaceholderArgument | null {
  const stack: { value: unknown; key: string; depth: number }[] = [
    { value: args, key: "", depth: 0 },
  ];
  for (let seen = 0; stack.length > 0 && seen < LEAVES_MAX; seen++) {
    const item = stack.pop();
    if (item === undefined) break;
    const { value, key, depth } = item;
    if (typeof value === "string") {
      if (isPlaceholderValue(value)) return { key, value };
      continue;
    }
    if (value === null || typeof value !== "object" || depth >= DEPTH_MAX) continue;
    const entries: (readonly [string, unknown])[] = Array.isArray(value)
      ? value.map((v: unknown, i) => [`${key}[${i}]`, v] as const)
      : Object.entries(value).map(
          ([k, v]) => [key === "" ? k : `${key}.${k}`, v as unknown] as const,
        );
    // Reverse so the stack pops in walk order (first key first).
    for (const [k, v] of entries.reverse()) stack.push({ value: v, key: k, depth: depth + 1 });
  }
  return null;
}

/** The `#id` of a placeholder value, or undefined when it has none. */
function placeholderId(value: string): string | undefined {
  const match = /^\[cm-masked [a-z][\w-]* (#[0-9a-f]{10})\]/.exec(value.trim());
  return match?.[1];
}

/** The text the agent sees when a call is blocked. */
export function blockReason(input: { found: PlaceholderArgument; recallTool: string }): string {
  const { found, recallTool } = input;
  if (!found.key) throw new Error("blockReason: a finding needs its key path");
  const id = placeholderId(found.value);
  const recall =
    id === undefined
      ? `call ${recallTool} to list what was masked`
      : `call ${recallTool} with id ${id} to see the original first`;
  return (
    `Blocked: argument \`${found.key}\` is a masking placeholder, not real content. ` +
    "A placeholder only stands for text that is no longer shown; using it would replace real content with one line. " +
    `Write the full content yourself, or ${recall}.`
  );
}
