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
  type IdleAttention,
  type Messaging,
  type NodeState,
} from "@/features/journal/messaging/messaging";
import type { RouteView } from "@/features/journal/messaging/routing";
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

/** The {@link RouteView} over the projection, the plan store and the journal. */
export function routeViewOf(input: {
  readonly projection: Pick<ThreadProjection, "thread" | "threads">;
  readonly plans: () => Pick<PlanStore, "get"> | undefined;
  readonly journal: () => JournalStore | undefined;
}): RouteView {
  const { projection } = input;
  const live = (id: string) => {
    const found = projection.thread(id);
    return found === undefined || found.doc.deletedAt !== undefined ? undefined : found;
  };
  const node = (found: NonNullable<ReturnType<typeof live>>) => ({
    id: found.id,
    title: found.doc.title,
    rootId: found.doc.rootId,
    parentId: found.doc.parentId,
  });
  return {
    thread: (id) => {
      const found = live(id);
      return found === undefined ? undefined : node(found);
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
      return ownsOf(ownsViewOf(projection, input.plans()), { id, planId: found.doc.planId });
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
}): Messaging {
  const { projection, context } = input;
  const state = (threadId: string): NodeState => {
    const found = projection.thread(threadId);
    if (found === undefined || found.doc.deletedAt !== undefined) return "gone";
    if (found.doc.lifecycle === "completed" || found.doc.lifecycle === "dropped") return "done";
    return input.running(threadId) ? "running" : "idle";
  };
  return createMessaging({
    view: routeViewOf(input),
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
  return view
    .members(self.rootId)
    .filter((node) => node.id !== threadId)
    .sort((a, b) => Number(a.id) - Number(b.id) || a.id.localeCompare(b.id))
    .map((node) => ({ id: node.id, title: node.title, owns: view.ownsOf(node.id) }));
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
