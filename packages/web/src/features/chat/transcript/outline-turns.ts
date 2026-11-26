import type { OutlineItem } from "./transcript-model";

/** One turn of the outline: the user's line, then the reply and its headings, which can fold. */
export type OutlineTurn = {
  readonly head: OutlineItem;
  readonly children: readonly OutlineItem[];
};

/**
 * Groups the outline's lines into turns. Each user line starts one; a line with no user line
 * above it (a reply that opens the thread) heads a turn of its own.
 */
export function outlineTurns(items: readonly OutlineItem[]): OutlineTurn[] {
  const turns: { head: OutlineItem; children: OutlineItem[] }[] = [];
  for (const item of items) {
    const current = turns.at(-1);
    if (item.kind === "user" || current === undefined) {
      turns.push({ head: item, children: [] });
    } else {
      current.children.push(item);
    }
  }
  return turns;
}

/** The turn whose lines include `id`, by its head's id. */
export function turnOf(turns: readonly OutlineTurn[], id: string | undefined): string | undefined {
  if (id === undefined) return undefined;
  return turns.find((turn) => turn.head.id === id || turn.children.some((item) => item.id === id))
    ?.head.id;
}

/**
 * The turns shown open: the one the reader is in, unless they closed it, plus any they opened by
 * hand. `overrides` maps a turn's head id to the reader's choice.
 */
export function openTurns(
  turns: readonly OutlineTurn[],
  activeId: string | undefined,
  overrides: ReadonlyMap<string, boolean>,
): Set<string> {
  const active = turnOf(turns, activeId);
  const open = new Set<string>();
  for (const { head } of turns) {
    if (overrides.get(head.id) ?? head.id === active) open.add(head.id);
  }
  return open;
}
