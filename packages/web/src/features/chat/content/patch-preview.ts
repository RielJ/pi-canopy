/**
 * The few lines an edit shows under its closed row: the start of its first change, numbered, so a
 * reader sees what changed without opening the full diff.
 */

export type PreviewLine = {
  readonly kind: "context" | "add" | "remove";
  /** The line's number in the file: the old file's for a removed line, the new file's otherwise. */
  readonly number: number;
  readonly text: string;
};

export type PatchPreview = {
  readonly lines: readonly PreviewLine[];
  /** Diff lines the preview leaves out, across every hunk; the full diff shows them. */
  readonly hidden: number;
};

export type Hunk = readonly PreviewLine[];

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** The body lines of each hunk in a unified patch, numbered. File headers and `\` markers drop. */
export function patchHunks(patch: string): Hunk[] {
  const hunks: PreviewLine[][] = [];
  let current: PreviewLine[] | undefined;
  let oldLine = 0;
  let newLine = 0;
  for (const line of patch.split("\n")) {
    const header = HUNK_HEADER.exec(line);
    if (header !== null) {
      current = [];
      hunks.push(current);
      oldLine = Number(header[1]);
      newLine = Number(header[2]);
      continue;
    }
    if (current === undefined) continue;
    const sign = line[0];
    const text = line.slice(1);
    if (sign === "+") {
      current.push({ kind: "add", number: newLine, text });
      newLine++;
    } else if (sign === "-") {
      current.push({ kind: "remove", number: oldLine, text });
      oldLine++;
    } else if (sign === " ") {
      current.push({ kind: "context", number: newLine, text });
      oldLine++;
      newLine++;
    }
  }
  return hunks;
}

/**
 * Up to `max` lines from the first hunk, starting one line of context before its first change.
 * Undefined when the patch changes nothing.
 */
export function patchPreview(patch: string, max = 5): PatchPreview | undefined {
  const hunks = patchHunks(patch);
  const first = hunks[0];
  if (first === undefined) return undefined;
  const firstChange = first.findIndex((line) => line.kind !== "context");
  if (firstChange === -1) return undefined;
  const start = Math.max(0, firstChange - 1);
  const lines = first.slice(start, start + max);
  const total = hunks.reduce((sum, hunk) => sum + hunk.length, 0);
  return { lines, hidden: total - lines.length };
}
