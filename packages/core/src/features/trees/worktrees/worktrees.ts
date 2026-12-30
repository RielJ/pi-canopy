/**
 * Creates the folder a node works in (CP6c). Every folder gets a record in `canopy.sqlite` first
 * thing, so cleanup knows core made it (CL-3):
 *
 * - `scratch`: a detached worktree at the tree's base commit, `<dataDir>/scratch/<root>/<thread>`.
 * - `edit` and `build`: a worktree on its own branch, `<dataDir>/worktrees/<root>/<slug>-<id6>` on
 *   `pi-canopy/<slug>-<id6>`, cut from `base` (default: the tree's base branch). The branches of
 *   the node's done dependencies that `base` lacks are merged in first.
 *
 * A new folder is made ready the way its project says (`prepare-worktree.ts`) before `ensure` ends.
 *
 * `ensure` is idempotent: a second call returns the same folder, and a node whose worktree was
 * removed gets it back on the branch it kept (CL-6).
 */
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import type { WorktreeSetup } from "@pi-canopy/shared/project-setup/project-setup";
import type { Repo } from "@pi-canopy/shared/threads/thread-fields";
import type { Logger } from "pino";
import { runGit } from "@/lib/git/run-git";
import { mergeBranches } from "../landing/landing-git";
import { idAndTitle } from "../messages/node-texts";
import { continuedBy, type ThreadRecord, type ThreadRecords } from "../records/thread-records";
import { prepareWorktree } from "./prepare-worktree";
import { makeDeletable } from "./work-folder-files";
import { addWorktree, canonicalPath, commitOf } from "./worktree-git";
import type { WorktreeKind, WorktreeRecord, WorktreeRecords } from "./worktree-records";

/** Every branch core creates starts with this; core never deletes or pushes any other. */
export const BRANCH_PREFIX = "pi-canopy/";

/** On record while the setup runs. Still there after the server stopped: the setup runs again. */
const SETUP_UNFINISHED =
  "Canopy stopped before it had copied the files and run the install command.";

const MAX_SLUG_LENGTH = 40;
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Lowercase ASCII letters, digits and single dashes; `thread` when nothing is left. */
export function threadSlug(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/^-+|-+$/g, "");
  return slug === "" ? "thread" : slug;
}

/** Six hex characters of the thread id's hash. */
export function shortThreadId(threadId: string): string {
  return createHash("sha256").update(threadId).digest("hex").slice(0, 6);
}

export type EnsureWorktreeResult =
  | {
      readonly kind: "ready";
      readonly path: string;
      readonly branch: string | null;
      /** This call added the folder; `false` when it was already there. */
      readonly created: boolean;
      readonly record: WorktreeRecord;
    }
  | { readonly kind: "failed"; readonly message: string };

/** What `ensure` reads from the records, for a thread whose records are not written yet. */
export type NewThreadContext = {
  readonly treeId: TreeId;
  readonly title: string;
  readonly repo: Repo;
};

export interface Worktrees {
  ensure(input: {
    readonly threadId: ThreadId;
    readonly kind: WorktreeKind;
    /** The branch `edit` and `build` start from. Default: the tree's base branch. */
    readonly base?: string | undefined;
    /** A new head gets its folder before its session starts, so before its records exist. */
    readonly context?: NewThreadContext | undefined;
  }): Promise<EnsureWorktreeResult>;
  /** What is on record of the node's worktree, also after it was removed. */
  recordOf(args: {
    readonly threadId: ThreadId;
    readonly kind: WorktreeKind;
  }): WorktreeRecord | undefined;
  /**
   * A folder of its own at `commit`, made ready like a node's, to run the project's checks on that
   * commit alone. Undefined when it could not be made ready: a check that fails there says nothing.
   * Not on record: the caller removes it.
   */
  checkOut(input: {
    /** The node whose work is checked. One folder at a time per node. */
    readonly threadId: ThreadId;
    readonly commit: string;
    readonly signal: AbortSignal;
  }): Promise<{ readonly path: string; remove(): Promise<void> } | undefined>;
  /** What went wrong when the worktree at `path` was made ready; null when nothing did. */
  setupProblemAt(path: string): string | null;
  /** Notes that canopy changed the folder, so a later check does not take it for a person (CL-4). */
  touch(threadId: ThreadId): void;
  /** An edit worktree's edits landed (CL-2). */
  markLanded(threadId: ThreadId): void;
}

