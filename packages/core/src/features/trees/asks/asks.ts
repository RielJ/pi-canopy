/**
 * Where a question goes and how its answer comes back.
 *
 * - A node that is not running yet, is done or dropped is skipped. The question goes to its parent
 *   instead, and past the head to the user.
 * - A node that waits on other nodes, or on the user's answer to a card, is asked, and stays parked
 *   while it answers. So two nodes can wait on each other; the reminder below ends that when one
 *   does not reply.
 * - A node whose turn is held for the user cannot read the question yet, so a free node above it is
 *   asked instead. When none is free, the question waits for the held turn to end.
 * - The node that got it is reminded once when it goes quiet without a reply; the next time, the
 *   question moves to the user.
 * - The user can answer any open ask. The first answer wins.
 * - The node that asked can withdraw its question, also when it is with the user.
 * - A question that moved on, was answered or ended is taken back from a node it did not reach yet.
 */
import type { AskKind } from "@pi-canopy/shared/cards/cards";
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import {
  ALREADY_ANSWERED,
  ALREADY_WITHDRAWN,
  conflict,
  NOT_YOURS,
  notFound,
  type WithdrawResult,
} from "../cards/answer-card";
import type { NodeWaits } from "../cards/node-waits";
import type { ChildNotes } from "../children/child-notes";
import { isWithin } from "../children/subtree";
import {
  answerToAskText,
  canopyNote,
  nodeName,
  type NodeRef,
  questionText,
} from "../messages/node-texts";
import type { ThreadRecords } from "../records/thread-records";
import type { NodeOutbox } from "../sessions/node-outbox";
import type { NodeSessions } from "../sessions/node-sessions";
import type { AskStore, StoredAsk } from "./ask-store";

export type ReplyResult = { readonly ok: true } | { readonly ok: false; readonly error: string };

export interface Asks {
  /** Stores the ask and posts it to who answers. `to` null: the user. For use inside a batch. */
  send(ask: {
    readonly threadId: ThreadId;
    readonly to: ThreadId | null;
    readonly kind: AskKind;
    readonly question: string;
  }): StoredAsk;
  /** A node's answer. For use inside a batch. */
  reply(args: {
    readonly askId: string;
    readonly answer: string;
    readonly by: ThreadId;
  }): ReplyResult;
  /** A node takes back its own question. For use inside a batch. */
  withdraw(args: { readonly askId: string; readonly by: ThreadId }): WithdrawResult;
  /**
   * The user's answer, from the page of `from`: the node that asked or one above it. Does nothing
   * when it is already answered. Throws an `ApiRouteError` when it cannot be answered.
   */
  answerAsUser(args: {
    readonly askId: string;
    readonly answer: string;
    readonly from: ThreadId;
  }): void;
  /** The nodes were removed. Their own asks end, and the ones they had to answer move on. */
  dropped(ids: readonly ThreadId[]): void;
  /** `told`: the node still owes an answer, and a reminder for it waits in the outbox. */
  chaseWhenQuiet(threadId: ThreadId): Promise<"told" | "open">;
  /** Whether the node still has to answer something. */
  owesAnswer(threadId: ThreadId): boolean;
}

