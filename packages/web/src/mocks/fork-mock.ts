import type { SplitView, ForkGroupState } from "@pi-canopy/shared/cards/fork-group";
import type { ChatListItem } from "./chat-list-item";
import { ForkGroupViewSchema, type ForkGroupView } from "@pi-canopy/shared/cards/fork-group";
import type { ThreadForksMessage } from "@pi-canopy/shared/sync/sync";
import { defaultRunSettingsView } from "@pi-canopy/shared/settings/run-settings";
import type {
  BuildExecution,
  ThreadMode,
  ThreadStatus,
} from "@pi-canopy/shared/threads/thread-fields";
import { type AnyHandler } from "msw";
import { pullSummaryInto } from "./lineage-mock";
import { mockContractRoute, mockError } from "./mock-route";
import { chatRowOf, threadView, type ThreadView } from "./thread-fixtures";

/** A fork group as the mock keeps it; the wire view is derived from it and the thread list. */
export interface MockForkGroup {
  id: string;
  parentId: string;
  /** The key of the parent row the card sits under, such as `a2`. */
  anchorKey: string;
  state: ForkGroupState;
  /** Branch thread ids, in group order. */
  branchIds: string[];
  /** The latest Split with AI on the group, while it runs or after it failed (W10.4). */
  split?: SplitView;
}

/** The part of the mock state the fork routes read and write. */
export interface ForkMockState {
  threads: ChatListItem[];
  threadViews: Record<string, ThreadView>;
  forkGroups: MockForkGroup[];
  /** Every valid fork-route call, in order: the route name, its path id and its body. */
  forkCalls: { route: ForkRoute; id: string; body: unknown }[];
  /** How long the mock splitter takes, in ms. */
  splitMs: number;
  /** How many of the next splits fail; each failure counts it down. */
  splitFailures: number;
  /** How long a completion's summary turn takes, in ms; the branch shows Completing… meanwhile. */
  completeMs: number;
  /** Done threads' summaries by thread id: a branch row's Summary (W10.5). */
  summaries: Record<string, string>;
}

export type ForkRoute =
  | "fork"
  | "sideQuest"
  | "addBranch"
  | "moveThread"
  | "split"
  | "complete"
  | "drop"
  | "cancelFork"
  | "reopen"
  | "pullForkGroup";

/** The mock splitter's error, the way the server reports a split that found nothing. */
const MOCK_SPLIT_ERROR = "The splitter found no independent questions.";

