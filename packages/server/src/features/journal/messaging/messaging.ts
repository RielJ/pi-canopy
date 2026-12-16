/**
 * Tree workflow C5a: the node messaging service behind `ask`, `reply` and `send`
 * (plan section 2, "Talking to other nodes"; the cheap pass and Done-node replies are C5b).
 *
 * - An ask to the user (`to: "you"`, a `product`/`secret`/`permission` kind, or a question that
 *   asks for a credential or outside access) ends the turn, as `ask_user` does.
 * - An ask to a node posts the question on it (steered into a running node, one turn of an idle
 *   one) and parks the asker's call on a `canopy.node_ask` key for {@link ASK_TIMEOUT_MS}. A Done or
 *   parked recipient, or the fourth ask to one node in a build request, sends it to the parent.
 * - At the timeout the ask goes to the asker's parent and the call parks again, without a deadline.
 *   The parent or the first recipient may answer; a later answer from the other one becomes a send.
 *   While the recipient waits on the user (its own `ask_user`), the timer starts over instead: it
 *   usually relays the question, and its answer should come back through `reply`.
 * - `reply` signals the parked call, whose tool result becomes the answer. A reply to a closed ask
 *   (answered, handed over and answered, or cancelled) is passed on as a `send`.
 * - `send` writes a journal entry, and every node that is not Done also gets it in its
 *   conversation: steered into a running node; as input that starts a turn when an ancestor wrote
 *   to an idle node, or when a late answer reaches an asker that waits on the user; otherwise as a
 *   passive write its next turn reads, which keeps its Needs you. A Done node reads it only if
 *   reopened, in its digest (C3).
 * - A message from the user to a parked node cancels its ask ({@link Messaging.cancel}).
 *
 * Every write takes an id from the tool call, so a replayed call posts nothing twice.
 */
import type { Context } from "@earendil-works/chord/context";
import type {
  ConversationId,
  SignalResult,
  SubmissionDraft,
  TaskId,
  ToolExecutionApi,
  Tx,
} from "@earendil-works/pi-durable";
import {
  type AskKind,
  type AskTarget,
  JOURNAL_TEXT_MAX,
  type JournalEntry,
} from "@pi-canopy/shared/journal/journal";
import {
  ASK_TIMEOUT_MS,
  type AskArgs,
  ASKS_PER_PAIR,
  askerOf,
  askIdOf,
  type AskAnsweredDetails,
  type MessageTarget,
  type UserAskDetails,
} from "@pi-canopy/shared/journal/messaging";
import { entryText } from "@pi-canopy/shared/journal/recall";
import {
  CHILD_QUESTION_ENTRY_KIND,
  type ChildQuestionEntryData,
  NODE_MESSAGE_ENTRY_KIND,
  QUESTION_ANSWERED_ENTRY_KIND,
  type QuestionAnsweredEntryData,
  type NodeMessageEntryData,
} from "@pi-canopy/shared/threads/transcript-entries";
import { type TakeDigest, withDigest } from "../digest";
import { appendJournalEntry, type JournalStore } from "../journal-store";
import {
  KEY_QUESTION_MAX,
  NodeAskSignal,
  nodeAskKey,
  AskCheckpointSchema,
  type OpenAskKey,
  OpenAskKeySchema,
} from "./ask-signal";
import type { AskTracker, OpenAsk } from "./ask-tracker";
import {
  type CheapAnswer,
  type CheapMemo,
  CheapMemoSchema,
  type CheapVerdict,
  RECORD_TYPES,
  searchRecords,
} from "./cheap-answer";
import { replyForOf } from "./reply-for";
import { asksBack, cycleWith, resolveTarget, type RouteView, userOnlyReason } from "./routing";

/** Request-id prefix of a question posted on a node (tree metrics read it as a `question` turn). */
export const ASK_REQUEST_PREFIX = "child-question:";

/** Before C5a, a parent's `answer_child` input; tree metrics still classify older turns by it. */
export const LEGACY_ANSWER_REQUEST_PREFIX = "parent-answer:";

/** How long a reply waits for its ask's park to reach the task graph. */
export const REPLY_WAIT_MS = 3000;

/** Request-id prefix of a `send` steered into a node or waking it (a `message` turn). */
export const SEND_REQUEST_PREFIX = "node-send:";

/** Where a node is, for delivery. A node parked on its own ask is read from the ask tracker. */
export type NodeState = "done" | "running" | "idle" | "gone";

