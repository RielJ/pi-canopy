/**
 * Tree workflow C5a: builds the node {@link Messaging} service from the live projection, the plan
 * store, the run tracker and the Harness. Routing and delivery rules live in
 * `journal/messaging/`; this file only answers their questions about threads.
 */
import type { Context } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai";
import type { ConversationId, Harness } from "@earendil-works/pi-durable";
import type { ModelRef } from "@pi-canopy/shared/threads/run-settings";
import { askReviewer } from "@/features/checks/manual-review";
import type { AskTracker } from "@/features/journal/messaging/ask-tracker";
import { NodeAskSignal } from "@/features/journal/messaging/ask-signal";
import {
  type CheapAnswer,
  CHEAP_SYSTEM_PROMPT,
  cheapAnswerPrompt,
  parseCheapReply,
} from "@/features/journal/messaging/cheap-answer";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import {
  createMessaging,
  type DriverHooks,
  type IdleAttention,
  type Messaging,
  type NodeState,
} from "@/features/journal/messaging/messaging";
import type { RouteNode, RouteView } from "@/features/journal/messaging/routing";
import {
  driverTreesOf,
  type PiDriverTrees,
  type PiHeadRef,
} from "@/features/feature-roots/driver-trees";
import { ThreadDocs } from "@/features/threads/thread-docs";
import type { OpenAskKey } from "@/features/journal/messaging/ask-signal";
import type { OpenAsk as RuntimeOpenAsk } from "@/features/threads/lifecycle/derive-status";
import type { TakeDigest } from "@/features/journal/digest";
import type { JournalStore } from "@/features/journal/journal-store";
import type { PlanStore } from "@/features/plans/plan-store";
import type { ThreadProjection } from "@/features/threads/views/projection";
import { liveShortIds, shortIdOf } from "@/features/threads/views/short-ids";
import { waitingTreeOf } from "@/features/threads/views/views";
import type { RosterEntry } from "../canopy-context";
import { ownsOf, ownsViewOf } from "../owns-guard";

function inside(path: string, owned: string): boolean {
  return path === owned || path.startsWith(`${owned}/`);
}

/** A pi HEAD as routing sees it: a tree of its own, with no parent. */
function piNode(head: PiHeadRef): RouteNode {
  return { id: head.id, title: head.title, rootId: head.id, parentId: null };
}

/**
 * The {@link RouteView} over the projection, the plan store and the journal. `piHeads`: the pi
 * trees drivers launched, which a driver names like its thread trees (option1-rewrite slice 39f).
 */
export function routeViewOf(input: {
  readonly projection: Pick<ThreadProjection, "thread" | "threads">;
  readonly plans: () => Pick<PlanStore, "get"> | undefined;
  readonly journal: () => JournalStore | undefined;
  readonly piHeads?: () => PiDriverTrees | undefined;
}): RouteView {
  const { projection } = input;
  const piHead = (id: string) => input.piHeads?.()?.head(id);
  const live = (id: string) => {
    const found = projection.thread(id);
    return found === undefined || found.doc.deletedAt !== undefined ? undefined : found;
  };
  const node = (found: NonNullable<ReturnType<typeof live>>): RouteNode => ({
    id: found.id,
    title: found.doc.title,
    rootId: found.doc.rootId,
    parentId: found.doc.parentId,
    ...(found.doc.waitsOn === undefined ? {} : { waitsOn: found.doc.waitsOn }),
  });
  return {
    thread: (id) => {
      const found = live(id);
      if (found !== undefined) return node(found);
      const head = piHead(id);
      return head === undefined ? undefined : piNode(head);
    },
    // A dropped node left the tree: it answers nothing and owns nothing, so no one may name it.
    members: (rootId) =>
      projection
        .threads()
        .filter(
          ({ doc }) =>
            doc.deletedAt === undefined && doc.lifecycle !== "dropped" && doc.rootId === rootId,
        )
        .map(node),
    shortId: (id) => shortIdOf(liveShortIds(projection), id),
    ownsOf: (id) => {
      const found = live(id);
      if (found === undefined) return [];
      return ownsOf(ownsViewOf(projection, input.plans()), { ...found.doc, id });
    },
    driverOf: (rootId) => {
      const driverId = live(rootId)?.doc.featureOf;
      const driver = driverId === undefined ? undefined : live(driverId);
      return driver === undefined ? undefined : node(driver);
    },
    treesOf: (driverId) => [
      ...driverTreesOf(projection, driverId)
        .filter(({ doc }) => doc.lifecycle !== "dropped")
        .map(node),
      ...(input.piHeads?.()?.headsOf(driverId) ?? []).map(piNode),
    ],
    endedOf: (rootId) => {
      const ended = piHead(rootId)?.ended;
      if (ended !== undefined) return { kind: ended };
      const doc = live(rootId)?.doc;
      if (doc === undefined) return undefined;
      // The root itself has no plan: the nodes the plan's Launch created carry it.
      const launched = projection
        .threads()
        .find((thread) => thread.doc.rootId === rootId && thread.doc.planId !== undefined);
      const planId = launched?.doc.planId === undefined ? {} : { planId: launched.doc.planId };
      if (doc.closed !== undefined) return { kind: "closed", ...planId };
      if (doc.mergeState === "merged") return { kind: "merged", ...planId };
      if (doc.featureDone !== undefined) return { kind: "done", ...planId };
      return undefined;
    },
    async lastChangedBy(rootId, path) {
      const store = input.journal();
      if (store === undefined) return undefined;
      const commits = await store.query({ rootId, types: ["commit"] });
      for (let i = commits.length - 1; i >= 0; i -= 1) {
        const entry = commits[i];
        if (entry?.type !== "commit") continue;
        if (entry.files.some((file) => inside(file, path) || inside(path, file))) {
          return entry.nodeId;
        }
      }
      return undefined;
    },
  };
}