/** Branch titles the mock splitter proposes: the hint's lines, else three generic questions. */
function splitTitles(hint: string | undefined): string[] {
  const lines = (hint ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .slice(0, 4);
  if (lines.length >= 2) return lines;
  return ["Compare the options", "Prototype the favourite", "List the risks"];
}

const SETTLED: ReadonlySet<ThreadStatus["kind"]> = new Set(["done", "dropped"]);

/** How long the mock's parent agent takes to write a side quest's brief. */
const SIDE_QUEST_BRIEF_MS = 3_000;

/** Fork, side quest and add branch answer 201, like the server. */
const CREATED = { status: 201 } as const;

function mockBrief({ title, instruction }: { title: string; instruction?: string }): string {
  const focus = instruction === undefined ? "" : `\nFocus: ${instruction}`;
  return `Goal: ${title}.\nContext: the parent chat settled on TanStack Router and msw.${focus}\nConstraints: stay read-only until the user starts it.`;
}

const noSuchThread = () => mockError({ status: 404, code: "not_found", message: "No such thread" });
const noSuchForkGroup = () =>
  mockError({ status: 404, code: "not_found", message: "No such fork group" });

/** `thread.forks` for a parent: its groups in creation order, as the server derives them. */
export function forksMessage(state: ForkMockState, parentId: string): ThreadForksMessage {
  const byId = new Map(state.threads.map((thread) => [thread.id, thread]));
  const groups = state.forkGroups
    .filter((group) => group.parentId === parentId)
    .map((group): ForkGroupView => {
      const branches = group.branchIds.flatMap((id) => {
        const thread = byId.get(id);
        if (thread === undefined || thread.kind === "head") return [];
        const settled = SETTLED.has(thread.status.kind);
        const summary = thread.status.kind === "done" ? state.summaries[id] : undefined;
        const waitsOn = thread.dependsOn.flatMap((dep) => {
          const target = byId.get(dep);
          return target === undefined ? [] : [{ id: dep, title: target.title }];
        });
        return [
          {
            id,
            title: thread.title,
            kind: thread.kind,
            status: thread.status,
            canComplete: !settled && thread.status.kind !== "completing",
            canReopen: thread.lifecycle === "completed",
            pulled: byId.get(parentId)?.pulledFrom.includes(id) ?? false,
            waitsOn,
            ...(summary === undefined ? {} : { summary }),
            ...(thread.completion === undefined ? {} : { completion: thread.completion }),
          },
        ];
      });
      return ForkGroupViewSchema.parse({
        id: group.id,
        anchorKey: group.anchorKey,
        state: group.state,
        settled: branches.filter((branch) => SETTLED.has(branch.status.kind)).length,
        total: branches.length,
        branches,
        ...(group.split === undefined ? {} : { split: group.split }),
      });
    });
  return { type: "thread.forks", id: parentId, groups };
}

/** The key of the parent's latest row: where a fork without an anchor, or a new group, attaches. */
function latestRowKey(view: ThreadView | undefined): string {
  return view?.rows.at(-1)?.key ?? "earlier";
}

/**
 * Mock routes for forks, side quests, Add branch, Complete, Drop and Cancel fork (W3, W4, W6).
 * Each change pushes `thread.forks` to the parent's subscribers through `broadcast`. A repeated
 * `requestId` returns the thread the first call created, like the server.
 */
export function forkHandlers({
  state,
  wait,
  broadcast,
  pushGraph,
}: {
  state: ForkMockState;
  wait: () => Promise<unknown>;
  broadcast: (threadId: string, frame: unknown) => void;
  /** Resends a root's graph, as the server pushes every status change to it. */
  pushGraph: (rootId: string) => void;
}): AnyHandler[] {
  const created = new Map<string, string>();
  /** Split request ids already accepted: a replay is acknowledged and changes nothing. */
  const splits = new Set<string>();

  const pushForks = (parentId: string) => broadcast(parentId, forksMessage(state, parentId));

  /** Settles the group once every branch is done or dropped (W6.4). */
  const settleGroups = () => {
    const byId = new Map(state.threads.map((thread) => [thread.id, thread]));
    for (const group of state.forkGroups) {
      if (group.state !== "open") continue;
      const allSettled = group.branchIds.every((id) => {
        const status = byId.get(id)?.status.kind;
        return status !== undefined && SETTLED.has(status);
      });
      if (allSettled && group.branchIds.length > 0) group.state = "settled";
    }
  };

  const setStatus = (
    threadId: string,
    status: ThreadStatus,
    lifecycle: ChatListItem["lifecycle"],
  ) => {
    // A settled branch has no completion turn left to show (the server clears it too).
    state.threads = state.threads.map((thread) => {
      if (thread.id !== threadId) return thread;
      const { completion: _settled, ...rest } = thread;
      return { ...rest, status, lifecycle, lastActivityAt: Date.now() };
    });
    const rootId = state.threads.find((thread) => thread.id === threadId)?.rootId;
    if (rootId !== undefined) pushGraph(rootId);
  };

  /** Puts a thread after another one, which it then waits for in place of the old one. */
  const place = (threadId: string, afterId: string | undefined) => {
    state.threads = state.threads.map((thread) => {
      if (thread.id !== threadId) return thread;
      const { afterId: old, ...rest } = thread;
      const waits = thread.dependsOn.filter((id) => id !== old && id !== afterId);
      return afterId === undefined
        ? { ...rest, dependsOn: waits }
        : { ...rest, afterId, dependsOn: [afterId, ...waits] };
    });
  };

  const groupOf = (branchId: string) =>
    state.forkGroups.find((group) => group.branchIds.includes(branchId));

  /** Creates a branch under `parentId` in its open group (FR-7), or a new group at `anchor`. */
  const createBranch = ({
    parentId,
    requestId,
    kind,
    title,
    lifecycle,
    status,
    anchorKey,
    execution,
    mode,
    view,
  }: {
    parentId: string;
    requestId: string;
    kind: "fork" | "side_quest";
    title: string;
    lifecycle: ChatListItem["lifecycle"];
    status: ThreadStatus;
    anchorKey?: string;
    execution?: BuildExecution;
    mode?: ThreadMode;
    view: ThreadView;
  }) => {
    const earlier = created.get(requestId);
    if (earlier !== undefined) return { threadId: earlier };
    const parent = state.threads.find((thread) => thread.id === parentId);
    if (parent === undefined) return noSuchThread();
    const id = `t-${kind}-${state.threads.length + 1}-${Date.now()}`;
    created.set(requestId, id);
    state.threads = [
      {
        id,
        rootId: parent.rootId,
        parentId,
        kind,
        title,
        // Like the server: the request's mode, else a fork keeps its parent's and a side quest
        // starts in Discuss.
        mode: mode ?? (kind === "fork" ? parent.mode : "discuss"),
        lifecycle,
        archived: false,
        messageCount: 0,
        status,
        dependsOn: [],
        pulledFrom: [],
        settings: {
          ...defaultRunSettingsView(),
          ...(execution === undefined ? {} : { buildExecution: execution }),
        },
        lastActivityAt: Date.now(),
      },
      ...state.threads,
    ];
    state.threadViews[id] = view;
    const open = state.forkGroups.find(
      (group) => group.parentId === parentId && group.state === "open",
    );
    if (open === undefined) {
      state.forkGroups.push({
        id: `g-${state.forkGroups.length + 1}-${Date.now()}`,
        parentId,
        anchorKey: anchorKey ?? latestRowKey(state.threadViews[parentId]),
        state: "open",
        branchIds: [id],
      });
    } else {
      open.branchIds.push(id);
    }
    pushForks(parentId);
    return { threadId: id };
  };

  return [
    mockContractRoute(
      "fork",
      async ({ body, params }) => {
        await wait();
        const parentId = String(params.id);
        state.forkCalls.push({ route: "fork", id: parentId, body });
        return createBranch({
          parentId,
          requestId: body.requestId,
          kind: "fork",
          title: body.title,
          lifecycle: "active",
          status: { kind: "idle" },
          anchorKey: body.anchorKey,
          execution: body.execution,
          mode: body.mode,
          // The child shares the parent's history; the mock copies it whole.
          view: state.threadViews[parentId] ?? threadView({ entries: [] }),
        });
      },
      CREATED,
    ),

    mockContractRoute(
      "sideQuest",
      async ({ body, params }) => {
        await wait();
        const parentId = String(params.id);
        state.forkCalls.push({ route: "sideQuest", id: parentId, body });
        const response = createBranch({
          parentId,
          requestId: body.requestId,
          kind: "side_quest",
          title: body.title,
          lifecycle: "draft",
          status: { kind: "ready" },
          mode: body.mode,
          view: threadView({ entries: [] }),
        });
        // Like the server (W4.2), the parent agent writes the brief after the draft exists.
        const id = created.get(body.requestId);
        const { title, instruction } = body;
        setTimeout(() => {
          state.threads = state.threads.map((thread) =>
            thread.id === id && thread.brief === undefined
              ? { ...thread, brief: mockBrief({ title, instruction }) }
              : thread,
          );
        }, SIDE_QUEST_BRIEF_MS);
        return response;
      },
      CREATED,
    ),

    mockContractRoute(
      "addBranch",
      async ({ body, params }) => {
        await wait();
        const parentId = String(params.id);
        state.forkCalls.push({ route: "addBranch", id: parentId, body });
        const next = state.threads.find((thread) => thread.id === body.beforeId);
        const above = next?.afterId;
        const response = createBranch({
          parentId,
          requestId: body.requestId,
          kind: "fork",
          title: body.title,
          lifecycle: "draft",
          status: { kind: "ready" },
          execution: body.execution,
          mode: body.mode,
          view: threadView({ entries: [] }),
        });
        const id = created.get(body.requestId);
        if (next !== undefined && id !== undefined) {
          place(id, above);
          place(next.id, id);
          pushGraph(next.rootId);
        }
        return response;
      },
      CREATED,
    ),

    // Like the server: only a draft moves, and the ones after it move along unless `only` is set.
    mockContractRoute("moveThread", async ({ body, params }) => {
      await wait();
      const id = String(params.id);
      state.forkCalls.push({ route: "moveThread", id, body });
      const target = state.threads.find((thread) => thread.id === id);
      if (target === undefined) return noSuchThread();
      if (target.lifecycle !== "draft") {
        return mockError({
          status: 409,
          code: "conflict",
          message: `"${target.title}" already started, so it cannot move.`,
        });
      }
      if (body.only === true) {
        for (const after of state.threads.filter((thread) => thread.afterId === id)) {
          place(after.id, target.afterId);
        }
      }
      if ("beforeId" in body.to) {
        const { beforeId } = body.to;
        place(id, state.threads.find((thread) => thread.id === beforeId)?.afterId);
        place(beforeId, id);
      } else {
        place(id, body.to.afterId ?? undefined);
      }
      pushGraph(target.rootId);
      return { thread: chatRowOf(state.threads.find((thread) => thread.id === id) ?? target) };
    }),

    // Like the server (W10.4): acknowledged at once; the group shows the split running, then the
    // drafts join it, or it shows the failure for Retry.
    mockContractRoute("split", async ({ body, params }) => {
      await wait();
      const parentId = String(params.id);
      if (!state.threads.some((thread) => thread.id === parentId)) return noSuchThread();
      if (splits.has(body.requestId)) return { ok: true };
      splits.add(body.requestId);
      state.forkCalls.push({ route: "split", id: parentId, body });
      let group = state.forkGroups.find((g) => g.parentId === parentId && g.state === "open");
      if (group === undefined) {
        group = {
          id: `g-${state.forkGroups.length + 1}-${Date.now()}`,
          parentId,
          anchorKey: body.anchorKey ?? latestRowKey(state.threadViews[parentId]),
          state: "open",
          branchIds: [],
        };
        state.forkGroups.push(group);
      }
      const target = group;
      target.split = { state: "running" };
      pushForks(parentId);
      const { requestId, hint, execution } = body;
      setTimeout(() => {
        if (state.splitFailures > 0) {
          state.splitFailures -= 1;
          target.split = { state: "failed", error: MOCK_SPLIT_ERROR, requestId };
          pushForks(parentId);
          return;
        }
        delete target.split;
        splitTitles(hint).forEach((title, index) => {
          void createBranch({
            parentId,
            requestId: `${requestId}:${index}`,
            kind: "fork",
            title,
            lifecycle: "draft",
            status: { kind: "ready" },
            execution,
            view: threadView({ entries: [] }),
          });
        });
        pushForks(parentId);
      }, state.splitMs);
      return { ok: true };
    }),

    // The server runs a summary turn first (§12.3); the mock settles after `completeMs`.
    mockContractRoute("complete", async ({ body, params }) => {
      await wait();
      const threadId = String(params.id);
      state.forkCalls.push({ route: "complete", id: threadId, body });
      const group = groupOf(threadId);
      const finish = () => {
        setStatus(threadId, { kind: "done" }, "completed");
        settleGroups();
        if (group !== undefined) pushForks(group.parentId);
      };
      if (state.completeMs > 0) {
        setStatus(threadId, { kind: "completing" }, "active");
        if (group !== undefined) pushForks(group.parentId);
        setTimeout(finish, state.completeMs);
      } else finish();
      return { ok: true };
    }),

    mockContractRoute("drop", async ({ body, params }) => {
      await wait();
      const threadId = String(params.id);
      state.forkCalls.push({ route: "drop", id: threadId, body });
      const group = groupOf(threadId);
      setStatus(threadId, { kind: "dropped" }, "dropped");
      settleGroups();
      if (group !== undefined) pushForks(group.parentId);
      return { ok: true };
    }),

    mockContractRoute("cancelFork", async ({ body, params }) => {
      await wait();
      const groupId = String(params.groupId);
      state.forkCalls.push({ route: "cancelFork", id: groupId, body });
      const group = state.forkGroups.find((item) => item.id === groupId);
      if (group === undefined) return noSuchForkGroup();
      for (const id of group.branchIds) {
        const status = state.threads.find((thread) => thread.id === id)?.status.kind;
        if (status !== undefined && !SETTLED.has(status))
          setStatus(id, { kind: "dropped" }, "dropped");
      }
      group.state = "cancelled";
      pushForks(group.parentId);
      return { ok: true };
    }),

    // W10.5: a Done branch becomes active again, and a settled group opens again.
    mockContractRoute("reopen", async ({ body, params }) => {
      await wait();
      const threadId = String(params.id);
      const thread = state.threads.find((item) => item.id === threadId);
      if (thread === undefined) return noSuchThread();
      if (thread.lifecycle !== "completed") {
        return mockError({
          status: 409,
          code: "conflict",
          message: `"${thread.title}" is not done`,
        });
      }
      state.forkCalls.push({ route: "reopen", id: threadId, body });
      setStatus(threadId, { kind: "idle" }, "active");
      const group = groupOf(threadId);
      if (group === undefined) return { ok: true };
      if (group.state === "settled") group.state = "open";
      pushForks(group.parentId);
      return { ok: true };
    }),

    // W10.5 "Pull N completed now": every Done branch the parent has not pulled yet.
    mockContractRoute("pullForkGroup", async ({ body, params }) => {
      await wait();
      const groupId = String(params.groupId);
      const group = state.forkGroups.find((item) => item.id === groupId);
      if (group === undefined) return noSuchForkGroup();
      state.forkCalls.push({ route: "pullForkGroup", id: groupId, body });
      for (const id of group.branchIds) {
        const source = state.threads.find((thread) => thread.id === id);
        if (source?.status.kind !== "done") continue;
        pullSummaryInto({ state, broadcast, threadId: group.parentId, source });
      }
      pushForks(group.parentId);
      return { ok: true };
    }),
  ];
}