/**
 * What an idle node waits for, from its derived status: `waits_on_you` when it asked the user or
 * finished a turn for them (Needs you, `ask_user` or `turn_finished`); `idle` when it ran and waits
 * on nothing; `other` for anything a message must not start (not started yet, behind a dependency,
 * failed, a merge conflict, a reached budget).
 */
export type IdleAttention = "waits_on_you" | "idle" | "other";

export type MessagingDeps = {
  readonly view: RouteView;
  readonly asks: AskTracker;
  readonly journal: () => JournalStore | undefined;
  readonly state: (threadId: string) => NodeState;
  /** Read only for an idle node. Absent: every idle node is `other`. */
  readonly attention?: (threadId: string) => IdleAttention;
  readonly conversationOf: (threadId: string) => ConversationId | undefined;
  /** The thread's latest build request id; asks per pair are counted per build request. */
  readonly buildRequestOf: (threadId: string) => string | undefined;
  /** Delivers a signal outside a tool call (the user's cancel). */
  readonly signal: (
    task: TaskId,
    key: string,
    value: { kind: "answer" | "cancelled"; from: string; text: string },
  ) => Promise<SignalResult>;
  readonly digest?: TakeDigest;
  /**
   * A reply-only fork of a Done node's conversation (C5b): only `reply` and `branch_read`, no
   * worktree, and a `canopy.replyFor` doc naming the node. Absent or undefined: an ask to a Done
   * node goes to its parent.
   */
  readonly openReplyConversation?: (input: {
    readonly nodeId: string;
    readonly askId: string;
  }) => Promise<ConversationId | undefined>;
  /** The cheap pass's model call (C5b). Absent: asks between nodes skip the model step. */
  readonly cheapAnswer?: CheapAnswer;
  /** Multi-tree Grow FR-X1, FR-X2: what a message between a driver and its trees changes. */
  readonly drivers?: DriverHooks;
  /**
   * Option1-rewrite slice 39f: the pi trees drivers launched. A driver's `send` to one of their
   * HEADs goes through the pi engine; `ask` refuses them. Absent: no node is on pi.
   */
  readonly piHeads?: {
    isHead(id: string): boolean;
    deliver(input: {
      readonly headId: string;
      readonly requestId: string;
      readonly text: string;
    }): Promise<void>;
  };
  readonly context: Context;
  readonly timeoutMs?: number;
};

export type DriverHooks = {
  /** Why an ask to `driverId` goes to the user instead: its waves reached the cap (FR-I10). */
  capReason(driverId: string): Promise<string | undefined>;
  /** In the commit that wakes `driverId` with an ask: the wake counts as a wave. */
  countWave(tx: Tx, driverId: string): Promise<void>;
  /** In the commit that delivers the driver's message to a Done HEAD: the feature reopens. */
  reopen(tx: Tx, rootId: string): Promise<void>;
};

type Api = Pick<
  ToolExecutionApi,
  | "commit"
  | "conversation"
  | "readSignal"
  | "memo"
  | "now"
  | "callId"
  | "conversationId"
  | "snapshot"
>;

/** What an `ask` call does next. */
export type AskOutcome =
  | { readonly kind: "error"; readonly text: string }
  | { readonly kind: "you"; readonly text: string; readonly details: UserAskDetails }
  | { readonly kind: "park"; readonly key: OpenAskKey; readonly until: number | undefined }
  | {
      readonly kind: "answered";
      readonly text: string;
      /** Who answered; absent for a cancelled ask. */
      readonly details?: AskAnsweredDetails;
    };

export type ToolText = { readonly ok: boolean; readonly text: string };

export type Messaging = {
  /** A fresh `ask` call. */
  ask(input: { readonly args: AskArgs; readonly api: Api }): Promise<AskOutcome>;
  /** An `ask` call woken from its park: answered, cancelled, or timed out. */
  resume(input: { readonly checkpoint: unknown; readonly api: Api }): Promise<AskOutcome>;
  reply(input: {
    readonly askId: string;
    readonly answer: string;
    readonly api: Api;
  }): Promise<ToolText>;
  send(input: {
    readonly to: MessageTarget;
    readonly text: string;
    readonly api: Api;
  }): Promise<ToolText>;
  /** The user wrote to `threadId`: its open ask, if any, ends now. */
  cancel(threadId: string): Promise<void>;
  /**
   * C5b: the user answers `threadId`'s open ask `askId` in the recipient's place. False when that
   * ask is no longer open (answered, cancelled, or another ask by now).
   */
  answerAsUser(input: {
    readonly threadId: string;
    readonly askId: string;
    readonly answer: string;
  }): Promise<boolean>;
};