export function createAsks({
  records,
  store,
  waits,
  outbox,
  sessions,
  notes,
  advance,
}: {
  records: Pick<ThreadRecords, "batch" | "getThread" | "getTree">;
  store: AskStore;
  waits: Pick<NodeWaits, "isTurnHeld">;
  outbox: Pick<NodeOutbox, "isPending" | "post" | "withdraw">;
  sessions: Pick<NodeSessions, "isQuiet">;
  notes: Pick<ChildNotes, "count">;
  /** The node waits for one thing less. */
  advance: (node: { readonly threadId: ThreadId; readonly treeId: TreeId }) => void;
}): Asks {
  const refOf = (id: ThreadId): NodeRef => records.getThread(id) ?? { id, title: "a node" };

  /** The first node from `start` up that can answer `askerId`; null for the user. */
  function answererFrom(start: ThreadId | null, askerId: ThreadId): ThreadId | null {
    let held: ThreadId | null = null;
    for (let at = start; at !== null;) {
      const thread = records.getThread(at);
      if (thread === undefined) break;
      if (at !== askerId && thread.lifecycle === "active") {
        if (!waits.isTurnHeld(at)) return at;
        held ??= at;
      }
      at = thread.parentId;
    }
    return held;
  }

  const questionKey = (askId: string, to: ThreadId): string => `ask:${askId}:${to}`;

  /** Takes the question back from the node in `to`, when it did not reach that one yet. */
  function takeBack({ id, to }: StoredAsk): void {
    if (to !== null) outbox.withdraw(questionKey(id, to));
  }

  /** Tells the node in `to` about the question. The user sees it as a card. */
  function deliver(ask: StoredAsk): void {
    if (ask.to === null) return;
    outbox.post({
      key: questionKey(ask.id, ask.to),
      threadId: ask.to,
      text: questionText({
        from: refOf(ask.threadId),
        handedFrom: ask.handedFrom === null ? null : refOf(ask.handedFrom),
        question: ask.question,
        askId: ask.id,
      }),
    });
  }

  function close(ask: StoredAsk, args: { answer: string; by: ThreadId | null; from: ThreadId }) {
    takeBack(ask);
    store.answer({ id: ask.id, ...args });
    outbox.post({
      key: `ask-answer:${ask.id}`,
      threadId: ask.threadId,
      text: answerToAskText({
        by: args.by === null ? null : refOf(args.by),
        question: ask.question,
        answer: args.answer,
      }),
    });
  }

  return {
    send({ threadId, to, kind, question }) {
      const answerer = answererFrom(to, threadId);
      const ask = store.open({
        threadId,
        kind,
        question,
        to: answerer,
        handedFrom: answerer === to ? null : to,
      });
      deliver(ask);
      return ask;
    },

    reply({ askId, answer, by }) {
      const ask = store.get(askId);
      if (ask === undefined || ask.lastNode !== by) {
        return { ok: false, error: `No question with the id "${askId}" was sent to you.` };
      }
      if (ask.state.kind === "answered") {
        return { ok: false, error: ALREADY_ANSWERED };
      }
      if (ask.state.kind === "withdrawn") {
        return { ok: false, error: "This question was withdrawn; it needs no answer." };
      }
      close(ask, { answer, by, from: by });
      return { ok: true };
    },

    withdraw({ askId, by }) {
      const ask = store.get(askId);
      if (ask === undefined) return { ok: false, error: `No question has the id "${askId}".` };
      if (ask.threadId !== by) return { ok: false, error: NOT_YOURS };
      if (ask.state.kind === "answered") return { ok: false, error: ALREADY_ANSWERED };
      if (ask.state.kind === "withdrawn") return { ok: false, error: ALREADY_WITHDRAWN };
      takeBack(ask);
      store.withdrawAsk(ask.id);
      return { ok: true };
    },

    answerAsUser({ askId, answer, from }) {
      const ask = store.get(askId);
      const asker = ask === undefined ? undefined : records.getThread(ask.threadId);
      if (
        ask === undefined ||
        asker === undefined ||
        !isWithin({ records, id: ask.threadId, ancestorId: from })
      ) {
        throw notFound(`No ask ${askId} in thread ${from}`);
      }
      if (ask.state.kind === "answered") return;
      if (ask.state.kind === "withdrawn") throw conflict("This question was withdrawn.");
      if (records.getTree(asker.treeId)?.closed !== null) {
        throw conflict("This tree is closed. Reopen it to answer.");
      }
      records.batch(() => close(ask, { answer, by: null, from }));
      advance({ threadId: asker.id, treeId: asker.treeId });
    },

    dropped(ids) {
      for (const id of ids) {
        for (const ask of store.list({ threadId: id }))
          if (ask.state.kind === "open") takeBack(ask);
        store.withdraw(id);
      }
      for (const id of ids) {
        for (const ask of store.openTo(id)) {
          const to = answererFrom(id, ask.threadId);
          takeBack(ask);
          store.move(ask.id, { to, handedFrom: ask.handedFrom ?? id });
          const moved = store.get(ask.id);
          if (moved !== undefined) deliver(moved);
        }
      }
    },

    owesAnswer: (threadId) => store.openTo(threadId).length > 0,

    async chaseWhenQuiet(threadId) {
      /** What it must answer, while nothing but its session can keep it busy. */
      const owed = (): readonly StoredAsk[] => {
        const thread = records.getThread(threadId);
        if (thread === undefined || records.getTree(thread.treeId)?.closed !== null) return [];
        if (outbox.isPending(threadId) || waits.isTurnHeld(threadId)) return [];
        return store.openTo(threadId);
      };
      if (owed().length === 0) return "open";
      const before = records.getThread(threadId)?.messageCount;
      if (!(await sessions.isQuiet(threadId))) return "open";
      return records.batch(() => {
        if (records.getThread(threadId)?.messageCount !== before) return "open";
        // A reminder would restart a node the user stopped.
        const isStopped = notes.count(threadId, "aborted") > 0;
        const remind: StoredAsk[] = [];
        for (const ask of owed()) {
          if (ask.isReminded || isStopped) {
            takeBack(ask);
            store.move(ask.id, { to: null, handedFrom: ask.handedFrom ?? threadId });
          } else {
            store.setReminded(ask.id);
            remind.push(ask);
          }
        }
        const [first] = remind;
        if (first === undefined) return "open";
        const list = remind.map((ask) => {
          const [firstLine] = ask.question.split("\n", 1);
          return `- \`${ask.id}\` from ${nodeName(refOf(ask.threadId))}: ${firstLine}`;
        });
        outbox.post({
          key: `ask-reminder:${threadId}:${first.id}`,
          threadId,
          text: canopyNote(
            `Your turn ended, and these questions still wait for your answer:\n\n` +
              `${list.join("\n")}\n\nAnswer each with \`reply\`, also when you do not know. A ` +
              "question you leave open goes to the user.",
          ),
        });
        return "told";
      });
    },
  };
}
