import { outsideOwns } from "@pi-canopy/shared/journal/finish";
import { parsePatch, type StructuredPatchHunk } from "diff";

export type FileChange = "added" | "modified" | "deleted" | "renamed";

/** One file of a thread's diff against its start point (SP-14, SP-21). */
export type DiffFile = {
  /** Repo-relative; the new path of a renamed file, the old path of a deleted one. */
  readonly path: string;
  /** The path before a rename. */
  readonly oldPath?: string;
  readonly change: FileChange;
  readonly binary: boolean;
  readonly added: number;
  readonly removed: number;
  readonly hunks: readonly StructuredPatchHunk[];
  /** The path is not under any of the plan node's `owns` paths (`outsideOwns`). */
  readonly outsideOwns: boolean;
};

/** `a/src/x.ts` → `src/x.ts`; `/dev/null` → undefined. */
function stripPrefix(name: string | undefined): string | undefined {
  if (name === undefined || name === "/dev/null") return undefined;
  return name.replace(/^[ab]\//, "");
}

function changeOf(patch: {
  isCreate?: boolean;
  isDelete?: boolean;
  isRename?: boolean;
}): FileChange {
  if (patch.isCreate === true) return "added";
  if (patch.isDelete === true) return "deleted";
  if (patch.isRename === true) return "renamed";
  return "modified";
}

/**
 * Pure: the files of a `git diff` patch, sorted by path. `owns` marks files outside the plan
 * node's owned paths; undefined or empty marks none.
 */
export function parseDiff(patch: string, owns: readonly string[] | null | undefined): DiffFile[] {
  if (patch.trim() === "") return [];
  const files = parsePatch(patch).flatMap((each): DiffFile[] => {
    const oldName = stripPrefix(each.oldFileName);
    const newName = stripPrefix(each.newFileName);
    const path = newName ?? oldName;
    if (path === undefined) return [];
    let added = 0;
    let removed = 0;
    for (const hunk of each.hunks) {
      for (const line of hunk.lines) {
        if (line.startsWith("+")) added += 1;
        else if (line.startsWith("-")) removed += 1;
      }
    }
    const change = changeOf(each);
    return [
      {
        path,
        ...(change === "renamed" && oldName !== undefined ? { oldPath: oldName } : {}),
        change,
        binary: each.isBinary === true,
        added,
        removed,
        hunks: each.hunks,
        outsideOwns: false,
      },
    ];
  });
  const outside =
    owns === null || owns === undefined || owns.length === 0
      ? new Set<string>()
      : new Set(
          outsideOwns(
            files.map((file) => file.path),
            owns,
          ),
        );
  return files
    .map((file) => (outside.has(file.path) ? { ...file, outsideOwns: true } : file))
    .toSorted((a, b) => a.path.localeCompare(b.path));
}

export type FileTreeNode =
  | {
      readonly kind: "folder";
      /** One or more segments: a folder whose only child is a folder merges into it. */
      readonly name: string;
      /** The folder's full path, a stable key. */
      readonly path: string;
      readonly children: readonly FileTreeNode[];
    }
  | { readonly kind: "file"; readonly name: string; readonly file: DiffFile };

type Folder = { folders: Map<string, Folder>; files: DiffFile[] };

function toNodes(folder: Folder, prefix: string): FileTreeNode[] {
  const folders = [...folder.folders]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([segment, child]): FileTreeNode => {
      let name = segment;
      let node = child;
      // Merge a chain of single-folder folders into one row: `src/features/trip-editor`.
      while (node.files.length === 0 && node.folders.size === 1) {
        const only = node.folders.entries().next().value;
        if (only === undefined) break;
        name = `${name}/${only[0]}`;
        node = only[1];
      }
      const path = prefix === "" ? name : `${prefix}/${name}`;
      return { kind: "folder", name, path, children: toNodes(node, path) };
    });
  const files = folder.files
    .toSorted((a, b) => a.path.localeCompare(b.path))
    .map((file): FileTreeNode => ({ kind: "file", name: file.path.split("/").at(-1) ?? "", file }));
  return [...folders, ...files];
}

/** Pure: the folder tree of `files`, folders first, each level sorted by name (SP-14). */
export function fileTree(files: readonly DiffFile[]): FileTreeNode[] {
  const root: Folder = { folders: new Map(), files: [] };
  for (const file of files) {
    const segments = file.path.split("/");
    let folder = root;
    for (const segment of segments.slice(0, -1)) {
      let next = folder.folders.get(segment);
      if (next === undefined) {
        next = { folders: new Map(), files: [] };
        folder.folders.set(segment, next);
      }
      folder = next;
    }
    folder.files.push(file);
  }
  return toNodes(root, "");
}

/** One line of a hunk as the diff view shows it (SP-19). */
export type DiffRow =
  | {
      readonly kind: "context";
      readonly oldLine: number;
      readonly newLine: number;
      readonly text: string;
    }
  | { readonly kind: "added"; readonly newLine: number; readonly text: string }
  | { readonly kind: "removed"; readonly oldLine: number; readonly text: string };

/**
 * Pure: a hunk's lines with their old and new line numbers. Drops the "\ No newline at end of
 * file" markers, which are not lines of either file.
 */
export function hunkRows(hunk: StructuredPatchHunk): DiffRow[] {
  let oldLine = hunk.oldStart;
  let newLine = hunk.newStart;
  const rows: DiffRow[] = [];
  for (const line of hunk.lines) {
    const text = line.slice(1);
    if (line.startsWith("+")) {
      rows.push({ kind: "added", newLine, text });
      newLine += 1;
    } else if (line.startsWith("-")) {
      rows.push({ kind: "removed", oldLine, text });
      oldLine += 1;
    } else if (line.startsWith(" ")) {
      rows.push({ kind: "context", oldLine, newLine, text });
      oldLine += 1;
      newLine += 1;
    }
  }
  return rows;
}

/** Pure: the new file's line numbers that the diff added or changed, for the full-file view. */
export function changedLines(file: DiffFile): ReadonlySet<number> {
  const lines = new Set<number>();
  for (const hunk of file.hunks) {
    for (const row of hunkRows(hunk)) if (row.kind === "added") lines.add(row.newLine);
  }
  return lines;
}
