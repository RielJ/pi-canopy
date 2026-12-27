import { ShellIdSchema } from "@pi-canopy/shared/shells/shell";
import { z } from "zod";

/**
 * Terminals' panes (sessions spec §5.7): at most two rows of two. Pure functions; every one returns
 * the layout it was given when nothing changes. The URL names the focused pane's content.
 */

/** What a pane shows. A layout holds each thread and shell once, and one new session at most. */
const PaneContentSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("new") }),
  z.object({
    kind: z.literal("thread"),
    rootId: z.string().min(1),
    threadId: z.string().min(1),
  }),
  z.object({ kind: z.literal("shell"), shellId: ShellIdSchema }),
]);
export type PaneContent = z.infer<typeof PaneContentSchema>;
export type ThreadContent = Extract<PaneContent, { kind: "thread" }>;

const PaneItemSchema = z.object({ id: z.string().min(1), content: PaneContentSchema });
export type PaneItem = z.infer<typeof PaneItemSchema>;

const PaneRowSchema = z.object({
  id: z.string().min(1),
  panes: z.array(PaneItemSchema).min(1).max(2),
});

export const PaneLayoutSchema = z
  .object({
    rows: z.array(PaneRowSchema).min(1).max(2),
    focusedId: z.string(),
    /** The focused pane covers the others. */
    isZoomed: z.boolean(),
    /** Percent of its row (a pane) or of the height (a row), by id; absent until the user drags. */
    sizes: z.record(z.string(), z.number()),
  })
  .refine(({ rows, focusedId }) =>
    rows.some((row) => row.panes.some((pane) => pane.id === focusedId)),
  );
export type PaneLayout = z.infer<typeof PaneLayoutSchema>;

export type Direction = "left" | "down" | "up" | "right";

export const MAX_PANES = 4;
const PANES_PER_ROW = 2;

export function panesOf(layout: {
  readonly rows: readonly z.infer<typeof PaneRowSchema>[];
}): readonly PaneItem[] {
  return layout.rows.flatMap((row) => row.panes);
}

export function focusedPane(layout: PaneLayout): PaneItem | undefined {
  return panesOf(layout).find((pane) => pane.id === layout.focusedId);
}

/** A thread is the same content whichever session it is listed under: that can change. */
export function isSameContent(a: PaneContent, b: PaneContent): boolean {
  if (a.kind === "thread") return b.kind === "thread" && a.threadId === b.threadId;
  if (a.kind === "shell") return b.kind === "shell" && a.shellId === b.shellId;
  return b.kind === "new";
}

function singlePane(content: PaneContent): PaneLayout {
  return {
    rows: [{ id: "row-1", panes: [{ id: "pane-1", content }] }],
    focusedId: "pane-1",
    isZoomed: false,
    sizes: {},
  };
}

/** The first of `prefix-1`, `prefix-2`, … that is not taken. */
function freeId(prefix: string, taken: readonly { readonly id: string }[]): string {
  let number = 1;
  while (taken.some(({ id }) => id === `${prefix}-${number}`)) number += 1;
  return `${prefix}-${number}`;
}

export function setContent(layout: PaneLayout, id: string, content: PaneContent): PaneLayout {
  return {
    ...layout,
    rows: layout.rows.map((row) => ({
      ...row,
      panes: row.panes.map((pane) => (pane.id === id ? { ...pane, content } : pane)),
    })),
  };
}

/** Focusing another pane ends the zoom, as in tmux. */
export function focusPane(layout: PaneLayout, id: string): PaneLayout {
  if (id === layout.focusedId || !panesOf(layout).some((pane) => pane.id === id)) return layout;
  return { ...layout, focusedId: id, isZoomed: false };
}

/** The user went to `content`: the pane that has it gets the focus, else the focused pane shows it. */
export function showContent(layout: PaneLayout | undefined, content: PaneContent): PaneLayout {
  if (layout === undefined) return singlePane(content);
  const holder = panesOf(layout).find((pane) => isSameContent(pane.content, content));
  if (holder === undefined) return setContent(layout, layout.focusedId, content);
  const isMoved =
    content.kind === "thread" &&
    holder.content.kind === "thread" &&
    content.rootId !== holder.content.rootId;
  return focusPane(isMoved ? setContent(layout, holder.id, content) : layout, holder.id);
}

