/**
 * What a node and the ones below it ask the user: every card, and the asks that went to the user.
 * An ask between two nodes is not in it, unless the user answered it in the other node's place.
 */
import type { AnswerableCard, CardAnswer, Grant } from "@pi-canopy/shared/cards/cards";
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import type {
  AnsweredNeedsYouItem,
  NeedsYouNode,
  NeedsYouView,
  OpenNeedsYouItem,
} from "@pi-canopy/shared/needs-you/needs-you";
import type { AskStore, StoredAsk } from "../asks/ask-store";
import { answerText } from "../cards/answer-card";
import type { CardStore, StoredCard } from "../cards/card-store";
import { askCard } from "../cards/node-waits";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";

export interface NeedsYou {
  /** The view of a node, itself included; undefined for an unknown thread. */
  view(id: ThreadId): NeedsYouView | undefined;
  /** How many open items each node's view has, for the nodes of a tree that have any. */
  openCounts(treeId: TreeId): ReadonlyMap<ThreadId, number>;
}

/** An item before its node is described from the page it is shown on. */
type Entry =
  | { readonly threadId: ThreadId; readonly open: Omit<OpenNeedsYouItem, "node"> }
  | { readonly threadId: ThreadId; readonly answered: Omit<AnsweredNeedsYouItem, "node"> };

function cardAnswer(
  card: AnswerableCard,
  answer: CardAnswer,
): { text: string; grant?: Grant; note?: string } {
  const text = answerText(card, answer);
  if (answer.kind !== "approval") return { text };
  const { grant, note } = answer;
  return {
    text,
    ...(grant === undefined ? {} : { grant }),
    ...(note === undefined ? {} : { note }),
  };
}

function cardEntry({ threadId, card, createdAt: askedAt, state }: StoredCard): Entry[] {
  switch (state.kind) {
    case "withdrawn":
      return [];
    case "open":
      return [{ threadId, open: { askedAt, card } }];
    case "answered": {
      const answer = {
        ...cardAnswer(card, state.answer),
        answeredAt: state.at,
        answeredFrom: state.from,
      };
      return [{ threadId, answered: { askedAt, card, answer } }];
    }
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
}

export function createNeedsYou({
  records,
  cards,
  asks,
}: {
  records: Pick<ThreadRecords, "getThread" | "listThreads">;
  cards: Pick<CardStore, "list">;
  asks: Pick<AskStore, "list">;
}): NeedsYou {
  const titleOf = (id: ThreadId): string => records.getThread(id)?.title || id;

  function askEntry(ask: StoredAsk): Entry[] {
    const { threadId, createdAt: askedAt, state } = ask;
    const card = askCard(ask, titleOf);
    if (state.kind === "open" && ask.to === null) return [{ threadId, open: { askedAt, card } }];
    if (state.kind === "answered" && state.by === null) {
      const answer = { text: state.answer, answeredAt: state.at, answeredFrom: state.from };
      return [{ threadId, answered: { askedAt, card, answer } }];
    }
    return [];
  }

  const entriesOf = (treeId: TreeId): Entry[] => [
    ...cards.list({ treeId }).flatMap(cardEntry),
    ...asks.list({ treeId }).flatMap(askEntry),
  ];

  /** The node and the ones above it, up to the head. */
  function lineOf(byId: ReadonlyMap<ThreadId, ThreadRecord>, id: ThreadId): ThreadRecord[] {
    const line: ThreadRecord[] = [];
    for (let at = byId.get(id); at !== undefined;) {
      line.push(at);
      at = at.parentId === null ? undefined : byId.get(at.parentId);
    }
    return line;
  }

  const threadsOf = (treeId: TreeId): ReadonlyMap<ThreadId, ThreadRecord> =>
    new Map(records.listThreads({ treeId, archived: true }).map((thread) => [thread.id, thread]));

  return {
    view(id) {
      const treeId = records.getThread(id)?.treeId;
      if (treeId === undefined) return undefined;
      const byId = threadsOf(treeId);
      /** The node as this page names it; undefined when it is not below the page's node. */
      const nodeOf = (threadId: ThreadId): NeedsYouNode | undefined => {
        const line = lineOf(byId, threadId);
        const top = line.findIndex((thread) => thread.id === id);
        const [node] = line;
        if (node === undefined || top === -1) return undefined;
        const via = line.slice(1, Math.max(top, 1)).toReversed();
        return { threadId, title: node.title, viaTitles: via.map((thread) => thread.title) };
      };
      const view: NeedsYouView = { open: [], answered: [] };
      for (const entry of entriesOf(treeId)) {
        const node = nodeOf(entry.threadId);
        if (node === undefined) continue;
        if ("open" in entry) view.open.push({ node, ...entry.open });
        else view.answered.push({ node, ...entry.answered });
      }
      view.open.sort((a, b) => a.askedAt - b.askedAt);
      view.answered.sort((a, b) => a.askedAt - b.askedAt);
      return view;
    },

    openCounts(treeId) {
      const byId = threadsOf(treeId);
      const counts = new Map<ThreadId, number>();
      for (const entry of entriesOf(treeId)) {
        if (!("open" in entry)) continue;
        for (const { id } of lineOf(byId, entry.threadId))
          counts.set(id, (counts.get(id) ?? 0) + 1);
      }
      return counts;
    },
  };
}
