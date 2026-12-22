import type { CloseTreeResponse } from "@pi-canopy/shared/tree/tree-requests";
import type { ClosedTreeView } from "@pi-canopy/shared/threads/thread-summary";
import type { ChatListItem } from "./chat-list-item";
import type { RootSummary } from "./root-summary";
import type { LiveThreadRef } from "@pi-canopy/shared/projects/project";
import type { TaskClosed } from "@pi-canopy/shared/tasks/task";
import { mockContractRoute, mockError } from "./mock-route";

/**
 * The mock Close and Reopen a tree (`POST /threads/:id/close-tree`, `/reopen-tree`), with the
 * server's rules (`server/src/features/tree-close/tree-close.ts`). Close writes `closed` on every
 * row of the tree (the root's threads, a feature's driver and its subtree), archives the root HEAD
 * and the driver, turns the driver's `autoWake` and every `autoStart` off, and closes the task the
 * root or driver took. Reopen puts back what Close saved. Both replay a known `requestId`.
 */

/** What Close changed, so Reopen can put it back (the server's `closed.prior`). */
type ClosedTree = {
  readonly view: ClosedTreeView;
  readonly requestId: string;
  readonly response: CloseTreeResponse;
  readonly rootArchived: boolean;
  readonly driver: {
    readonly id: string;
    readonly archived: boolean;
    readonly autoWake: boolean;
  } | null;
  readonly task: { readonly id: string; readonly closed: TaskClosed | null } | null;
  readonly autoStartIds: readonly string[];
};

/** What the routes read and write: the mock API's state and helpers. */
export type TreeCloseMockDeps = {
  readonly state: { roots: RootSummary[]; threads: ChatListItem[] };
  readonly wait: () => Promise<void>;
  /** A row with `archived` set, its status derived as the server does. */
  readonly archive: (thread: ChatListItem, archived: boolean) => ChatListItem;
  /** Sets a task's `closed`; returns the old one, or undefined for no such task. */
  readonly setTaskClosed: (
    taskId: string,
    closed: TaskClosed | null,
  ) => TaskClosed | null | undefined;
  /** Pushes the changed roots' graphs, Next rows and needs-you counts. */
  readonly pushRoots: (rootIds: readonly string[]) => void;
  readonly now?: () => number;
};

const LIVE_REASON = {
  building: "running",
  discussing: "running",
  completing: "running",
  queued: "queued",
} as const satisfies Partial<Record<ChatListItem["status"]["kind"], LiveThreadRef["reason"]>>;

function liveReason(thread: ChatListItem): LiveThreadRef["reason"] | undefined {
  switch (thread.status.kind) {
    case "building":
    case "discussing":
    case "completing":
    case "queued":
      return LIVE_REASON[thread.status.kind];
    default:
      return undefined;
  }
}

/** Every row of the tree rooted at `rootId`: its threads, its feature's driver and that subtree. */
export function treeMembers(threads: readonly ChatListItem[], rootId: string): ChatListItem[] {
  const ids = new Set(
    threads
      .filter((t) => t.rootId === rootId || t.driver?.featureRootId === rootId)
      .map((t) => t.id),
  );
  for (let grew = true; grew;) {
    grew = false;
    for (const t of threads) {
      if (!ids.has(t.id) && t.parentId !== null && ids.has(t.parentId)) {
        ids.add(t.id);
        grew = true;
      }
    }
  }
  return threads.filter((t) => ids.has(t.id));
}

