/**
 * The Your-turn rows (`next.rows`): a row per thread whose status is `needs_you` or `failed`, oldest
 * activity first within a group. A thread below an archived one gets no row.
 *
 * Only these two groups are built. Core has no source for `behind-dep` (a dependency that moved is
 * not recorded), `plan` (proposed children start without
 * a review), `ready` (a ready child starts by itself) and `replaced` (no node replaces another).
 */
import type { DecisionCard } from "@pi-canopy/shared/cards/cards";
import type { ThreadId } from "@pi-canopy/shared/keys";
import { NEXT_GROUPS, type NextRow } from "@pi-canopy/shared/sync/next-rows";
import type { ThreadSummary } from "@pi-canopy/shared/threads/thread-summary";

const MAX_META_LENGTH = 200;

/** The first non-blank line, trimmed and capped. */
export function firstLine(text: string): string {
  const line =
    text
      .split("\n")
      .map((part) => part.trim())
      .find((part) => part !== "") ?? "";
  return line.length > MAX_META_LENGTH ? `${line.slice(0, MAX_META_LENGTH - 1)}…` : line;
}

/** What the card asks, in one line. */
function cardMeta(card: DecisionCard): string {
  switch (card.kind) {
    case "ask":
      return firstLine(card.question);
    case "prompt":
      return firstLine(card.prompt.title);
    case "approval":
      return firstLine(card.reason) || firstLine(card.detail);
    case "build":
      return firstLine(`Ready to build: ${card.reason}`);
    case "outsideRead":
      return firstLine(card.path);
    default: {
      const _exhaustive: never = card;
      return _exhaustive;
    }
  }
}

export function nextRows({
  summaries,
  cardsOf,
  replyOf,
}: {
  /** Every thread in scope, archived ones included. */
  readonly summaries: readonly ThreadSummary[];
  /** The thread's open cards, oldest first. */
  readonly cardsOf: (id: ThreadId) => readonly DecisionCard[];
  /** The first line of what the thread said last, when its turn finished. */
  readonly replyOf: (id: ThreadId) => string;
}): NextRow[] {
  const byId = new Map(summaries.map((summary) => [summary.id, summary]));
  const isBelowArchived = ({ parentId }: ThreadSummary): boolean => {
    const parent = parentId === null ? undefined : byId.get(parentId);
    return parent !== undefined && (parent.archived || isBelowArchived(parent));
  };
  /** The group and the meta line; undefined for a thread that is nobody's turn. */
  const placeOf = ({ id, status }: ThreadSummary) => {
    if (status.kind === "failed") {
      return { group: "failed", meta: firstLine(status.reason) } as const;
    }
    if (status.kind !== "needs_you") return undefined;
    if (status.cause === "turn_finished") {
      return { group: "needs-you", meta: replyOf(id) } as const;
    }
    const [card] = cardsOf(id);
    return { group: "needs-you", meta: card === undefined ? "" : cardMeta(card) } as const;
  };
  return summaries
    .flatMap((summary): NextRow[] => {
      const place = placeOf(summary);
      if (place === undefined || isBelowArchived(summary)) return [];
      const { id: threadId, shortId, number, nodeLabel, rootId, title, lastActivityAt } = summary;
      return [{ ...place, threadId, shortId, number, nodeLabel, rootId, title, lastActivityAt }];
    })
    .toSorted(
      (a, b) =>
        NEXT_GROUPS.indexOf(a.group) - NEXT_GROUPS.indexOf(b.group) ||
        a.lastActivityAt - b.lastActivityAt,
    );
}
