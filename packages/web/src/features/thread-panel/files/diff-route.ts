import { usePaneFocused } from "@/features/panes/pane";
import type { TreeNode } from "@pi-canopy/shared/tree/tree";
import { useCanGoBack, useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { useCallback } from "react";
import type { DiffFile } from "./files-model";

/**
 * The diff open over a chat, kept in the URL (`?diff=` and, for a head's child, `&node=`) so
 * browser Back closes it (SP-18). It opens over the focused pane only. `nodeId` is the thread whose change it is.
 */
export function useDiffRoute(threadId: string) {
  const focused = usePaneFocused();
  const path = useSearch({
    strict: false,
    select: (search) => (focused ? search.diff : undefined),
  });
  const nodeId =
    useSearch({ strict: false, select: (search) => (focused ? search.node : undefined) }) ??
    threadId;
  const navigate = useNavigate();
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const open = useCallback(
    (file: DiffFile, owner: TreeNode | undefined) => {
      const node = owner === undefined || owner.id === threadId ? undefined : owner.id;
      void navigate({ to: ".", search: (prev) => ({ ...prev, diff: file.path, node }) });
    },
    [navigate, threadId],
  );
  // Back, so the browser's history and Close agree; a link that opened on the diff has no chat
  // entry behind it, so Close swaps the diff for the chat instead.
  const close = useCallback(() => {
    if (canGoBack) {
      router.history.back();
      return;
    }
    void navigate({
      to: ".",
      search: (prev) => ({ ...prev, diff: undefined, node: undefined }),
      replace: true,
    });
  }, [canGoBack, navigate, router]);
  return { path, nodeId, open, close };
}
