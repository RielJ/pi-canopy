/** What Home shows about one folder before you open it: its git state and its Pi setup. */
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { FolderFacts } from "@pi-canopy/shared/projects/project";
import { runGit } from "@/lib/git/run-git";
import { type FsResult, isInside, realOrUndefined, resolvedRoots } from "./fs-browse";
import { isGitRepo } from "./project-repo";

type GitFacts = NonNullable<FolderFacts["git"]>;

const GUIDE_FILES = ["AGENTS.md", "CLAUDE.md"] as const;

/** Reads `git status --porcelain=v2 --branch`. */
export function parseStatus(
  text: string,
): Pick<GitFacts, "branch" | "ahead" | "behind" | "uncommitted"> {
  let branch: string | null = null;
  let ahead: number | null = null;
  let behind: number | null = null;
  let uncommitted = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("# branch.head ")) {
      const head = line.slice("# branch.head ".length);
      branch = head === "(detached)" ? null : head;
    } else if (line.startsWith("# branch.ab ")) {
      const counts = /\+(\d+) -(\d+)$/.exec(line);
      ahead = counts === null ? null : Number(counts[1]);
      behind = counts === null ? null : Number(counts[2]);
    } else if (line !== "" && !line.startsWith("#")) {
      uncommitted += 1;
    }
  }
  return { branch, ahead, behind, uncommitted };
}

/** `github.com/owner/repo` of a remote address: never its user name or token. */
export function remoteLabel(address: string): string {
  const withoutScheme = address.trim().replace(/^[a-z][a-z+.-]*:\/\//i, "");
  const isScp = withoutScheme === address.trim();
  const slash = withoutScheme.indexOf("/");
  const hostEnd = slash === -1 ? withoutScheme.length : slash;
  const at = withoutScheme.lastIndexOf("@", hostEnd);
  const rest = withoutScheme.slice(at + 1).replace(/\.git\/?$/, "");
  return isScp ? rest.replace(/^([^/:]+):/, "$1/") : rest;
}

async function gitFacts(path: string): Promise<GitFacts> {
  // The user's ignore file counts here, as in their own `git status`.
  const read = async (args: readonly string[]): Promise<string> => {
    const result = await runGit({ cwd: path, args, userConfig: true });
    return result.kind === "ok" ? result.stdout : "";
  };
  const [status, commit, remote, files] = await Promise.all([
    read(["status", "--porcelain=v2", "--branch"]),
    read(["log", "-1", "--format=%ct %s"]),
    read(["config", "--get", "remote.origin.url"]),
    read(["ls-files"]),
  ]);
  const last = /^(\d+) (.*)/.exec(commit);
  return {
    ...parseStatus(status),
    lastCommit: last === null ? null : { at: Number(last[1]) * 1000, subject: last[2] ?? "" },
    remote: remote.trim() === "" ? null : remoteLabel(remote),
    files: files.split("\n").filter((line) => line !== "").length,
  };
}

const isPresent = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );

const namesIn = (folder: string): Promise<string[]> => readdir(folder).catch(() => []);

/** Counted by file name: nothing of the folder is loaded or run. */
async function piSetup(path: string): Promise<FolderFacts["setup"]> {
  const [guides, skills, extensions] = await Promise.all([
    Promise.all(GUIDE_FILES.map((file) => isPresent(join(path, file)))),
    Promise.all(
      [join(path, ".agents", "skills"), join(path, ".pi", "skills")].map(async (folder) => {
        const names = await namesIn(folder);
        const found = await Promise.all(
          names.map((name) => isPresent(join(folder, name, "SKILL.md"))),
        );
        return names.filter((_, index) => found[index]);
      }),
    ),
    namesIn(join(path, ".pi", "extensions")).then(async (names) => {
      const folder = join(path, ".pi", "extensions");
      const found = await Promise.all(
        names.map(
          async (name) =>
            /\.[jt]s$/.test(name) ||
            (await isPresent(join(folder, name, "index.ts"))) ||
            (await isPresent(join(folder, name, "package.json"))),
        ),
      );
      return found.filter(Boolean).length;
    }),
  ]);
  return {
    guide: GUIDE_FILES.find((_, index) => guides[index]) ?? null,
    // The same skill is often linked in both folders.
    skills: new Set(skills.flat()).size,
    extensions,
  };
}

/** `projects` are the paths of the listed projects: they may be outside the browse roots. */
export async function folderFacts({
  roots,
  projects,
  path,
}: {
  roots: readonly string[];
  projects: readonly string[];
  path: string;
}): Promise<FsResult<FolderFacts>> {
  const target = await realOrUndefined(resolve(path));
  const real = await resolvedRoots(roots);
  if (
    target === undefined ||
    !(projects.includes(target) || real.some((root) => isInside(target, root)))
  ) {
    return { kind: "invalid", message: `${path} is outside the browse roots` };
  }
  const [git, setup] = await Promise.all([
    isGitRepo(target).then((isGit) => (isGit ? gitFacts(target) : null)),
    piSetup(target),
  ]);
  return {
    kind: "ok",
    value: { name: basename(target) || target, path: target, home: homedir(), git, setup },
  };
}
