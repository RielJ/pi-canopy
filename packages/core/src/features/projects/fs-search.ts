/**
 * Folder search for Home and Add project: every folder under the browse roots, ranked by a fuzzy match on its
 * name or path. It walks the disk on each search instead of keeping an index: a home folder with
 * 110 repos takes about 11 ms, because the walk never looks inside a git repo.
 */
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, relative } from "node:path";
import type { FsEntry } from "@pi-canopy/shared/projects/project";
import type {
  RecentReposResponse,
  SearchFsResponse,
} from "@pi-canopy/shared/projects/project-requests";
import fuzzysort from "fuzzysort";
import { resolvedRoots } from "./fs-browse";

const MAX_DEPTH = 6;
const MAX_FOLDERS = 20_000;
const MAX_RESULTS = 30;
/** Skipped letters (`picnpy` for `pi-canopy`) score from 0.24, plain-folder weight included. */
const MIN_SCORE = 0.2;
/** A plain folder ranks under a repo that matches about as well: only a repo can be added. */
const PLAIN_FOLDER_WEIGHT = 0.8;

/**
 * Not searched directly under the home folder. macOS asks for permission the first time a program
 * reads most of these, and a search must not raise a dialog. Browsing into them still works, and so
 * does naming one as a browse root.
 */
const SKIPPED_IN_HOME = new Set([
  "Applications",
  "Desktop",
  "Documents",
  "Downloads",
  "Library",
  "Movies",
  "Music",
  "Pictures",
  "Public",
]);

interface Candidate extends FsEntry {
  /** The path below its browse root, so the folders above the root never match. */
  readonly below: string;
}

async function foldersUnder(root: string, home: string): Promise<Candidate[]> {
  const found: Candidate[] = [];
  let level = [root];
  for (let depth = 0; depth <= MAX_DEPTH && level.length > 0; depth++) {
    const children = await Promise.all(
      level.map(async (folder) => {
        const dirents = await readdir(folder, { withFileTypes: true }).catch(() => undefined);
        if (dirents === undefined) return [];
        const isGit = dirents.some((dirent) => dirent.name === ".git");
        const name = basename(folder) || folder;
        // A root is where the search starts, not a result, unless it is itself a repo to add.
        if (folder !== root || isGit) {
          found.push({ name, path: folder, isGit, below: relative(root, folder) || name });
        }
        if (isGit && folder !== root) return [];
        // `isDirectory` is false for a symlink, so the walk cannot leave the root or loop.
        return dirents
          .filter(
            (dirent) =>
              dirent.isDirectory() &&
              !dirent.name.startsWith(".") &&
              dirent.name !== "node_modules" &&
              !(folder === home && SKIPPED_IN_HOME.has(dirent.name)),
          )
          .map((dirent) => join(folder, dirent.name));
      }),
    );
    level = children.flat().slice(0, Math.max(0, MAX_FOLDERS - found.length));
  }
  return found;
}

async function allFolders(roots: readonly string[], home: string): Promise<Candidate[]> {
  const real = await resolvedRoots(roots);
  const walked = await Promise.all(real.map((root) => foldersUnder(root, home)));
  // One browse root can be inside another.
  return [...new Map(walked.flat().map((folder) => [folder.path, folder])).values()];
}

const MAX_RECENT = 12;

/** Git repos under the browse roots, the one with the newest commit or checkout first. */
export async function recentRepos({
  roots,
  home = homedir(),
}: {
  roots: readonly string[];
  home?: string;
}): Promise<RecentReposResponse> {
  const repos = (await allFolders(roots, home)).filter((folder) => folder.isGit);
  const dated = await Promise.all(
    repos.map(async ({ name, path }) => {
      // Git appends to this file each time HEAD moves. A worktree's `.git` is a file, so it has none
      // here and is left out: it is a copy of a repo that is listed already.
      const log = await stat(join(path, ".git", "logs", "HEAD")).catch(() => undefined);
      return log === undefined ? undefined : { name, path, isGit: true, changedAt: log.mtimeMs };
    }),
  );
  return {
    entries: dated
      .filter((entry) => entry !== undefined)
      .toSorted((a, b) => b.changedAt - a.changedAt)
      .slice(0, MAX_RECENT),
  };
}

export async function searchFs({
  roots,
  text,
  home = homedir(),
}: {
  roots: readonly string[];
  text: string;
  home?: string;
}): Promise<SearchFsResponse> {
  const matches = fuzzysort.go(text, await allFolders(roots, home), {
    keys: ["name", "below"],
    limit: MAX_RESULTS,
    threshold: MIN_SCORE,
    scoreFn: (match) => match.score * (match.obj.isGit ? 1 : PLAIN_FOLDER_WEIGHT),
  });
  return { entries: matches.map(({ obj: { name, path, isGit } }) => ({ name, path, isGit })) };
}
