/**
 * The files a suffix match may pick from (W10.7): `git ls-files --cached --others
 * --exclude-standard`, so tracked and untracked files count and ignored ones do not. Runs through
 * the build feature's git runner (argv, no shell, scrubbed env, no hooks or fsmonitor).
 *
 * Listings are cached per directory and HEAD for a few seconds: clicking several links in one reply
 * lists the repo once, a commit gets a fresh listing at once, and an untracked file shows up after
 * at most `ttlMs`.
 */
import { runGit } from "@/features/build";

/** How long a listing is reused for the same directory and HEAD. */
export const FILE_LIST_TTL_MS = 5_000;

export type FileLister = {
  /** Repo-relative paths under `dir`, sorted; empty when `dir` is not in a git repo. */
  list(dir: string): Promise<readonly string[]>;
};

type CachedList = { readonly head: string; readonly at: number; readonly files: Promise<string[]> };

export function createFileLister({
  ttlMs = FILE_LIST_TTL_MS,
  now = Date.now,
}: { ttlMs?: number; now?: () => number } = {}): FileLister {
  const cache = new Map<string, CachedList>();

  async function headOf(dir: string): Promise<string> {
    const result = await runGit({ cwd: dir, args: ["rev-parse", "--verify", "--quiet", "HEAD"] });
    // A repo with no commits yet has no HEAD; its listing is still cached by time.
    return result.kind === "ok" ? result.stdout.trim() : "";
  }

  async function listFiles(dir: string): Promise<string[]> {
    const result = await runGit({
      cwd: dir,
      args: ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    });
    if (result.kind !== "ok") return [];
    // Unmerged paths are listed once per stage.
    return [...new Set(result.stdout.split("\0").filter((path) => path !== ""))].sort();
  }

  return {
    async list(dir) {
      const head = await headOf(dir);
      const at = now();
      const hit = cache.get(dir);
      if (hit !== undefined && hit.head === head && at - hit.at <= ttlMs) return hit.files;
      const files = listFiles(dir);
      cache.set(dir, { head, at, files });
      return files;
    },
  };
}