/** The `from` of a signal the user sent: their cancel or their answer. */
export const FROM_USER = "you";

const USER_RESULT =
  "The user sees your question. Stop here and do not answer it yourself; their reply arrives as the next message.";

function clip(text: string, max = JOURNAL_TEXT_MAX): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1)}…`;
}

export function createMessaging(deps: MessagingDeps): Messaging {
  const { view, asks, context } = deps;
  const timeoutMs = deps.timeoutMs ?? ASK_TIMEOUT_MS;

  const title = (id: string): string => view.thread(id)?.title ?? id;
  const ref = (id: string): string => `"${title(id)}" (thread:${view.shortId(id)})`;
  const answeredBy = (id: string): AskAnsweredDetails["answeredBy"] => ({
    kind: "node",
    threadId: id,
    shortId: view.shortId(id),
    title: title(id),
  });
  const parentOf = (id: string): string | null => view.thread(id)?.parentId ?? null;
  /** True when `nodeId` is the HEAD of one of `driverId`'s trees. */
  const drives = (driverId: string, nodeId: string): boolean => {
    const node = view.thread(nodeId);
    return node !== undefined && node.id === node.rootId && view.driverOf(node.id)?.id === driverId;
  };
  /** FR-X2: the driver's message to its Done HEAD reopens the feature. */
  const reopens = (from: string, target: string): boolean =>
    drives(from, target) && view.endedOf(target)?.kind === "done";

  /** The first node from `start` up its parents that can take a question now, skipping `skip`. */
  function deliverable(start: string | null, skip: string): string | undefined {
    const seen = new Set<string>();
    for (let id = start; id !== null && !seen.has(id); id = parentOf(id)) {
      seen.add(id);
      if (id === skip) continue;
      const state = deps.state(id);
      if (state === "done" || state === "gone") continue;
      if (asks.open(id) !== undefined) continue;
      return id;
    }
    return undefined;
  }

  async function asksInPair(asker: string, recipient: string): Promise<number> {
    const store = deps.journal();
    const rootId = view.thread(asker)?.rootId;
    if (store === undefined || rootId === undefined) return 0;
    const prefix = `q/${asker}/${deps.buildRequestOf(asker) ?? "-"}/`;
    const entries = await store.query({ rootId, nodeIds: [asker], types: ["question"] });
    return entries.filter(
      (entry) =>
        entry.type === "question" &&
        entry.id.startsWith(prefix) &&
        entry.to.kind === "node" &&
        entry.to.nodeId === recipient,
    ).length;
  }

  function questionEntry(input: {
    asker: string;
    callId: string;
    askId: string;
    kind: AskKind;
    to: AskTarget;
    question: string;
    at: number;
  }): JournalEntry | undefined {
    const rootId = view.thread(input.asker)?.rootId;
    if (rootId === undefined) return undefined;
    return {
      id: `q/${input.asker}/${deps.buildRequestOf(input.asker) ?? "-"}/${input.callId}`,
      rootId,
      nodeId: input.asker,
      at: input.at,
      type: "question",
      askId: input.askId,
      kind: input.kind,
      to: input.to,
      text: clip(input.question),
    };
  }

  function toUser(askId: string, question: string, reason?: string): AskOutcome {
    return {
      kind: "you",
      text: reason === undefined ? USER_RESULT : `This went to the user: ${reason}. ${USER_RESULT}`,
      details: {
        routedTo: "you",
        askId,
        question,
        ...(reason === undefined ? {} : { reason }),
      },
    };
  }

  /** Posts `key`'s question on `key.to`, with the journal entry when there is one, in one commit. */
  async function post({
    api,
    key,
    question,
    note,
    entry,
    replyIn,
  }: {
    api: Api;
    key: OpenAskKey;
    question: string;
    note: string | undefined;
    entry: JournalEntry | undefined;
    replyIn: ConversationId | undefined;
  }): Promise<boolean> {
    const conversationId = replyIn ?? deps.conversationOf(key.to);
    const conversation =
      conversationId === undefined ? undefined : await api.conversation(conversationId, context);
    if (conversation === undefined) return false;
    const lines = [
      `[Question from ${ref(key.from)}, kind ${key.kind}, ask id ${key.askId}]`,
      ...(note === undefined ? [] : [note]),
      "",
      question,
      "",
      `Answer it with reply({ askId: "${key.askId}", answer }). The answer goes straight back to ` +
        "the asker. Do not ask a question in it; if you cannot answer, say what you know and who " +
        "might.",
      ...(replyIn === undefined
        ? []
        : [
            "",
            "You are Done: this is a read-only copy of your conversation. Read your branch with " +
              "branch_read({ path }); you cannot change code. If code must change, say so in the " +
              "answer, and your parent decides on a reopen.",
          ]),
    ];
    const shown = {
      fromThreadId: key.from,
      title: title(key.from),
      summary: question,
      askId: key.askId,
    } satisfies ChildQuestionEntryData;
    // A reply fork has no transcript of its own: the Done node's chat shows the question.
    const home = replyIn === undefined ? undefined : deps.conversationOf(key.to);
    // FR-X1: an ask that wakes the asker's driver counts as one of its waves.
    const wave = drives(key.to, key.from) && deps.state(key.to) !== "running";
    await api.commit(async (tx) => {
      if (wave) await deps.drivers?.countWave(tx, key.to);
      if (entry !== undefined) await appendJournalEntry(tx, entry);
      await conversation.submit(tx, {
        type: "input",
        content: lines.join("\n"),
        whenBusy: "steer",
        onAbort: "keep",
        requestId: `${ASK_REQUEST_PREFIX}${key.to}:${key.askId}`,
        entry: { kind: CHILD_QUESTION_ENTRY_KIND, data: shown },
      } satisfies SubmissionDraft);
      // After the submit: it reads tables, and that must come before the first table write.
      if (home !== undefined) {
        await tx.appendEntry(home, { kind: CHILD_QUESTION_ENTRY_KIND, data: shown });
      }
    }, context);
    return true;
  }

  async function parkOn({
    api,
    candidate,
    question,
    note,
    entry,
    memo,
    replyIn,
  }: {
    api: Api;
    candidate: OpenAskKey;
    question: string;
    note: string | undefined;
    entry: JournalEntry | undefined;
    memo: string;
    replyIn?: ConversationId | undefined;
  }): Promise<AskOutcome> {
    // A rerun after a crash posts to the same node, whatever changed meanwhile.
    const key = OpenAskKeySchema.parse(await api.memo(memo, candidate, context));
    if (!(await post({ api, key, question, note, entry, replyIn }))) {
      return toUser(key.askId, question, `${title(key.to)} could not be reached`);
    }
    return {
      kind: "park",
      key,
      until: key.stage === "node" ? api.now() + timeoutMs : undefined,
    };
  }

  /** True when `ancestor` is `id`'s parent, or that parent's parent, up to the root. */
  function isAncestor(ancestor: string, id: string): boolean {
    const seen = new Set<string>();
    for (let up = parentOf(id); up !== null && !seen.has(up); up = parentOf(up)) {
      if (up === ancestor) return true;
      seen.add(up);
    }
    return false;
  }

  /**
   * How a message reaches `target`, a node that is not Done. A running node gets it steered in,
   * unless it is parked on its own ask. An idle node is woken by an ancestor (its lead decides
   * what it does next) when it ran and waits on nothing or waits on the user, and by a late answer
   * when it waits on the user, since that answer is what it waits for. Otherwise the message waits
   * for the node's next turn.
   */
  function deliveryOf(input: {
    from: string;
    target: string;
    lateAnswer: boolean;
  }): "steer" | "wake" | "wait" {
    const { from, target } = input;
    if (deps.state(target) === "running") {
      return asks.open(target) === undefined ? "steer" : "wait";
    }
    if (reopens(from, target)) return "wake";
    const attention = deps.attention?.(target) ?? "other";
    // FR-X2: a driver is above its HEADs, so its message wakes an idle HEAD as a parent's does.
    const fromAbove = isAncestor(from, target) || drives(from, target);
    if (attention === "waits_on_you" && (fromAbove || input.lateAnswer)) return "wake";
    if (attention === "idle" && fromAbove) return "wake";
    return "wait";
  }

  /** The submission that puts a message in the recipient's conversation. */
  function messageDraft(input: {
    from: string;
    content: string;
    text: string;
    entryId: string;
    delivery: "steer" | "wake" | "wait";
    now: number;
  }): SubmissionDraft {
    const data = { fromThreadId: input.from, title: title(input.from), summary: input.text };
    const requestId = `${SEND_REQUEST_PREFIX}${input.entryId}`;
    switch (input.delivery) {
      case "steer":
      case "wake":
        return {
          type: "input",
          content: input.content,
          whenBusy: "steer",
          // A steer must not start a run: the node went idle meanwhile, so the message waits.
          ...(input.delivery === "steer" ? { whenIdle: "reject" as const } : {}),
          onAbort: "keep",
          requestId,
          entry: { kind: NODE_MESSAGE_ENTRY_KIND, data: data satisfies NodeMessageEntryData },
        };
      case "wait":
        return {
          type: "write",
          requestId: `${requestId}:wait`,
          entry: {
            kind: NODE_MESSAGE_ENTRY_KIND,
            model: [{ role: "user", content: input.content, timestamp: input.now }],
            data: { ...data, passive: true } satisfies NodeMessageEntryData,
          },
        };
    }
  }

  async function sendText(input: {
    from: string;
    to: MessageTarget;
    text: string;
    entryId: string;
    api: Api;
    /** A reply to an ask that closed first: it wakes an asker that waits on the user. */
    lateAnswer?: boolean;
  }): Promise<ToolText> {
    const { from, api } = input;
    const resolved = await resolveTarget(view, from, input.to);
    if (resolved.kind === "unknown") return { ok: false, text: resolved.message };
    const rootId = view.thread(from)?.rootId;
    if (rootId === undefined) return { ok: false, text: "This thread is not a tree node." };
    const to: AskTarget =
      resolved.kind === "you" ? { kind: "you" } : { kind: "node", nodeId: resolved.id };
    const entry = (delivered: boolean): JournalEntry => ({
      id: input.entryId,
      rootId,
      nodeId: from,
      at: api.now(),
      type: "send",
      to,
      text: clip(input.text),
      ...(delivered ? { delivered: true as const } : {}),
    });
    const stored = async (): Promise<void> => {
      await api.commit(async (tx) => {
        await appendJournalEntry(tx, entry(false));
      }, context);
    };
    if (resolved.kind === "you") {
      await stored();
      return { ok: true, text: "Stored in the journal; the user sees it." };
    }
    const target = resolved.id;
    const piHeads = deps.piHeads;
    if (piHeads?.isHead(target) === true) {
      // The pi outbox applies a request id once, so a replayed call queues nothing new.
      await piHeads.deliver({
        headId: target,
        requestId: `${SEND_REQUEST_PREFIX}${input.entryId}`,
        text: `[Message from ${ref(from)}]\n\n${input.text}`,
      });
      await api.commit(async (tx) => {
        await appendJournalEntry(tx, entry(true));
      }, context);
      return {
        ok: true,
        text: `Delivered to ${ref(target)}; it acts on it now, or after its current step.`,
      };
    }
    const state = deps.state(target);
    const conversationId = deps.conversationOf(target);
    const conversation =
      state === "done" || state === "gone" || conversationId === undefined
        ? undefined
        : await api.conversation(conversationId, context);
    if (conversation === undefined) {
      await stored();
      return state === "done" || state === "gone"
        ? {
            ok: true,
            text: `Stored in the journal. ${ref(target)} is Done: it reads it only if it is reopened.`,
          }
        : { ok: true, text: `Stored in the journal. ${ref(target)} reads it at its next turn.` };
    }
    let delivery = deliveryOf({ from, target, lateAnswer: input.lateAnswer === true });
    const reopen = reopens(from, target);
    const message = `[Message from ${ref(from)}]\n\n${input.text}`;
    // A woken turn ends with the journal digest, as every server-sent turn does (C3).
    const content =
      delivery === "wake" ? withDigest(message, (await deps.digest?.(target)) ?? "") : message;
    const deliver = async (): Promise<void> => {
      await api.commit(async (tx) => {
        await appendJournalEntry(tx, entry(true));
        if (reopen) await deps.drivers?.reopen(tx, target);
        const draft = messageDraft({
          from,
          content,
          text: input.text,
          entryId: input.entryId,
          delivery,
          now: api.now(),
        });
        await conversation.submit(tx, draft);
      }, context);
    };
    try {
      await deliver();
    } catch (error) {
      // Only a steer can be refused: the node went idle meanwhile, so the message waits.
      if (delivery !== "steer") throw error;
      delivery = "wait";
      await deliver();
    }
    switch (delivery) {
      case "steer":
        return { ok: true, text: `Delivered to ${ref(target)} after its current step.` };
      case "wake":
        return { ok: true, text: `Delivered to ${ref(target)}; it runs a turn to act on it.` };
      case "wait":
        return {
          ok: true,
          text: `Delivered to ${ref(target)}; it reads it at its next turn, which this message does not start.`,
        };
    }
  }

  /**
   * The ask `askId` when its asker has not parked yet: the question reached the replier in the
   * asker's call, before the park. Skipped when the asker waits on another ask or `askId` was
   * already answered, so a late reply does not wait.
   */
  async function justPosted(askId: string): Promise<OpenAsk | undefined> {
    const asker = askerOf(askId);
    const rootId = asker === undefined ? undefined : view.thread(asker)?.rootId;
    if (asker === undefined || rootId === undefined || asks.open(asker) !== undefined) {
      return undefined;
    }
    const answered = await deps.journal()?.query({ rootId, types: ["answer"] });
    if (answered?.some((entry) => entry.type === "answer" && entry.askId === askId)) {
      return undefined;
    }
    return asks.waitFor(askId, REPLY_WAIT_MS);
  }

  /** The reply-only fork a Done `nodeId` answers in, opened once per ask call (memoized). */
  async function replyConversation(
    api: Api,
    nodeId: string,
    askId: string,
  ): Promise<ConversationId | undefined> {
    const memoName = "canopy.ask.replyIn";
    const memoized = await api.memo<ConversationId>(memoName, context);
    if (memoized !== undefined) return memoized;
    const opened = await deps.openReplyConversation?.({ nodeId, askId }).catch(() => undefined);
    if (opened === undefined) return undefined;
    return api.memo<ConversationId>(memoName, opened, context);
  }

  /**
   * The cheap pass (C5b): a journal search over the recipient's records, then one model call only
   * when the search found something. The verdict is memoized on the call, so a replay asks the
   * model nothing. `undefined`: the question goes on to the recipient.
   */
  async function cheapPass(input: {
    api: Api;
    asker: string;
    recipient: string;
    question: string;
  }): Promise<CheapVerdict> {
    const { api, asker, recipient, question } = input;
    const memoName = "canopy.ask.cheap";
    const memoized = await api.memo<CheapMemo>(memoName, context);
    if (memoized !== undefined) return CheapMemoSchema.parse(memoized);
    const rootId = view.thread(asker)?.rootId;
    const store = deps.journal();
    if (deps.cheapAnswer === undefined || rootId === undefined || store === undefined) {
      return { kind: "unknown" };
    }
    const entries = await store.query({ rootId, nodeIds: [recipient], types: [...RECORD_TYPES] });
    const hits = searchRecords(
      entries.filter((entry) => entry.nodeId === recipient),
      question,
    );
    // No record could answer: no model call, and nothing to memoize (the search is cheap to rerun).
    if (hits.length === 0) return { kind: "unknown" };
    const records = hits.map((entry) => ({ id: entry.id, text: entryText(entry) }));
    let verdict: CheapVerdict;
    try {
      verdict = await deps.cheapAnswer({
        threadId: recipient,
        recipientTitle: title(recipient),
        question,
        records,
      });
    } catch {
      verdict = { kind: "unknown" };
    }
    return CheapMemoSchema.parse(await api.memo<CheapMemo>(memoName, verdict, context));
  }

  return {
    async ask({ args, api }) {
      const asker = String(api.conversationId);
      const askId = askIdOf(asker, api.callId);
      const at = api.now();
      const own = asks.open(asker);
      if (own !== undefined && own.askId !== askId) {
        return { kind: "error", text: "You already wait on an ask. Ask one question at a time." };
      }
      const reason = userOnlyReason(args.kind, args.question);
      const resolved =
        reason === undefined
          ? await resolveTarget(view, asker, args.to)
          : ({ kind: "you" } as const);
      if (resolved.kind === "unknown") return { kind: "error", text: resolved.message };
      if (resolved.kind === "node" && deps.piHeads?.isHead(resolved.id) === true) {
        return {
          kind: "error",
          text: `${ref(resolved.id)} runs on pi and takes no ask. Use send; its HEAD answers with a message.`,
        };
      }
      if (resolved.kind === "you") {
        const entry = questionEntry({
          asker,
          callId: api.callId,
          askId,
          kind: args.kind,
          to: { kind: "you" },
          question: args.question,
          at,
        });
        if (entry !== undefined) {
          await api.commit(async (tx) => {
            await appendJournalEntry(tx, entry);
          }, context);
        }
        return toUser(askId, args.question, reason);
      }
      const recipient = resolved.id;
      const toDriver = drives(recipient, asker);
      if (toDriver) {
        const capped = await deps.drivers?.capReason(recipient);
        if (capped !== undefined) return toUser(askId, args.question, capped);
      }
      const cycle = cycleWith(asks.all(), asker, recipient);
      if (cycle !== undefined) {
        return {
          kind: "error",
          text:
            `${ref(cycle.from)} is waiting on you for: ${cycle.question}\n` +
            `Answer it first with reply({ askId: "${cycle.askId}", answer }).`,
        };
      }
      const entry = questionEntry({
        asker,
        callId: api.callId,
        askId,
        kind: args.kind,
        to: { kind: "node", nodeId: recipient },
        question: args.question,
        at,
      });
      if (args.escalate !== true) {
        const cheap = await cheapPass({ api, asker, recipient, question: args.question });
        if (cheap.kind === "answer") {
          // The recipient is not woken, but its chat still shows the question and this answer.
          const home = deps.conversationOf(recipient);
          await api.commit(async (tx) => {
            if (home !== undefined) {
              await tx.appendEntry(home, {
                kind: CHILD_QUESTION_ENTRY_KIND,
                data: {
                  fromThreadId: asker,
                  title: title(asker),
                  summary: args.question,
                  askId,
                } satisfies ChildQuestionEntryData,
              });
              await tx.appendEntry(home, {
                kind: QUESTION_ANSWERED_ENTRY_KIND,
                data: {
                  askId,
                  answer: cheap.text,
                  source: cheap.source,
                } satisfies QuestionAnsweredEntryData,
              });
            }
            if (entry !== undefined) {
              await appendJournalEntry(tx, entry);
              await appendJournalEntry(tx, {
                id: `a/${askId}/cheap`,
                rootId: entry.rootId,
                nodeId: recipient,
                at,
                type: "answer",
                askId,
                text: clip(cheap.text),
                source: cheap.source,
              });
            }
          }, context);
          return {
            kind: "answered",
            text:
              `[Answer from the records of ${ref(recipient)}, quoting ${cheap.source}; ${title(recipient)} was not woken]\n\n` +
              `${cheap.text}\n\n` +
              "If this is not enough, ask again with escalate: true and say what was missing.",
            details: { answeredBy: answeredBy(recipient), fromRecords: true, answer: cheap.text },
          };
        }
      }
      let target: string | undefined = recipient;
      let note: string | undefined;
      let replyIn: ConversationId | undefined;
      const overCap = (await asksInPair(asker, recipient)) >= ASKS_PER_PAIR;
      // A Done node answers from a reply-only fork: it is not reopened and gets no worktree.
      if (!overCap && deps.state(recipient) === "done") {
        replyIn = await replyConversation(api, recipient, askId);
      }
      if (overCap) {
        const up = recipient === parentOf(asker) ? parentOf(recipient) : parentOf(asker);
        target = deliverable(up, asker);
        note = `It went to you because ${ref(asker)} already asked ${ref(recipient)} ${ASKS_PER_PAIR} times.`;
      } else if (replyIn === undefined && deliverable(recipient, asker) !== recipient) {
        const busy = deps.state(recipient) === "done" ? "is Done" : "is waiting on an ask itself";
        // Above a driver is its Improve tree, which answers nothing for a HEAD: the user does.
        target = toDriver ? undefined : deliverable(parentOf(recipient), asker);
        note = `It went to you because ${ref(recipient)} ${busy}.`;
      }
      if (target === undefined) {
        return toUser(askId, args.question, "no node in the tree can take it now");
      }
      if (target !== recipient && cycleWith(asks.all(), asker, target) !== undefined) {
        return toUser(askId, args.question, "every node that could answer is waiting");
      }
      const key: OpenAskKey = {
        askId,
        from: asker,
        to: target,
        stage: target === recipient ? "node" : "parent",
        ...(target === recipient ? {} : { via: recipient }),
        kind: args.kind,
        question: clip(args.question, KEY_QUESTION_MAX),
      };
      return parkOn({
        api,
        candidate: key,
        question: args.question,
        note,
        entry,
        memo: "canopy.ask",
        replyIn,
      });
    },

    async resume({ checkpoint, api }) {
      const parsed = AskCheckpointSchema.safeParse(checkpoint);
      if (!parsed.success) return { kind: "error", text: "This ask lost its state; ask again." };
      const { key, until } = parsed.data;
      const state = await api.readSignal(NodeAskSignal, nodeAskKey(key), context);
      if (state !== undefined && "value" in state) {
        const value = state.value;
        if (value.kind === "cancelled") {
          return {
            kind: "answered",
            text: "Your ask was cancelled: the user wrote to you. Their message comes next; follow it.",
          };
        }
        const digest = (await deps.digest?.(key.from)) ?? "";
        return {
          kind: "answered",
          text: withDigest(
            `[Answer from ${value.from === FROM_USER ? "the user" : ref(value.from)}]\n\n${value.text}`,
            digest,
          ),
          details: {
            answeredBy: value.from === FROM_USER ? { kind: "you" } : answeredBy(value.from),
            answer: value.text,
          },
        };
      }
      // Woken early, or a parent-stage ask (no deadline): only an answer or a cancel ends it.
      if (until === undefined || api.now() < until) return { kind: "park", key, until };
      // The recipient waits on the user, most likely to relay this question: the timer starts over.
      // The timed-out key expired, so the new wait gets the next round's key.
      if (deps.state(key.to) === "idle" && deps.attention?.(key.to) === "waits_on_you") {
        const next = { ...key, round: (key.round ?? 0) + 1 };
        return { kind: "park", key: next, until: api.now() + timeoutMs };
      }
      // The timeout: the ask goes up, and the call parks again without a deadline.
      const up = key.to === parentOf(key.from) ? parentOf(key.to) : parentOf(key.from);
      const next = deliverable(up, key.from);
      if (next === undefined) {
        return toUser(key.askId, key.question, `${title(key.to)} did not answer in time`);
      }
      const minutes = Math.round(timeoutMs / 60_000);
      return parkOn({
        api,
        candidate: { ...key, to: next, stage: "parent", via: key.to },
        question: key.question,
        note: `It went to ${ref(key.to)} first, who has not answered in ${minutes} minutes.`,
        entry: undefined,
        memo: "canopy.ask.handover",
      });
    },

    async reply({ askId, answer, api }) {
      // A Done node's reply fork answers as that node.
      const forNode = await replyForOf(api, api.conversationId, context);
      const inFork = forNode !== undefined;
      const replier = forNode ?? String(api.conversationId);
      if (asksBack(answer)) {
        return {
          ok: false,
          text: "A reply cannot ask a question. Answer what you can; ask separately afterwards.",
        };
      }
      const open = asks.byAskId(askId) ?? (await justPosted(askId));
      if (open !== undefined) {
        if (open.to !== replier && open.via !== replier) {
          return { ok: false, text: "That ask is not addressed to you." };
        }
        const rootId = view.thread(open.from)?.rootId;
        const result = await api.commit(async (tx) => {
          // The signal reads the task, so it goes before the commit's first write.
          const delivered = await tx.signal(open.task, NodeAskSignal, open.key, {
            kind: "answer",
            from: replier,
            text: answer,
          });
          // A Done node's reply fork: the node's own chat gets the answer under its question.
          const home = inFork ? deps.conversationOf(replier) : undefined;
          if (delivered === "delivered" && home !== undefined) {
            await tx.appendEntry(home, {
              kind: QUESTION_ANSWERED_ENTRY_KIND,
              data: { askId, answer } satisfies QuestionAnsweredEntryData,
            });
          }
          if (delivered === "delivered" && rootId !== undefined) {
            await appendJournalEntry(tx, {
              id: `a/${askId}/${replier}`,
              rootId,
              nodeId: replier,
              at: api.now(),
              type: "answer",
              askId,
              text: clip(answer),
            });
          }
          return delivered;
        }, context);
        if (result === "delivered" || result === "duplicate") {
          return { ok: true, text: `Answer delivered. ${ref(open.from)} continues with it.` };
        }
      }
      const asker = askerOf(askId);
      if (asker === undefined || view.thread(asker) === undefined) {
        return { ok: false, text: `No ask ${askId}.` };
      }
      const passed = await sendText({
        from: replier,
        to: asker,
        text: `Late answer to your ask ${askId}:\n\n${answer}`,
        entryId: `late/${askId}/${replier}/${api.callId}`,
        api,
        lateAnswer: true,
      });
      return passed.ok
        ? {
            ok: true,
            text: `That ask was already answered, handed over or cancelled, so your answer went to ${ref(asker)} as a message. ${passed.text}`,
          }
        : passed;
    },

    async send({ to, text, api }) {
      const from = String(api.conversationId);
      return sendText({ from, to, text, entryId: `s/${from}/${api.callId}`, api });
    },

    async cancel(threadId) {
      const open = asks.open(threadId);
      if (open === undefined) return;
      await deps.signal(open.task, open.key, { kind: "cancelled", from: FROM_USER, text: "" });
    },

    async answerAsUser({ threadId, askId, answer }) {
      const open = asks.open(threadId);
      if (open?.askId !== askId) return false;
      const result = await deps.signal(open.task, open.key, {
        kind: "answer",
        from: FROM_USER,
        text: answer,
      });
      // `duplicate`: answered already (a double click), which is what the user wanted.
      return result === "delivered" || result === "duplicate";
    },
  };
}
