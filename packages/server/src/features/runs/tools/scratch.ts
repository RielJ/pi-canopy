/**
 * Scratch worktrees for discuss threads (spec §12.2): one detached `git worktree` per thread at
 * `<dataDir>/scratch/<rootId>/<threadId>`, created on the first `run` and removed when the thread
 * settles. `run` works here so tests and builds never touch the user's checkout.
 *
 * Create is idempotent and survives a restart: an existing, registered worktree is reused as is.
 *
 * Start-point policy: the worktree follows the commit the thread's read tools see. When `ensure`
 * is called with a different `commit` (a node merged into the feature branch, or the build branch
 * got a commit), the worktree is moved there: a forced detached checkout, then `git clean -fd`.
 * Edits and untracked files a run left behind are dropped; ignored files (node_modules, build
 * output) stay, so a move costs a checkout, not an install. `ensure` runs before each `run`
 * command, never during one, so nothing moves under a running command started by the same call.
 *
 * A new worktree gets its dependencies right after `git worktree add` (`scratch-deps.ts`). A move
 * installs again only when a lockfile changed between the two commits.
 */
import { mkdir, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { capture } from "./exec";
import { safeGitArgv } from "./git-safety";
import type { CommitSha } from "./git-tree";
import { dependencyNotice, LOCKFILES, prepareDependencies, type RunInstall } from "./scratch-deps";

export type ScratchTarget = {
  /** The root repo the worktree belongs to. */
  readonly repoPath: string;
  readonly rootId: string;
  readonly threadId: string;
  /** The commit the worktree must be at: the one the thread's read tools see. */
  readonly commit: CommitSha;
};

export type ScratchResult =
  | {
      readonly ok: true;
      readonly path: string;
      readonly created: boolean;
      /** For the model, when this call created or moved the worktree: what changed. */
      readonly notice?: string;
    }
  | { readonly ok: false; readonly reason: string };

export type ScratchWorktrees = {
  readonly pathFor: (target: Pick<ScratchTarget, "rootId" | "threadId">) => string;
  readonly ensure: (target: ScratchTarget, context: Context) => Promise<ScratchResult>;
  readonly remove: (
    target: Pick<ScratchTarget, "repoPath" | "rootId" | "threadId">,
    context: Context,
  ) => Promise<ScratchResult>;
};

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const GIT_TIMEOUT_MS = 120_000;

async function git(
  repoPath: string,
  [subcommand, ...args]: readonly [string, ...string[]],
  context: Context,
): Promise<{ ok: boolean; out: string }> {
  const result = await capture({
    argv: safeGitArgv(subcommand, args),
    cwd: repoPath,
    maxStdoutBytes: 4 * 1024 * 1024,
    timeoutMs: GIT_TIMEOUT_MS,
    context,
  });
  if (result.kind === "failed") return { ok: false, out: result.message };
  return {
    ok: result.exitCode === 0,
    out: result.exitCode === 0 ? result.stdout.toString("utf8") : result.stderr,
  };
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** Paths of the worktrees `repoPath` has registered, from `git worktree list --porcelain -z`. */
async function registeredWorktrees(repoPath: string, context: Context): Promise<Set<string>> {
  const listed = await git(repoPath, ["worktree", "list", "--porcelain", "-z"], context);
  const paths = new Set<string>();
  if (!listed.ok) return paths;
  for (const field of listed.out.split("\0")) {
    if (field.startsWith("worktree ")) paths.add(resolve(field.slice("worktree ".length)));
  }
  return paths;
}

export function createScratchWorktrees(input: {
  readonly dataDir: string;
  /** Replaces the real install command; tests use it to avoid a package manager. */
  readonly runInstall?: RunInstall;
}): ScratchWorktrees {
  const scratchRoot = resolve(input.dataDir, "scratch");
  /** In-flight `ensure` per worktree path, so concurrent first `run`s create it once. */
  const pending = new Map<string, Promise<ScratchResult>>();

  function pathFor(target: Pick<ScratchTarget, "rootId" | "threadId">): string {
    return join(scratchRoot, target.rootId, target.threadId);
  }

  function checkIds(target: Pick<ScratchTarget, "rootId" | "threadId">): string | undefined {
    if (!SAFE_SEGMENT.test(target.rootId))
      return `Invalid root id for a scratch path: "${target.rootId}".`;
    if (!SAFE_SEGMENT.test(target.threadId))
      return `Invalid thread id for a scratch path: "${target.threadId}".`;
    return undefined;
  }

  async function create(
    target: ScratchTarget,
    path: string,
    context: Context,
  ): Promise<ScratchResult> {
    const registered = await registeredWorktrees(target.repoPath, context);
    if (registered.has(path) && (await isDirectory(path))) return moveTo(target, path, context);
    // A registration without its directory, or a directory without a registration, is left over
    // from a crash or a manual delete: clear both and create it fresh.
    await git(target.repoPath, ["worktree", "prune"], context);
    if (await isDirectory(path)) await rm(path, { recursive: true, force: true });
    await mkdir(join(scratchRoot, target.rootId), { recursive: true });
    const added = await git(
      target.repoPath,
      ["worktree", "add", "--detach", "--quiet", path, target.commit],
      context,
    );
    if (!added.ok) return { ok: false, reason: `git worktree add failed: ${added.out.trim()}` };
    const notice = dependencyNotice(await dependencies(target, path, context));
    return { ok: true, path, created: true, ...(notice === undefined ? {} : { notice }) };
  }

  async function dependencies(
    target: ScratchTarget,
    path: string,
    context: Context,
  ): ReturnType<typeof prepareDependencies> {
    return prepareDependencies({
      checkout: target.repoPath,
      worktree: path,
      context,
      ...(input.runInstall === undefined ? {} : { run: input.runInstall }),
    });
  }

  /** Brings a reused worktree to `target.commit`; see the start-point policy above. */
  async function moveTo(
    target: ScratchTarget,
    path: string,
    context: Context,
  ): Promise<ScratchResult> {
    const head = await git(path, ["rev-parse", "HEAD"], context);
    const from = head.out.trim();
    if (head.ok && from === target.commit) return { ok: true, path, created: false };
    const checkedOut = await git(path, ["checkout", "--detach", "--force", target.commit], context);
    if (!checkedOut.ok)
      return { ok: false, reason: `moving the scratch worktree failed: ${checkedOut.out.trim()}` };
    // `-e node_modules`: `scratch-deps` may have linked node_modules in, and git sees a symlink as
    // a file, so a directory-only `node_modules/` ignore pattern does not protect it from clean.
    const cleaned = await git(path, ["clean", "-fd", "-e", "node_modules"], context);
    if (!cleaned.ok)
      return { ok: false, reason: `cleaning the scratch worktree failed: ${cleaned.out.trim()}` };
    const lead = `scratch worktree moved to ${target.commit.slice(0, 7)}`;
    // An unreadable old HEAD counts as a lockfile change: reinstalling is the safe side.
    const changed = head.ok
      ? await git(path, ["diff", "--name-only", from, target.commit, "--", ...LOCKFILES], context)
      : { ok: false, out: "" };
    if (changed.ok && changed.out.trim() === "")
      return { ok: true, path, created: false, notice: `[${lead}]` };
    const notice =
      dependencyNotice(await dependencies(target, path, context), `${lead}, lockfile changed`) ??
      `[${lead}]`;
    return { ok: true, path, created: false, notice };
  }

  async function ensure(target: ScratchTarget, context: Context): Promise<ScratchResult> {
    const invalid = checkIds(target);
    if (invalid !== undefined) return { ok: false, reason: invalid };
    const path = pathFor(target);
    const inFlight = pending.get(path);
    if (inFlight !== undefined) return inFlight;
    const created = create(target, path, context).finally(() => pending.delete(path));
    pending.set(path, created);
    return created;
  }

  async function remove(
    target: Pick<ScratchTarget, "repoPath" | "rootId" | "threadId">,
    context: Context,
  ): Promise<ScratchResult> {
    const invalid = checkIds(target);
    if (invalid !== undefined) return { ok: false, reason: invalid };
    const path = pathFor(target);
    await pending.get(path)?.catch(() => undefined);
    const registered = await registeredWorktrees(target.repoPath, context);
    if (registered.has(path)) {
      const removed = await git(target.repoPath, ["worktree", "remove", "--force", path], context);
      if (!removed.ok)
        return { ok: false, reason: `git worktree remove failed: ${removed.out.trim()}` };
    }
    // Cleanup must finish even if the caller's request was cancelled.
    await rm(path, { recursive: true, force: true });
    await git(target.repoPath, ["worktree", "prune"], BACKGROUND_CONTEXT);
    return { ok: true, path, created: false };
  }

  return { pathFor, ensure, remove };
}
