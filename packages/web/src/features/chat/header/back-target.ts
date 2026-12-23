import type { TreeNode } from "@pi-canopy/shared/tree/tree";
import type { LinkProps } from "@tanstack/react-router";

/** Where the chat header's back chevron goes up to when no app page is behind it in history. */
export type BackTarget =
  | { kind: "thread"; rootId: string; threadId: string; label: string }
  | { kind: "list"; to: LinkProps["to"]; label: string };

export const SESSIONS_BACK = {
  to: "/p/$projectId/terminal",
  label: "Back to Terminals",
} as const satisfies Omit<Extract<BackTarget, { kind: "list" }>, "kind">;

/** The parent thread when the path (root to this thread) has one, else Terminals. */
export function backTarget(path: readonly TreeNode[]): BackTarget {
  const parent = path.length >= 2 ? path[path.length - 2] : undefined;
  if (parent !== undefined) {
    return {
      kind: "thread",
      rootId: parent.rootId,
      threadId: parent.id,
      label: `Back to ${parent.title}`,
    };
  }
  return { kind: "list", ...SESSIONS_BACK };
}
