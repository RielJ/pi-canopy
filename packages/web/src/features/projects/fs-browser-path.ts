import type { FsEntry } from "@pi-canopy/shared/contract/projects/project";

/** `path` without a trailing slash; `/` stays `/`. */
export function trimSlash(path: string): string {
  return path.length > 1 && path.endsWith("/") ? path.replace(/\/+$/, "") || "/" : path;
}

export function parentOf(path: string): string {
  const index = path.lastIndexOf("/");
  return index <= 0 ? "/" : path.slice(0, index);
}

export function isUnder(path: string, root: string): boolean {
  return path === root || path.startsWith(root === "/" ? "/" : `${root}/`);
}

/** Where the typed path's suggestions come from. */
export type SuggestionSource =
  /** Nothing typed, or a path above the browse roots: offer the roots that match. */
  | { kind: "roots"; filter: string }
  /** A path inside a root: list `dir` and keep the children whose name starts with `prefix`. */
  | { kind: "dir"; dir: string; prefix: string };

/**
 * Split the path field into the folder to list and the name typed so far. `/a/b/` lists `/a/b`;
 * `/a/b` lists `/a` filtered by `b`. A folder outside every root is never requested.
 */
export function suggestionSource(query: string, roots: readonly string[]): SuggestionSource {
  if (!query.startsWith("/")) return { kind: "roots", filter: query };
  const typedDir = query.endsWith("/");
  const dir = typedDir ? trimSlash(query) : parentOf(query);
  const prefix = typedDir ? "" : query.slice(query.lastIndexOf("/") + 1);
  if (roots.some((root) => isUnder(dir, root))) return { kind: "dir", dir, prefix };
  return { kind: "roots", filter: query };
}

/** The entries whose name starts with `prefix`, ignoring case; roots match on the whole path. */
export function filterEntries(
  entries: readonly FsEntry[],
  source: SuggestionSource,
): readonly FsEntry[] {
  if (source.kind === "roots") {
    const filter = source.filter.toLowerCase();
    return entries.filter((entry) => entry.path.toLowerCase().startsWith(filter));
  }
  const prefix = source.prefix.toLowerCase();
  if (prefix === "") return entries;
  return entries.filter((entry) => entry.name.toLowerCase().startsWith(prefix));
}

/** What the typed path names, which decides the dialog's action (F1 step 2). */
export type PathStatus =
  | "none"
  | "loading"
  /** A git repo: Add. */
  | "git"
  /** A folder with subfolders and no repo: pick a repo inside it. */
  | "folder"
  /** An empty folder: git init. */
  | "empty"
  /** Not there yet, inside an existing folder: create it and git init. */
  | "missing"
  /** Outside the browse roots, or its parent can't be listed: let the server decide. */
  | "unknown";

export function pathStatus(input: {
  path: string | null;
  /** The listing of the folder above `path` (or the roots); undefined while loading. */
  siblings: readonly FsEntry[] | undefined;
  siblingsFailed: boolean;
  /** The listing of `path` itself; undefined while loading or when not requested. */
  children: readonly FsEntry[] | undefined;
}): PathStatus {
  const { path, siblings, siblingsFailed, children } = input;
  if (path === null) return "none";
  if (siblingsFailed) return "unknown";
  if (siblings === undefined) return "loading";
  const entry = siblings.find((sibling) => sibling.path === path);
  if (entry === undefined) return "missing";
  if (entry.isGit) return "git";
  if (children === undefined) return "loading";
  return children.length === 0 ? "empty" : "folder";
}