export function createWorktrees({
  records,
  worktrees,
  dataDir,
  setupOf = () => undefined,
  now = Date.now,
  log,
}: {
  records: ThreadRecords;
  worktrees: WorktreeRecords;
  /** How the project at `repoPath` gets a new worktree ready. */
  setupOf?: ((repoPath: string) => WorktreeSetup | undefined) | undefined;
  /** Worktrees go under `<dataDir>/worktrees` and `<dataDir>/scratch`. */
  dataDir: string;
  now?: () => number;
  log: Logger;
}): Worktrees {
  /** One create at a time per thread, so two callers get one folder. */
  const pending = new Map<string, Promise<EnsureWorktreeResult>>();

  function locate(args: {
    readonly treeId: TreeId;
    readonly threadId: ThreadId;
    readonly title: string;
    readonly kind: WorktreeKind;
  }): { path: string; branch: string | null } | { failed: string } {
    if (!SAFE_SEGMENT.test(args.treeId)) {
      return { failed: `Invalid tree id for a worktree path: "${args.treeId}".` };
    }
    const root = resolve(dataDir);
    if (args.kind === "scratch") {
      if (!SAFE_SEGMENT.test(args.threadId)) {
        return { failed: `Invalid thread id for a worktree path: "${args.threadId}".` };
      }
      return { path: join(root, "scratch", args.treeId, args.threadId), branch: null };
    }
    const name = `${threadSlug(args.title)}-${shortThreadId(args.threadId)}`;
    return { path: join(root, "worktrees", args.treeId, name), branch: `${BRANCH_PREFIX}${name}` };
  }

  /**
   * The branches a done node's work is on: its own, and for a lead also those of its done
   * descendants, each level in `order`. A lead can get its branch after a child was done, and that
   * child's work is not on it.
   */
  function branchesWithWorkOf(node: ThreadRecord): { branch: string; name: string }[] {
    const branchOf = (threadId: ThreadId): string | null =>
      worktrees.get({ threadId, kind: "edit" })?.branch ?? null;
    const own = branchOf(node.id);
    const mine = own === null ? [] : [{ branch: own, name: idAndTitle(node) }];
    if (own !== null && node.role !== "lead") return mine;
    const members = records.listThreads({ treeId: node.treeId, archived: true });
    const below = (parentId: ThreadId): { branch: string; name: string }[] =>
      members
        .filter((member) => member.parentId === parentId && member.lifecycle !== "dropped")
        .toSorted((a, b) => a.order - b.order)
        .flatMap((member) => {
          const { id, role, lifecycle } = member;
          const writes = role !== "discuss" && lifecycle === "completed";
          const branch = writes ? branchOf(id) : null;
          return [...(branch === null ? [] : [{ branch, name: idAndTitle(member) }]), ...below(id)];
        });
    return [...mine, ...below(node.id)];
  }

  /**
   * The commit an `edit` worktree starts from: `base` with the work of the done nodes it
   * waited for or comes after. That is already there when they landed on `base`, and not below a
   * head without a branch, or when the folder above had uncommitted changes.
   */
  async function withDependencies(args: {
    readonly threadId: ThreadId;
    readonly kind: WorktreeKind;
    readonly repoPath: string;
    readonly base: string;
  }): Promise<{ sha: string } | { failed: string }> {
    const { threadId, kind, repoPath, base } = args;
    if (kind !== "edit") return { sha: base };
    const names = new Map<string, string>();
    const node = records.getThread(threadId);
    for (const id of node === undefined ? [] : continuedBy(node)) {
      const dep = records.getThread(id);
      if (dep?.lifecycle !== "completed") continue;
      for (const { branch, name } of branchesWithWorkOf(dep)) names.set(branch, name);
    }
    const merged = await mergeBranches({ repoPath, base, branches: [...names.keys()] });
    switch (merged.kind) {
      case "ok":
        return { sha: merged.sha };
      case "failed":
        return { failed: merged.message };
      case "conflict":
        return {
          failed:
            `The work of ${names.get(merged.branch)} on ${merged.branch} conflicts with what ` +
            `this node starts from, in: ${merged.files.join(", ")}.`,
        };
      default: {
        const _exhaustive: never = merged;
        return _exhaustive;
      }
    }
  }

  async function prepare(record: WorktreeRecord): Promise<void> {
    const { threadId, kind, path, repoPath } = record;
    const setup = setupOf(repoPath);
    // Also clears what a removed folder of this node left on record.
    const note = (problem: string | null) => worktrees.setSetupProblem({ threadId, kind, problem });
    if (setup === undefined || (setup.install === null && setup.copyFiles.length === 0)) {
      note(null);
      return;
    }
    note(SETUP_UNFINISHED);
    const problem = await prepareWorktree({ repoPath, path, setup });
    note(problem);
    if (problem !== null) log.warn({ threadId, path, problem }, "worktree setup failed");
    // What the install wrote is canopy's, not a person's (CL-4).
    worktrees.touch({ threadId, at: now() });
  }

  async function create(input: {
    readonly threadId: ThreadId;
    readonly kind: WorktreeKind;
    readonly base?: string | undefined;
    readonly context?: NewThreadContext | undefined;
  }): Promise<EnsureWorktreeResult> {
    let subject: NewThreadContext;
    if (input.context !== undefined) {
      subject = input.context;
    } else {
      const thread = records.getThread(input.threadId);
      if (thread === undefined) return { kind: "failed", message: `No thread ${input.threadId}.` };
      const tree = records.getTree(thread.treeId);
      if (tree === undefined) return { kind: "failed", message: `No tree ${thread.treeId}.` };
      subject = { treeId: tree.id, title: thread.title, repo: tree.repo };
    }
    const threadId = input.threadId;

    const existing = worktrees.get({ threadId, kind: input.kind });
    let place: { path: string; branch: string | null; baseSha: string };
    if (existing !== undefined) {
      place = existing;
    } else {
      const located = locate({
        treeId: subject.treeId,
        threadId,
        title: subject.title,
        kind: input.kind,
      });
      if ("failed" in located) return { kind: "failed", message: located.failed };
      const baseBranch = input.base ?? subject.repo.baseBranch;
      const baseSha = await commitOf(subject.repo.path, `refs/heads/${baseBranch}`);
      if (baseSha === undefined) {
        return {
          kind: "failed",
          message: `Branch "${baseBranch}" does not exist in ${subject.repo.path}.`,
        };
      }
      const start = await withDependencies({
        threadId,
        kind: input.kind,
        repoPath: subject.repo.path,
        base: baseSha,
      });
      if ("failed" in start) return { kind: "failed", message: start.failed };
      place = { ...located, path: await canonicalPath(located.path), baseSha: start.sha };
    }

    const added = await addWorktree({
      repoPath: subject.repo.path,
      path: place.path,
      branch: place.branch,
      startPoint: place.baseSha,
    });
    if (added.kind === "failed") {
      return { kind: "failed", message: `worktree for ${threadId}: ${added.message}` };
    }
    const record = worktrees.activate({
      threadId,
      kind: input.kind,
      treeId: subject.treeId,
      path: place.path,
      repoPath: subject.repo.path,
      branch: place.branch,
      baseSha: place.baseSha,
      at: now(),
    });
    if (added.created) {
      log.info({ threadId, kind: input.kind, path: record.path }, "worktree added");
    }
    if (added.created || worktrees.setupProblemAt(record.path) === SETUP_UNFINISHED) {
      await prepare(record);
    }
    // Last: a path on the thread means the folder can be worked in.
    records.updateThread({ id: threadId, patch: { worktreePath: record.path } });
    return {
      kind: "ready",
      path: record.path,
      branch: record.branch,
      created: added.created,
      record,
    };
  }

  return {
    ensure(input) {
      const key = `${input.threadId}:${input.kind}`;
      const running = pending.get(key);
      if (running !== undefined) return running;
      const started = create(input).finally(() => pending.delete(key));
      pending.set(key, started);
      return started;
    },
    recordOf: (args) => worktrees.get(args),
    async checkOut({ threadId, commit, signal }) {
      const treeId = records.getThread(threadId)?.treeId;
      const repoPath = treeId === undefined ? undefined : records.getTree(treeId)?.repo.path;
      if (treeId === undefined || repoPath === undefined) return undefined;
      if (!SAFE_SEGMENT.test(treeId) || !SAFE_SEGMENT.test(threadId)) return undefined;
      const path = await canonicalPath(
        join(resolve(dataDir), "scratch", treeId, `checks-${threadId}`),
      );
      const remove = async (): Promise<void> => {
        const removeAll = () => rm(path, { recursive: true, force: true });
        try {
          await removeAll().catch(async () => {
            // A check can leave read-only folders, as Go's module cache is.
            await makeDeletable(path);
            await removeAll();
          });
        } catch (err) {
          log.warn({ err, threadId, path }, "a folder for checks was not removed");
        }
        await runGit({ cwd: repoPath, args: ["worktree", "prune"] });
      };
      // A server that stopped halfway can have left one, on another commit.
      await remove();
      const added = await addWorktree({ repoPath, path, branch: null, startPoint: commit });
      const setup = setupOf(repoPath);
      let problem: string | null = added.kind === "failed" ? added.message : null;
      // One that could not be removed is on another commit.
      if (added.kind === "ok" && !added.created) problem = "The folder of an older check is there.";
      if (problem === null && setup !== undefined) {
        problem = await prepareWorktree({ repoPath, path, setup, signal });
      }
      if (problem === null) return { path, remove };
      if (!signal.aborted) log.warn({ threadId, path, problem }, "no folder to compare checks in");
      await remove();
      return undefined;
    },
    setupProblemAt: (path) => worktrees.setupProblemAt(path),
    touch: (threadId) => worktrees.touch({ threadId, at: now() }),
    markLanded: (threadId) => worktrees.markLanded({ threadId, at: now() }),
  };
}
