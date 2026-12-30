/**
 * Removes the worktrees core made once they are safe to remove (CP6c, pi-kit K1, CL-1 to CL-7).
 *
 * A worktree is a candidate when its thread is settled (done, dropped or archived) or gone, and
 * the record in `canopy.sqlite` says core made the folder (CL-3). For a candidate:
 *
 * - a `build` node's folder is not cleaned here: Close and graft own it;
 * - an `edit` folder stays until its edits landed or it holds nothing to land (CL-2);
 * - a folder whose node still has a turn, background work or a command it left running waits, and
 *   is checked again later (CL-7);
 * - so does a folder with a shell open in it: nobody is here to ask (sessions spec SH-9);
 * - a folder with a file changed after the node's last turn is a person's: it is kept, and the
 *   record says why (CL-4);
 * - older uncommitted files are the node's own: they are committed to its branch, as Close does,
 *   and the folder goes. When that fails, or there is no branch, the folder is kept;
 * - a folder with commits no branch holds stays;
 * - one whose thread is gone (a start that failed) goes only without changes and commits of its
 *   own, and not while the server that made it still runs: its thread may be about to be written;
 * - anything else is removed with `git worktree remove` (CL-1). The branch stays.
 *
 * A head that worked in the user's project folder has a folder for temporary files there. That goes
 * too once the head is settled or its tree is closed, with the same wait for a turn, background work,
 * a command or a shell. The files a tree's nodes share are there too: they go once the tree is closed or every
 * node of it is settled, and no node of it still runs. Nothing else in the project folder is touched.
 *
 * It runs when a thread record changes, after a landing (`settle`), and from `sweep` at startup
 * (CL-5). A node that waits is checked again every `retryMs`, because the end of a background run
 * or a command changes no record.
 */
import { stat } from "node:fs/promises";
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import { workFolderPath } from "@pi-canopy/shared/work-folders/work-folders";
import type { Logger } from "pino";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import { commandWaitMs } from "../sessions/node-sessions";
import { entryAt } from "./work-folder-disk";
import {
  projectScratchOf,
  removeProjectScratch,
  removeTreeShared,
  treeShared,
} from "./scratch-folder";
import {
  commitsOnNoBranch,
  commitsSince,
  editedSince,
  removeWorktree,
  shelveWorktree,
  uncommittedFiles,
  unsavedSecrets,
} from "./worktree-git";
import type { FolderShells } from "./shelve-worktrees";
import type { WorktreeKind, WorktreeRecord, WorktreeRecords } from "./worktree-records";

export type CleanupOutcome = {
  readonly threadId: ThreadId;
  /**
   * `projectScratch`: a head's temporary files in the project folder. `treeShared`: the files its
   * tree's nodes share.
   */
  readonly kind: WorktreeKind | "projectScratch" | "treeShared";
  readonly outcome: "removed" | "kept" | "waiting" | "skipped" | "failed";
  /** Why a folder was kept, is waiting, or failed; where the work of a removed one is. */
  readonly reason?: string;
};

export interface WorktreeCleanup {
  /**
   * Applies the rules to every active worktree of one thread, and for a head to its project scratch
   * and its tree's shared files.
   */
  settle(threadId: ThreadId): Promise<CleanupOutcome[]>;
  /** The startup sweep: `settle` for every thread that can have something to remove (CL-5). */
  sweep(): Promise<CleanupOutcome[]>;
  /**
   * Runs `work` while none of the threads is being checked. For work that makes a settled thread
   * open again: a check that already runs would still remove its folder. Do not call it from inside
   * `work`.
   */
  whileIdle<T>(threadIds: readonly ThreadId[], work: () => T | Promise<T>): Promise<T>;
  /** Applies the rules whenever a thread record changes. Does nothing the second time. */
  start(): void;
  /** Stops listening and retrying. */
  stop(): void;
}

const MAX_FILES_LISTED = 3;