/**
 * What an idle node waits for. A node in a tree that waits for another tree (multi-tree Grow
 * FR-W4) waits for nothing a message can give it, so a message to it is a passive write.
 */
export function attentionOf(
  projection: Pick<ThreadProjection, "thread" | "status">,
  threadId: string,
): IdleAttention {
  const found = projection.thread(threadId);
  if (found !== undefined && waitingTreeOf(projection, found) !== undefined) return "other";
  return idleAttentionOf(projection.status(threadId));
}

/**
 * What an idle node waits for, from its derived status. Only an agent's own stop counts as waiting
 * on you: an `approval` or a merge conflict needs the user to act, not a message, and a node that
 * never ran (`ready`, `behind_dep`, ...) starts by its own rules.
 */
export function idleAttentionOf(status: ThreadStatus | undefined): IdleAttention {
  if (status === undefined) return "other";
  switch (status.kind) {
    case "needs_you":
      return status.cause === "ask_user" || status.cause === "turn_finished"
        ? "waits_on_you"
        : "other";
    case "idle":
      return "idle";
    case "archived":
    case "dropped":
    case "done":
    case "completing":
    case "checking":
    case "checks_queued":
    case "waiting_on_node":
    case "waiting_on_parent":
    case "building":
    case "discussing":
    case "splitting":
    case "merged":
    case "queued":
    case "failed":
    case "waiting":
    case "waiting_on_sibling":
    case "behind_dep":
    case "ready":
      return "other";
  }
}

export function createNodeMessaging(input: {
  readonly harness: Pick<Harness, "signal">;
  readonly projection: Pick<ThreadProjection, "thread" | "threads" | "status">;
  readonly plans: () => Pick<PlanStore, "get"> | undefined;
  readonly journal: () => JournalStore | undefined;
  readonly asks: AskTracker;
  /** Whether the thread's run is active now. */
  readonly running: (threadId: string) => boolean;
  readonly digest?: TakeDigest;
  readonly cheapAnswer?: CheapAnswer;
  readonly openReplyConversation?: (request: {
    nodeId: string;
    askId: string;
  }) => Promise<ConversationId | undefined>;
  readonly context: Context;
  readonly timeoutMs?: number;
  /** FR-I10 for asks to a driver: a project's driver wave cap. Absent or undefined: no cap. */
  readonly waveCap?: (projectId: string) => Promise<number | undefined>;
  /** The pi trees drivers launched; read per message, since the pi feature is composed later. */
  readonly piHeads?: () => PiDriverTrees | undefined;
}): Messaging {
  const { projection, context } = input;
  const state = (threadId: string): NodeState => {
    const found = projection.thread(threadId);
    if (found === undefined || found.doc.deletedAt !== undefined) return "gone";
    if (found.doc.lifecycle === "completed" || found.doc.lifecycle === "dropped") return "done";
    return input.running(threadId) ? "running" : "idle";
  };
  const drivers: DriverHooks = {
    async capReason(driverId) {
      const driver = projection.thread(driverId);
      const projectId =
        driver === undefined ? undefined : projection.thread(driver.doc.rootId)?.doc.projectId;
      const cap = projectId === undefined ? undefined : await input.waveCap?.(projectId);
      const waves = driver?.doc.waves ?? 0;
      if (cap === undefined || waves < cap) return undefined;
      return `the driver used its ${cap} waves; your next message to it resets the count`;
    },
    async countWave(tx, driverId) {
      const found = projection.thread(driverId);
      if (found === undefined) return;
      const row = await tx.doc(ThreadDocs, driverId, found.doc);
      row.waves = (row.waves ?? 0) + 1;
    },
    async reopen(tx, rootId) {
      const found = projection.thread(rootId);
      if (found === undefined) return;
      const row = await tx.doc(ThreadDocs, rootId, found.doc);
      delete row.featureDone;
    },
  };
  return createMessaging({
    view: routeViewOf(input),
    drivers,
    piHeads: {
      isHead: (id) => input.piHeads?.()?.head(id) !== undefined,
      deliver: async (message) => {
        const pi = input.piHeads?.();
        if (pi === undefined) throw new Error("pi trees are not ready");
        await pi.deliver(message);
      },
    },
    asks: input.asks,
    journal: input.journal,
    state,
    attention: (threadId) => attentionOf(projection, threadId),
    conversationOf: (threadId) => projection.thread(threadId)?.conversationId,
    buildRequestOf: (threadId) => projection.thread(threadId)?.doc.build?.requestId,
    signal: (task, key, value) => input.harness.signal(task, NodeAskSignal, key, value, context),
    ...(input.digest === undefined ? {} : { digest: input.digest }),
    ...(input.cheapAnswer === undefined ? {} : { cheapAnswer: input.cheapAnswer }),
    ...(input.openReplyConversation === undefined
      ? {}
      : { openReplyConversation: input.openReplyConversation }),
    context,
    ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
  });
}