export function createTreeCloseMock({
  state,
  wait,
  archive,
  setTaskClosed,
  pushRoots,
  now = Date.now,
}: TreeCloseMockDeps) {
  const closed = new Map<string, ClosedTree>();
  const reopened = new Map<string, string>();

  const find = (id: string) => state.threads.find((t) => t.id === id);
  const replace = (next: ChatListItem) => {
    state.threads = state.threads.map((t) => (t.id === next.id ? next : t));
  };
  const driverOf = (rootId: string) =>
    state.threads.find((t) => t.driver?.featureRootId === rootId);
  /** The root HEAD a Close or Reopen of `id` acts on, or a refusal. */
  const rootFor = (id: string) => {
    const target = find(id);
    if (target === undefined) {
      return mockError({ status: 404, code: "not_found", message: "No such thread" });
    }
    const rootId =
      target.driver?.featureRootId ?? (target.id === target.rootId ? target.id : undefined);
    const root = state.roots.find((r) => r.id === rootId);
    if (rootId === undefined || root === undefined) {
      return mockError({
        status: 409,
        code: "conflict",
        message: "Only a root or a feature's driver closes its tree.",
      });
    }
    if (root.system === "improve") {
      return mockError({
        status: 409,
        code: "conflict",
        message: "The Improve root never closes.",
      });
    }
    return root;
  };

  const handlers = [
    mockContractRoute("closeTree", async ({ params, body }) => {
      await wait();
      const root = rootFor(params.id);
      if (root instanceof Response) return root;
      const done = closed.get(root.id);
      if (done !== undefined) {
        return done.requestId === body.requestId
          ? done.response
          : mockError({ status: 409, code: "conflict", message: `"${root.title}" is closed.` });
      }
      const members = treeMembers(state.threads, root.id);
      const liveThreads = members.flatMap((t): LiveThreadRef[] => {
        const reason = liveReason(t);
        return reason === undefined ? [] : [{ id: t.id, rootId: t.rootId, title: t.title, reason }];
      });
      if (liveThreads.length > 0) {
        return mockError({
          status: 409,
          code: "tree_busy",
          message: `${liveThreads.length} ${liveThreads.length === 1 ? "thread is" : "threads are"} still working in "${root.title}".`,
          liveThreads,
        });
      }
      const view: ClosedTreeView = {
        rootId: root.id,
        outcome: body.outcome,
        reason: body.reason ?? null,
        at: now(),
      };
      const head = find(root.id);
      const driver = driverOf(root.id);
      const taskId = driver?.taskId ?? head?.taskId;
      const taskBefore =
        taskId === undefined
          ? undefined
          : setTaskClosed(taskId, body.outcome === "done" ? "done" : "dropped");
      const autoStartIds = members.filter((t) => t.autoStart === true).map((t) => t.id);
      const wipCommits = members
        .filter((t) => t.mode === "build" && t.kind !== "head")
        .map((t) => ({
          threadId: t.id,
          branch: `canopy/${t.id}`,
          sha: `wip${t.id}`.padEnd(40, "0"),
        }));
      const response: CloseTreeResponse = {
        rootId: root.id,
        closed: view,
        wipCommits,
        worktreeFailures: [],
      };
      closed.set(root.id, {
        view,
        requestId: body.requestId,
        response,
        rootArchived: head?.archived ?? false,
        driver:
          driver?.driver === undefined
            ? null
            : {
                id: driver.id,
                archived: driver.archived,
                autoWake: driver.driver.autoWake ?? true,
              },
        task:
          taskId === undefined || taskBefore === undefined
            ? null
            : { id: taskId, closed: taskBefore },
        autoStartIds,
      });
      for (const member of members) {
        let next: ChatListItem = { ...member, closed: view };
        if (next.autoStart === true) next = { ...next, autoStart: false };
        if (member.id === root.id) next = archive(next, true);
        if (member.id === driver?.id && next.driver !== undefined) {
          next = archive({ ...next, driver: { ...next.driver, autoWake: false } }, true);
        }
        replace(next);
      }
      pushRoots([...new Set(members.map((t) => t.rootId))]);
      return response;
    }),

    mockContractRoute("reopenTree", async ({ params, body }) => {
      await wait();
      const root = rootFor(params.id);
      if (root instanceof Response) return root;
      const prior = closed.get(root.id);
      if (prior === undefined) {
        return reopened.get(body.requestId) === root.id
          ? { rootId: root.id }
          : mockError({ status: 409, code: "conflict", message: `"${root.title}" is not closed.` });
      }
      const members = treeMembers(state.threads, root.id);
      const autoStart = new Set(prior.autoStartIds);
      for (const member of members) {
        const { closed: _closed, ...rest } = member;
        let next: ChatListItem = autoStart.has(member.id) ? { ...rest, autoStart: true } : rest;
        if (member.id === root.id) next = archive(next, prior.rootArchived);
        if (member.id === prior.driver?.id && next.driver !== undefined) {
          next = archive(
            { ...next, driver: { ...next.driver, autoWake: prior.driver.autoWake } },
            prior.driver.archived,
          );
        }
        replace(next);
      }
      if (prior.task !== null) setTaskClosed(prior.task.id, prior.task.closed);
      closed.delete(root.id);
      reopened.set(body.requestId, root.id);
      pushRoots([...new Set(members.map((t) => t.rootId))]);
      return { rootId: root.id };
    }),
  ];

  return { handlers };
}
