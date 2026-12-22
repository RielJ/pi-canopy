/**
 * The Your-turn rows (`next.rows`): a row per thread whose status is `needs_you`, oldest activity
 * first within a group. A thread below an archived one gets no row.
 *
 * Only the `needs-you` group is built. Core has no source for `failed` (a failed turn is not
 * recorded), `behind-dep` (nor is a dependency that moved), `plan` (proposed children start without
 * a review), `ready` (a ready child starts by itself) and `replaced` (no node replaces another).
 */
import type { DecisionCard } from "@pi-canopy/shared/cards/cards";
import type { ThreadId } from "@pi-canopy/shared/keys";
import { NEXT_GROUPS, type NextRow } from "@pi-canopy/shared/sync/next-rows";
import type { ThreadSummary } from "@pi-canopy/shared/threads/thread-summary";

const MAX_META_LENGTH = 200;

/** The first non-blank line, trimmed and capped. */
function firstLine(text: string): string {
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
}: {
  /** Every thread in scope, archived ones included. */
  readonly summaries: readonly ThreadSummary[];
  /** The thread's open cards, oldest first. */
  readonly cardsOf: (id: ThreadId) => readonly DecisionCard[];
}): NextRow[] {
  const byId = new Map(summaries.map((summary) => [summary.id, summary]));
  const isBelowArchived = ({ parentId }: ThreadSummary): boolean => {
    const parent = parentId === null ? undefined : byId.get(parentId);
    return parent !== undefined && (parent.archived || isBelowArchived(parent));
  };
  return summaries
    .filter((summary) => summary.status.kind === "needs_you" && !isBelowArchived(summary))
    .map((summary): NextRow => {
      const [card] = cardsOf(summary.id);
      return {
        group: "needs-you",
        threadId: summary.id,
        shortId: summary.shortId,
        rootId: summary.rootId,
        title: summary.title,
        lastActivityAt: summary.lastActivityAt,
        meta: card === undefined ? "" : cardMeta(card),
      };
    })
    .toSorted(
      (a, b) =>
        NEXT_GROUPS.indexOf(a.group) - NEXT_GROUPS.indexOf(b.group) ||
        a.lastActivityAt - b.lastActivityAt,
    );
}