/**
 * The production {@link CheapAnswer}: one call with no tools and no history on the recipient's
 * model, as K8a's reviewer does. There is no small-model setting yet.
 */
export function createModelCheapAnswer(
  models: Pick<Models, "getModel" | "completeSimple">,
  modelOf: (threadId: string) => ModelRef | undefined,
): CheapAnswer {
  return async (input) => {
    const ref = modelOf(input.threadId);
    if (ref === undefined) return { kind: "unknown" };
    const reply = await askReviewer(models, ref, CHEAP_SYSTEM_PROMPT, cheapAnswerPrompt(input));
    return parseCheapReply(reply, input.records);
  };
}

/**
 * The active runs that hold a build slot: a run parked on an ask holds no invocation, so it leaves
 * its slot free (tree workflow C5a).
 */
export function slotHoldingRuns(
  active: Iterable<string>,
  isParked: (threadId: string) => boolean,
): string[] {
  return [...active].filter((threadId) => !isParked(threadId));
}

/** C5a: the brief's tree roster for `threadId`, in id order so it stays the same across turns. */
export function rosterOf(view: RouteView, threadId: string): RosterEntry[] {
  const self = view.thread(threadId);
  if (self === undefined) return [];
  const byId = (a: RouteNode, b: RouteNode) =>
    Number(a.id) - Number(b.id) || a.id.localeCompare(b.id);
  const tree = view
    .members(self.rootId)
    .filter((node) => node.id !== threadId)
    .sort(byId)
    .map((node): RosterEntry => ({ id: node.id, title: node.title, owns: view.ownsOf(node.id) }));
  // Multi-tree Grow FR-X4: a HEAD sees its driver and the driver's other trees; a driver its trees.
  const head = (node: RouteNode): RosterEntry => ({
    id: node.id,
    title: node.title,
    owns: [],
    scope: "tree",
    waitsOn: (node.waitsOn ?? []).map((id) => view.thread(id)?.title ?? id),
  });
  const driver = self.id === self.rootId ? view.driverOf(self.rootId) : undefined;
  const heads = driver === undefined ? view.treesOf(threadId) : view.treesOf(driver.id);
  const others = heads
    .filter((node) => node.rootId !== self.rootId)
    .sort(byId)
    .map(head);
  const lead: RosterEntry[] =
    driver === undefined ? [] : [{ id: driver.id, title: driver.title, owns: [], scope: "driver" }];
  return [...tree, ...lead, ...others];
}

/**
 * C5b: the open ask as the thread's runtime carries it, for Waiting on B and Waiting on parent.
 * A parent-stage ask counts as waiting on the parent even when the asker's parent is not `to`
 * (the guards can route it one level higher).
 */
export function runtimeOpenAsk(
  open: OpenAskKey | undefined,
  titleOf: (id: string) => string | undefined,
): RuntimeOpenAsk | null {
  if (open === undefined) return null;
  const title = (id: string) => titleOf(id) ?? id;
  const view = {
    askId: open.askId,
    question: open.question,
    kind: open.kind,
    toId: open.to,
    toTitle: title(open.to),
  };
  if (open.stage === "node") return { to: "node", nodeId: open.to, title: view.toTitle, view };
  return {
    to: "parent",
    handedOverFrom: open.via === undefined ? null : title(open.via),
    view,
  };
}
