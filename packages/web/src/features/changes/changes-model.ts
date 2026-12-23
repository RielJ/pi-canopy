import type {
  ChangesQuery,
  ChangesTurn,
  DiffHunk,
  FileChange,
  TreeChangesNode,
} from "@pi-canopy/shared/changes/changes";

export type LineCounts = { readonly added: number; readonly removed: number };

/** Pure: the added and removed lines of some files together. */
export function countLines(files: readonly FileChange[]): LineCounts {
  let added = 0;
  let removed = 0;
  for (const file of files) {
    for (const hunk of file.hunks) {
      for (const line of hunk.lines) {
        if (line.kind === "add") added += 1;
        else if (line.kind === "remove") removed += 1;
      }
    }
  }
  return { added, removed };
}

/** A diff line with its number on each side it exists on. */
export type NumberedLine =
  | {
      readonly kind: "context";
      readonly oldLine: number;
      readonly newLine: number;
      readonly text: string;
    }
  | { readonly kind: "add"; readonly newLine: number; readonly text: string }
  | { readonly kind: "remove"; readonly oldLine: number; readonly text: string };

/** Pure: a hunk's lines, numbered from where each side starts. */
export function numberedLines(hunk: DiffHunk): NumberedLine[] {
  let oldLine = hunk.oldStart;
  let newLine = hunk.newStart;
  return hunk.lines.map(({ kind, text }): NumberedLine => {
    if (kind === "add") return { kind, newLine: newLine++, text };
    if (kind === "remove") return { kind, oldLine: oldLine++, text };
    return { kind, oldLine: oldLine++, newLine: newLine++, text };
  });
}

/** One row of the side-by-side diff; a side is null where the other has more lines. */
export type SplitRow = {
  readonly old: Extract<NumberedLine, { oldLine: number }> | null;
  readonly new: Extract<NumberedLine, { newLine: number }> | null;
};

/** Pure: the lines side by side, each run of removed lines next to the added lines that follow it. */
export function splitRows(lines: readonly NumberedLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let removed: Extract<NumberedLine, { kind: "remove" }>[] = [];
  let added: Extract<NumberedLine, { kind: "add" }>[] = [];
  const flush = () => {
    for (let index = 0; index < Math.max(removed.length, added.length); index += 1) {
      rows.push({ old: removed[index] ?? null, new: added[index] ?? null });
    }
    removed = [];
    added = [];
  };
  for (const line of lines) {
    if (line.kind === "context") {
      flush();
      rows.push({ old: line, new: line });
    } else if (line.kind === "add") {
      added.push(line);
    } else {
      // A removal after additions starts a new change.
      if (added.length > 0) flush();
      removed.push(line);
    }
  }
  flush();
  return rows;
}

/** `@@ -24,9 +26,17 @@`, as git writes it. */
export function hunkHeader(hunk: DiffHunk): string {
  const oldCount = hunk.lines.filter(({ kind }) => kind !== "add").length;
  const newCount = hunk.lines.filter(({ kind }) => kind !== "remove").length;
  return `@@ -${hunk.oldStart},${oldCount} +${hunk.newStart},${newCount} @@`;
}

export type FolderFiles = { readonly folder: string; readonly files: readonly FileChange[] };

/** `src/a.ts` → `src` and `a.ts`; a file at the top has the folder `""`. */
export function splitPath(path: string): { folder: string; name: string } {
  const slash = path.lastIndexOf("/");
  return { folder: path.slice(0, Math.max(slash, 0)), name: path.slice(slash + 1) };
}

/** Pure: files under their folder, folders and files in path order. */
export function filesByFolder(files: readonly FileChange[]): FolderFiles[] {
  const folders = new Map<string, FileChange[]>();
  for (const file of files) {
    const { folder } = splitPath(file.path);
    const inFolder = folders.get(folder);
    if (inFolder === undefined) folders.set(folder, [file]);
    else inFolder.push(file);
  }
  return [...folders]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([folder, inFolder]) => ({
      folder,
      files: inFolder.toSorted((a, b) => a.path.localeCompare(b.path)),
    }));
}

/** Pure: the files in the order `filesByFolder` lists them, so stepping follows the list. */
export function filesInListOrder(files: readonly FileChange[]): FileChange[] {
  return filesByFolder(files).flatMap((group) => group.files);
}

/** Pure: what the view says about turns whose snapshots are incomplete; undefined when all are. */
export function recordingNote({
  turns,
  narrowedTo,
}: {
  turns: readonly ChangesTurn[];
  narrowedTo: number | undefined;
}): string | undefined {
  const shown = turns.filter(({ turn }) => narrowedTo === undefined || turn === narrowedTo);
  const notes = (
    [
      ["partly", "recorded late, so its first edits may be missing"],
      ["not", "not recorded, so files show only as they ended"],
    ] as const
  ).flatMap(([recorded, meaning]) => {
    const numbers = shown.filter((each) => each.recorded === recorded).map(({ turn }) => turn);
    if (numbers.length === 0) return [];
    return numbers.length === 1
      ? [`Turn ${numbers.join()} was ${meaning}.`]
      : [`Turns ${numbers.join(", ")} were ${meaning.replace("its", "their")}.`];
  });
  return notes.length === 0 ? undefined : notes.join(" ");
}

/** Pure: the scope as the select's value, and back. */
export function scopeValue({ turn, commit }: ChangesQuery): string {
  if (turn !== undefined) return `turn:${turn}`;
  return commit === undefined ? "all" : `commit:${commit}`;
}

export function scopeOfValue(value: string): ChangesQuery {
  if (value.startsWith("turn:")) return { turn: Number(value.slice("turn:".length)) };
  if (value.startsWith("commit:")) return { commit: value.slice("commit:".length) };
  return {};
}

/** Pure: every turn number that at least one node has, for the scope of all nodes together. */
export function turnsOfAll(nodes: readonly TreeChangesNode[]): number[] {
  const turns = new Set(nodes.flatMap((node) => node.turns.map(({ turn }) => turn)));
  return [...turns].toSorted((a, b) => a - b);
}

/** Pure: the node before or after `current` (undefined: all nodes), going around at the ends. */
export function stepNode({
  ids,
  current,
  step,
}: {
  ids: readonly string[];
  current: string | undefined;
  step: 1 | -1;
}): string | undefined {
  const stops = [undefined, ...ids];
  const at = Math.max(stops.indexOf(current), 0);
  return stops[(at + step + stops.length) % stops.length];
}
