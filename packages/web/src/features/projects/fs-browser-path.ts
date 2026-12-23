import type { FsEntry } from "@pi-canopy/shared/projects/project";
import fuzzysort from "fuzzysort";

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
  /** A name, not a path: search every folder under the roots. */
  | { kind: "search"; text: string }
  /** Nothing typed, or a path above the browse roots: offer the roots that match. */
  | { kind: "roots"; filter: string }
  /** A path inside a root: list `dir` and keep the children whose name matches `name`. */
  | { kind: "dir"; dir: string; name: string };

/**
 * Split the path field into the folder to list and the name typed so far. `/a/b/` lists `/a/b`;
 * `/a/b` lists `/a` filtered by `b`. A folder outside every root is never requested. Anything that
 * is not an absolute path is searched for; a leading `~/` is dropped.
 */
export function suggestionSource(query: string, roots: readonly string[]): SuggestionSource {
  if (!query.startsWith("/")) {
    const text = query.trim().replace(/^~\/?/, "");
    return text === "" ? { kind: "roots", filter: "" } : { kind: "search", text };
  }
  const typedDir = query.endsWith("/");
  const dir = typedDir ? trimSlash(query) : parentOf(query);
  const name = typedDir ? "" : query.slice(query.lastIndexOf("/") + 1);
  if (roots.some((root) => isUnder(dir, root))) return { kind: "dir", dir, name };
  return { kind: "roots", filter: query };
}

/**
 * The entries to show for `source`. In a folder, names match fuzzily, best first. Roots match on the
 * start of their path. The server already ranked search results.
 */
export function filterEntries(
  entries: readonly FsEntry[],
  source: SuggestionSource,
): readonly FsEntry[] {
  if (source.kind === "roots") {
    const filter = source.filter.toLowerCase();
    return entries.filter((entry) => entry.path.toLowerCase().startsWith(filter));
  }
  if (source.kind === "search" || source.name === "") return entries;
  return fuzzysort
    .go(source.name, entries, { key: "name", limit: 0, threshold: 0.2 })
    .map((match) => match.obj);
}

/** The folder above `path` from its browse root down, to tell same-named search results apart. */
export function folderAbove(path: string, roots: readonly string[]): string {
  const parent = parentOf(path);
  const root = roots.find((candidate) => isUnder(parent, candidate));
  if (root === undefined || root === "/") return parent;
  return parent === root ? "" : parent.slice(root.length + 1);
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
