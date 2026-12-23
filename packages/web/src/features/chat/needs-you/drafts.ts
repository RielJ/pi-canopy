/**
 * The Needs-you dock's items and the answers the user picked but has not sent yet (pi-kit NY-1,
 * NY-2). A draft is an unsent `CardAnswer`; an ask takes a `text` one. Pure functions.
 */
import type { AskCard, AnswerableCard, CardAnswer } from "@pi-canopy/shared/cards/cards";
import type {
  AnsweredNeedsYouItem,
  NeedsYouNode,
  NeedsYouView,
} from "@pi-canopy/shared/needs-you/needs-you";

/** A card the dock can answer. Only a head asks where to build, and the dock shows nodes below one. */
export type DockCard = AskCard | Exclude<AnswerableCard, { kind: "build" }>;
export type DockItem = { node: NeedsYouNode; askedAt: number; card: DockCard };
/** One tab: a node and its open asks, oldest first. */
export type DockGroup = { node: NeedsYouNode; items: DockItem[] };
/** Unsent answers by card key. */
export type Drafts = ReadonlyMap<string, CardAnswer>;

/**
 * The open asks of the nodes below `threadId`, one group per node, in the order each node first
 * asked. The thread's own asks are left out: the stepper in place of its composer has them.
 */
export function dockGroups(view: NeedsYouView, threadId: string): DockGroup[] {
  const groups = new Map<string, DockGroup>();
  for (const { node, askedAt, card } of view.open) {
    if (node.threadId === threadId || card.kind === "outsideRead") continue;
    if (card.kind === "build") continue;
    const group = groups.get(node.threadId) ?? { node, items: [] };
    group.items.push({ node, askedAt, card });
    groups.set(node.threadId, group);
  }
  return [...groups.values()];
}

/** The answered asks of the nodes below `threadId`, oldest first. */
export function answeredBelow(view: NeedsYouView, threadId: string): AnsweredNeedsYouItem[] {
  return view.answered.filter(({ node }) => node.threadId !== threadId);
}

/** The node as the page names it: `run card › peek panel`. */
export const nodePath = ({ viaTitles, title }: NeedsYouNode): string =>
  [...viaTitles, title].join(" › ");

/** The answer to send for a draft; undefined while it says nothing yet. */
export function readyAnswer(draft: CardAnswer | undefined): CardAnswer | undefined {
  if (draft === undefined) return undefined;
  switch (draft.kind) {
    case "text": {
      const text = draft.text.trim();
      return text === "" ? undefined : { kind: "text", text };
    }
    case "select":
      return draft.choices.length === 0 ? undefined : draft;
    case "approval": {
      const { note, ...decision } = draft;
      const reason = note?.trim() ?? "";
      return draft.approve || reason === "" ? decision : { ...decision, note: reason };
    }
    case "confirm":
    case "build":
    case "reject":
      return draft;
    default: {
      const exhaustive: never = draft;
      return exhaustive;
    }
  }
}

export type ReadyItem = { item: DockItem; answer: CardAnswer };

/** The items with an answer to send, with that answer. */
export function readyItems(items: readonly DockItem[], drafts: Drafts): ReadyItem[] {
  return items.flatMap((item) => {
    const answer = readyAnswer(drafts.get(item.card.key));
    return answer === undefined ? [] : [{ item, answer }];
  });
}

/** "Send", "Send 1 of 3" or "Send all 3": what the button sends of the node's asks. */
export function sendLabel(ready: number, total: number): string {
  if (ready === 0 || total === 1) return "Send";
  return ready < total ? `Send ${ready} of ${total}` : `Send all ${total}`;
}