/**
 * A new session beside the focused pane, or in the other row when this one is full. A layout that
 * already has a new session focuses that one instead.
 */
export function splitPane(layout: PaneLayout): PaneLayout {
  const content: PaneContent = { kind: "new" };
  const panes = panesOf(layout);
  const holder = panes.find((pane) => pane.content.kind === "new");
  if (holder !== undefined) return focusPane(layout, holder.id);
  if (panes.length >= MAX_PANES) return layout;
  const added: PaneItem = { id: freeId("pane", panes), content };
  const hasRoom = (row: PaneLayout["rows"][number]) => row.panes.length < PANES_PER_ROW;
  const own = layout.rows.find((row) => row.panes.some((pane) => pane.id === layout.focusedId));
  const target = own !== undefined && hasRoom(own) ? own : layout.rows.find(hasRoom);
  const rows =
    target === undefined
      ? [...layout.rows, { id: freeId("row", layout.rows), panes: [added] }]
      : layout.rows.map((row) => (row === target ? { ...row, panes: [...row.panes, added] } : row));
  return { ...layout, rows, focusedId: added.id, isZoomed: false };
}

/** `content` in a pane of its own beside the focused one; in the focused one when four are open. */
export function showBeside(layout: PaneLayout, content: PaneContent): PaneLayout {
  const isOpen = panesOf(layout).some((pane) => isSameContent(pane.content, content));
  return showContent(isOpen ? layout : splitPane(layout), content);
}

/** The last pane stays. Closing the focused pane focuses its neighbour in the row, else the other row. */
export function closePane(layout: PaneLayout, id: string): PaneLayout {
  const panes = panesOf(layout);
  if (panes.length === 1 || !panes.some((pane) => pane.id === id)) return layout;
  const row = layout.rows.find((candidate) => candidate.panes.some((pane) => pane.id === id));
  const next = row?.panes.find((pane) => pane.id !== id) ?? panes.find((pane) => pane.id !== id);
  const rows = layout.rows
    .map((candidate) => ({
      ...candidate,
      panes: candidate.panes.filter((pane) => pane.id !== id),
    }))
    .filter((candidate) => candidate.panes.length > 0);
  const kept = new Set([...rows, ...panesOf({ rows })].map((item) => item.id));
  const isFocused = id === layout.focusedId;
  return {
    rows,
    focusedId: isFocused && next !== undefined ? next.id : layout.focusedId,
    isZoomed: !isFocused && layout.isZoomed && kept.size > 2,
    sizes: Object.fromEntries(Object.entries(layout.sizes).filter(([key]) => kept.has(key))),
  };
}

/** The pane `direction` of the focused one, or the focused one at the edge. */
export function movePane(layout: PaneLayout, direction: Direction): PaneLayout {
  const rowIndex = layout.rows.findIndex((row) =>
    row.panes.some((pane) => pane.id === layout.focusedId),
  );
  const row = layout.rows[rowIndex];
  if (row === undefined) return layout;
  const index = row.panes.findIndex((pane) => pane.id === layout.focusedId);
  if (direction === "left" || direction === "right") {
    const next = row.panes[index + (direction === "left" ? -1 : 1)];
    return next === undefined ? layout : focusPane(layout, next.id);
  }
  const nextRow = layout.rows[rowIndex + (direction === "up" ? -1 : 1)];
  const next = nextRow?.panes[Math.min(index, nextRow.panes.length - 1)];
  return next === undefined ? layout : focusPane(layout, next.id);
}

export function toggleZoom(layout: PaneLayout): PaneLayout {
  if (!layout.isZoomed && panesOf(layout).length === 1) return layout;
  return { ...layout, isZoomed: !layout.isZoomed };
}

export function resize(layout: PaneLayout, sizes: Readonly<Record<string, number>>): PaneLayout {
  return { ...layout, sizes: { ...layout.sizes, ...sizes } };
}

/** The saved sizes of `items`, or undefined (an even split) unless every one has a size. */
export function sizesOf(
  layout: PaneLayout,
  items: readonly { readonly id: string }[],
): Record<string, number> | undefined {
  const entries: [string, number][] = [];
  for (const { id } of items) {
    const size = layout.sizes[id];
    if (size === undefined) return undefined;
    entries.push([id, size]);
  }
  return Object.fromEntries(entries);
}