function listed(files: readonly string[]): string {
  const more = files.length - MAX_FILES_LISTED;
  return `${files.slice(0, MAX_FILES_LISTED).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

function isSettled(thread: ThreadRecord | undefined): boolean {
  return (
    thread === undefined ||
    thread.archived ||
    thread.lifecycle === "completed" ||
    thread.lifecycle === "dropped"
  );
}

async function folderExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

export function createWorktreeCleanup({
  records,
  worktrees,
  registry,
  shells,
  log,
  now = Date.now,
  retryMs = 15_000,
}: {
  records: ThreadRecords;
  worktrees: WorktreeRecords;
  registry: HarnessRegistry;
  shells?: Pick<FolderShells, "isOpenIn"> | undefined;
  log: Logger;
  now?: () => number;
  /** How often a waiting worktree is checked again. */
  retryMs?: number;
}): WorktreeCleanup {
  /** One check at a time per thread, and one removal at a time of a tree's shared files. */
  const chains = new Map<string, Promise<unknown>>();
  const waiting = new Set<ThreadId>();
  const startedAt = now();
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;

  /**
   * Whether the node's turn runs, its harness reports background work, or a command it left running
   * can still use the folder (CL-7). `unknown` when the harness is not loaded. A session its harness
   * no longer has is idle.
   */
  async function workOf(
    thread: ThreadRecord | undefined,
    harnessId: string,
  ): Promise<"idle" | "busy" | "unknown"> {
    if (thread === undefined || thread.sessionId === null) return "idle";
    const harness = registry.get(harnessId);
    if (!harness.ok) return "unknown";
    const { sessionId } = thread;
    const activity = await harness.value.activity({ sessionId });
    if (activity.ok && activity.value.kind !== "idle") return "busy";
    return commandWaitMs(await harness.value.commandAges({ sessionId })) > 0 ? "busy" : "idle";
  }

  async function evaluate(record: WorktreeRecord): Promise<CleanupOutcome> {
    const { threadId, kind } = record;
    const skipped = (reason?: string): CleanupOutcome =>
      reason === undefined
        ? { threadId, kind, outcome: "skipped" }
        : { threadId, kind, outcome: "skipped", reason };
    const thread = records.getThread(threadId);
    if (!isSettled(thread)) return skipped();
    if (kind === "build" && thread !== undefined)
      return skipped("a build node's folder is Close's");

    const tree = records.getTree(record.treeId);
    const work = await workOf(thread, tree?.harness ?? "");
    if (work === "busy") {
      return { threadId, kind, outcome: "waiting", reason: "the node is still running" };
    }
    if (work === "unknown") return skipped("its harness is not loaded, so it may still run");

    if (!(await folderExists(record.path))) {
      await removeWorktree({ repoPath: record.repoPath, path: record.path });
      return finish(record, thread);
    }

    if (shells?.isOpenIn(record.path) === true) {
      return { threadId, kind, outcome: "waiting", reason: "a shell is open in it" };
    }

    const dirty = await uncommittedFiles(record.path);
    if (dirty.kind === "failed") {
      return { threadId, kind, outcome: "failed", reason: dirty.message };
    }
    const edited = await editedSince({ path: record.path, since: record.touchedAt });
    if (edited.kind === "failed") {
      return { threadId, kind, outcome: "failed", reason: edited.message };
    }
    if (kind === "edit" && thread !== undefined && record.landedAt === null) {
      const ahead = await commitsSince(record.path, record.baseSha);
      if (ahead.kind === "failed") {
        return { threadId, kind, outcome: "failed", reason: ahead.message };
      }
      if (ahead.count > 0) {
        // Landing calls `settle` again; nothing to poll for.
        return skipped("its commits have not landed");
      }
    }
    if (edited.files.length > 0) {
      return keep(record, `Edits in ${record.path}: ${listed(edited.files)}.`);
    }
    const secrets = await unsavedSecrets({ repoPath: record.repoPath, path: record.path });
    if (secrets.kind === "failed") {
      return { threadId, kind, outcome: "failed", reason: secrets.message };
    }
    if (secrets.files.length > 0) {
      return keep(record, `Ignored files only in ${record.path}: ${listed(secrets.files)}.`);
    }
    const branch = thread === undefined ? null : record.branch;
    if (dirty.files.length > 0 && branch === null) {
      return keep(record, `Uncommitted files in ${record.path}: ${listed(dirty.files)}.`);
    }
    const loose = await commitsOnNoBranch({
      path: record.path,
      baseSha: record.baseSha,
      except: thread === undefined ? record.branch : null,
    });
    if (loose.kind === "failed") {
      return { threadId, kind, outcome: "failed", reason: loose.message };
    }
    if (loose.count > 0) return skipped("its commits are on no other branch");
    if (thread === undefined && record.touchedAt > startedAt) return skipped("it was just made");

    const shelved = await shelveWorktree({
      repoPath: record.repoPath,
      path: record.path,
      commitWip: branch !== null,
    });
    if (shelved.kind === "failed") {
      const left = await uncommittedFiles(record.path);
      if (left.kind === "ok" && left.files.length > 0) {
        return keep(
          record,
          `Uncommitted files in ${record.path} could not be committed: ${shelved.message}`,
        );
      }
      return { threadId, kind, outcome: "failed", reason: shelved.message };
    }
    const outcome = finish(record, thread);
    return shelved.wip === undefined
      ? outcome
      : { ...outcome, reason: `its uncommitted files are on ${branch}, in ${shelved.wip}` };
  }

  const isDone = (threadId: ThreadId): boolean => {
    const thread = records.getThread(threadId);
    if (thread === undefined) return false;
    return isSettled(thread) || (records.getTree(thread.treeId)?.closed ?? null) !== null;
  };

  /** Undefined: there is nothing to remove. */
  async function evaluateProjectScratch(threadId: ThreadId): Promise<CleanupOutcome | undefined> {
    const kind = "projectScratch";
    const place = projectScratchOf(records, threadId);
    if (place === undefined || !isDone(threadId)) return undefined;
    if ((await entryAt(workFolderPath({ ...place, area: "tmp" }))) !== "folder") return undefined;
    const thread = records.getThread(threadId);
    const tree = thread === undefined ? undefined : records.getTree(thread.treeId);
    const work = await workOf(thread, tree?.harness ?? "");
    if (work === "unknown") {
      const reason = "its harness is not loaded, so it may still run";
      return { threadId, kind, outcome: "skipped", reason };
    }
    if (work === "busy") {
      return { threadId, kind, outcome: "waiting", reason: "the node is still running" };
    }
    if (shells?.isOpenIn(place.checkout) === true) {
      return { threadId, kind, outcome: "waiting", reason: "a shell is open in it" };
    }
    // Reopened while the harness was asked.
    if (!isDone(threadId)) return undefined;
    return (await removeProjectScratch(place)) ? { threadId, kind, outcome: "removed" } : undefined;
  }

  const isTreeDone = (treeId: TreeId): boolean => {
    const tree = records.getTree(treeId);
    if (tree === undefined) return false;
    return tree.closed !== null || records.listThreads({ treeId, archived: true }).every(isSettled);
  };

  /** Undefined: there is nothing to remove. A head has its tree's id. */
  async function evaluateTreeShared(threadId: ThreadId): Promise<CleanupOutcome | undefined> {
    const kind = "treeShared";
    const tree = records.getTree(threadId);
    if (tree === undefined || !isTreeDone(tree.id)) return undefined;
    const { path: checkout } = tree.repo;
    const place = treeShared(checkout, tree.id);
    const path = workFolderPath({ ...place, area: "shared" });
    if ((await entryAt(path)) !== "folder") return undefined;
    const waits = (reason: string): CleanupOutcome => ({
      threadId,
      kind,
      outcome: "waiting",
      reason,
    });
    for (const thread of records.listThreads({ treeId: tree.id, archived: true })) {
      const work = await workOf(thread, tree.harness);
      if (work === "unknown") {
        const reason = "its harness is not loaded, so a node may still run";
        return { threadId, kind, outcome: "skipped", reason };
      }
      if (work === "busy") return waits(`${thread.id} is still running`);
    }
    const folders = [
      path,
      ...worktrees
        .list({ treeId: tree.id, all: true })
        .filter(({ removedAt }) => removedAt === null)
        .map((record) => record.path),
      ...(tree.buildChoice === "project_folder" ? [checkout] : []),
    ];
    if (folders.some((folder) => shells?.isOpenIn(folder) === true)) {
      return waits("a shell of the tree is open");
    }
    return inTurn(sharedLock(tree.id), async () => {
      // A node was reopened while the harness was asked.
      if (!isTreeDone(tree.id)) return undefined;
      return (await removeTreeShared(place)) ? { threadId, kind, outcome: "removed" } : undefined;
    });
  }

  function keep({ threadId, kind, path }: WorktreeRecord, reason: string): CleanupOutcome {
    worktrees.markKept({ threadId, kind, reason });
    log.info({ threadId, kind, path, reason }, "worktree kept");
    return { threadId, kind, outcome: "kept", reason };
  }

  function finish(record: WorktreeRecord, thread: ThreadRecord | undefined): CleanupOutcome {
    worktrees.markRemoved({ threadId: record.threadId, kind: record.kind, at: now() });
    if (thread?.worktreePath === record.path) {
      records.updateThread({ id: record.threadId, patch: { worktreePath: null } });
    }
    log.info(
      { threadId: record.threadId, kind: record.kind, path: record.path },
      "worktree removed",
    );
    return { threadId: record.threadId, kind: record.kind, outcome: "removed" };
  }

  function scheduleRetry(): void {
    if (stopped || timer !== undefined || waiting.size === 0) return;
    timer = setTimeout(() => {
      timer = undefined;
      for (const threadId of waiting) void settle(threadId);
    }, retryMs);
    timer.unref();
  }

  function inTurn<T>(key: string, run: () => Promise<T>): Promise<T> {
    const previous = chains.get(key) ?? Promise.resolve();
    const next = previous.then(run, run);
    chains.set(key, next);
    const settled = (): void => {
      if (chains.get(key) === next) chains.delete(key);
    };
    void next.then(settled, settled);
    return next;
  }

  /**
   * A node that reopens is not always the head, whose check removes the shared files. Always taken
   * after the locks of threads, so two callers never wait for each other.
   */
  const sharedLock = (treeId: TreeId): string => `shared:${treeId}`;

  async function holding<T>(
    [first, ...rest]: readonly string[],
    work: () => T | Promise<T>,
  ): Promise<T> {
    return first === undefined ? work() : inTurn(first, () => holding(rest, work));
  }

  function whileIdle<T>(threadIds: readonly ThreadId[], work: () => T | Promise<T>): Promise<T> {
    const trees = new Set(threadIds.flatMap((id) => records.getThread(id)?.treeId ?? []));
    return holding([...threadIds, ...[...trees].toSorted().map(sharedLock)], work);
  }

  function settle(threadId: ThreadId): Promise<CleanupOutcome[]> {
    const run = async (): Promise<CleanupOutcome[]> => {
      // The store closes next; the startup sweep does what is left.
      if (stopped) return [];
      const outcomes: CleanupOutcome[] = [];
      for (const record of worktrees.list({ threadId })) {
        try {
          outcomes.push(await evaluate(record));
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          log.warn({ err, threadId, kind: record.kind }, "worktree cleanup failed");
          outcomes.push({ threadId, kind: record.kind, outcome: "failed", reason });
        }
      }
      for (const [kind, evaluateFolder] of [
        ["projectScratch", evaluateProjectScratch],
        ["treeShared", evaluateTreeShared],
      ] as const) {
        try {
          const outcome = await evaluateFolder(threadId);
          if (outcome !== undefined) outcomes.push(outcome);
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          log.warn({ err, threadId, kind }, "removing a folder in the project folder failed");
          outcomes.push({ threadId, kind, outcome: "failed", reason });
        }
      }
      if (outcomes.some((outcome) => outcome.outcome === "waiting")) {
        waiting.add(threadId);
        scheduleRetry();
      } else {
        waiting.delete(threadId);
      }
      return outcomes;
    };
    return inTurn(threadId, run);
  }

  let unsubscribe: (() => void) | undefined;

  return {
    settle,
    whileIdle,
    start() {
      if (unsubscribe !== undefined || stopped) return;
      unsubscribe = records.onChange((change) => {
        // A tree has the id of its head, and closing it changes only the tree.
        const hasWorktree =
          change.kind === "thread" && worktrees.list({ threadId: change.id }).length > 0;
        const isDoneHead = records.getThread(change.id)?.parentId === null && isDone(change.id);
        if (hasWorktree || isDoneHead) void settle(change.id);
        // Any node can be the last one that settles, or that is deleted.
        const treeId = change.kind === "tree" ? change.id : records.getThread(change.id)?.treeId;
        if (treeId === undefined || (treeId === change.id && isDoneHead)) return;
        if (isTreeDone(treeId)) void settle(treeId);
      });
    },
    async sweep() {
      const heads = records
        .listThreads({ archived: true })
        .filter((each) => each.parentId === null);
      const threadIds = new Set([
        ...worktrees.list().map((record) => record.threadId),
        ...heads.map(({ id }) => id).filter(isDone),
      ]);
      const outcomes: CleanupOutcome[] = [];
      for (const threadId of threadIds) outcomes.push(...(await settle(threadId)));
      return outcomes;
    },
    stop() {
      stopped = true;
      unsubscribe?.();
      unsubscribe = undefined;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    },
  };
}
