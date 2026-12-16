import {
  NEXT_GROUPS,
  type NextGroup,
  type NextRow,
} from "@pi-canopy/shared/contract/sync/next-rows";

/** Group headings on `/next` (W11.2), in `NEXT_GROUPS` order. */
const NEXT_GROUP_LABEL = {
  "needs-you": "Your turn",
  failed: "Failed",
  "behind-dep": "Behind dep",
  plan: "Plan to review",
  ready: "Ready",
  replaced: "Replaced after a conflict",
} as const satisfies Record<NextGroup, string>;

export interface NextSection {
  readonly group: NextGroup;
  readonly label: string;
  readonly rows: readonly NextRow[];
}

/**
 * The rows split into their groups, in `NEXT_GROUPS` order, empty groups left out. Rows keep their
 * order inside a group (the server sends them sorted, oldest first).
 */
export function nextSections(rows: readonly NextRow[]): NextSection[] {
  return NEXT_GROUPS.flatMap((group) => {
    const inGroup = rows.filter((row) => row.group === group);
    return inGroup.length === 0 ? [] : [{ group, label: NEXT_GROUP_LABEL[group], rows: inGroup }];
  });
}

/** Where the row opens the chat: a plan row scrolls to its plan card (`#plan-<planId>`). */
export function nextRowHash(row: NextRow): string | undefined {
  return row.group === "plan" ? `plan-${row.planId}` : undefined;
}

/** What opening the row lets the user do; a Ready row has its own Start button instead. */
export function nextRowHint(row: NextRow): string {
  return row.group === "plan" ? "Review plan" : "Open chat";
}

/** React key: a thread can have a plan row and a status row at once. */
export function nextRowKey(row: NextRow): string {
  return row.group === "plan" ? `plan:${row.planId}` : `${row.group}:${row.threadId}`;
}

/** The row's accessible name: the full title, the group, then the meta line. */
export function nextRowLabel(row: NextRow): string {
  return [row.title, NEXT_GROUP_LABEL[row.group], ...(row.meta === "" ? [] : [row.meta])].join(
    ", ",
  );
}
