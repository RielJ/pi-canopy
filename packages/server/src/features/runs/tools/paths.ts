/**
 * Repo-relative path handling for the discuss tools. The read tools never touch the filesystem
 * (they read git objects), so containment there is lexical. `run` also checks real paths, in
 * `run-tool.ts`, because it works in a checked-out worktree.
 */
import { posix, relative, isAbsolute, sep } from "node:path";

export type RepoPath =
  /** `""` is the repo root. */
  { readonly ok: true; readonly path: string } | { readonly ok: false; readonly reason: string };

/**
 * Normalize a model-supplied repo-relative path. Rejects absolute paths (POSIX, Windows drive,
 * UNC), backslashes, NUL, and any path that normalizes outside the repo. `"."`, `""`, and `"/"`-free
 * equivalents map to `""`.
 */
export function normalizeRepoPath(input: string): RepoPath {
  if (input.includes("\0")) return { ok: false, reason: "Path contains a NUL byte." };
  if (input.includes("\\")) return { ok: false, reason: "Use forward slashes in paths." };
  if (input.startsWith("/") || input.startsWith("~") || /^[A-Za-z]:/.test(input)) {
    return {
      ok: false,
      reason: `Absolute paths are not allowed: "${input}". Use a repo-relative path.`,
    };
  }
  const normalized = posix.normalize(input === "" ? "." : input).replace(/\/+$/, "");
  if (normalized === ".." || normalized.startsWith("../")) {
    return { ok: false, reason: `Path escapes the repository: "${input}".` };
  }
  return { ok: true, path: normalized === "." ? "" : normalized };
}

/** True when `child` is `root` or inside it. Both must be absolute and already real paths. */
export function isWithin(root: string, child: string): boolean {
  const rel = relative(root, child);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
}

/** Escape git glob metacharacters so a literal path can prefix a `:(glob)` pathspec. */
export function escapeGlob(path: string): string {
  return path.replace(/[*?[\]\\]/g, (c) => `\\${c}`);
}
