import type { TreeNode } from "@pi-canopy/shared/contract/tree/tree";
import type { LinkProps } from "@tanstack/react-router";

/** A list the chat was opened from (Chats, or Improve for an Improve chat). */
export interface ChatBack {
  to: LinkProps["to"];
  label: string;
}

/** Where the chat header's back chevron goes up to when no app page is behind it in history. */
export type BackTarget =
  | { kind: "thread"; rootId: string; threadId: string; label: string }
  | { kind: "list"; to: LinkProps["to"]; label: string };

export const CHATS_BACK: ChatBack = { to: "/p/$projectId/chats", label: "Back to Chats" };

/**
 * The parent thread when the path (root to this thread) has one, else the list the chat lives
 * in: `back` (Improve passes its own), or Chats. A list passed as `back` stands for its root: the
 * Improve root is a hidden container, so its direct children go back to Improve, not to it.
 */
export function backTarget(path: readonly TreeNode[], back: ChatBack | undefined): BackTarget {
  const parent = path.length >= 2 ? path[path.length - 2] : undefined;
  const parentIsListRoot = back !== undefined && path.length === 2;
  if (parent !== undefined && !parentIsListRoot) {
    return {
      kind: "thread",
      rootId: parent.rootId,
      threadId: parent.id,
      label: `Back to ${parent.title}`,
    };
  }
  const list = back ?? CHATS_BACK;
  return { kind: "list", to: list.to, label: list.label };
}
