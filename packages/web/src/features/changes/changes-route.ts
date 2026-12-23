import { usePaneFocused } from "@/features/panes/pane";
import type { ChangesQuery } from "@pi-canopy/shared/changes/changes";
import { useCanGoBack, useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { useCallback } from "react";

/** `?changes=` when no single node is picked; any other value is a node's id. */
const ALL = "all";

/** What the Changes view shows: one node of the subtree, or all of it, in one scope. */
export type ChangesView = { readonly nodeId: string | undefined; readonly scope: ChangesQuery };

/**
 * The Changes view open over a chat, kept in the URL (`?changes=all&turn=2`) so that a link opens
 * it and browser Back closes it. `view` is undefined while it is closed, and in a pane without the
 * focus.
 */
export function useChangesRoute() {
  const focused = usePaneFocused();
  const changes = useSearch({
    strict: false,
    select: (search) => (focused ? search.changes : undefined),
  });
  const turn = useSearch({ strict: false, select: (search) => search.turn });
  const commit = useSearch({ strict: false, select: (search) => search.commit });
  const navigate = useNavigate();
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const open = useCallback(() => {
    void navigate({ to: ".", search: (prev) => ({ ...prev, changes: ALL }) });
  }, [navigate]);
  // Replaces the entry, so one Back still closes the view.
  const show = useCallback(
    ({ nodeId, scope }: ChangesView) => {
      void navigate({
        to: ".",
        search: (prev) => ({
          ...prev,
          changes: nodeId ?? ALL,
          turn: scope.turn,
          commit: scope.commit,
        }),
        replace: true,
      });
    },
    [navigate],
  );
  // Back, so the browser's history and Close agree; a link that opened on the view has no chat
  // entry behind it, so Close swaps the view for the chat instead.
  const close = useCallback(() => {
    if (canGoBack) {
      router.history.back();
      return;
    }
    void navigate({
      to: ".",
      search: (prev) => ({ ...prev, changes: undefined, turn: undefined, commit: undefined }),
      replace: true,
    });
  }, [canGoBack, navigate, router]);
  const view: ChangesView | undefined =
    changes === undefined
      ? undefined
      : {
          nodeId: changes === ALL ? undefined : changes,
          scope: turn === undefined ? (commit === undefined ? {} : { commit }) : { turn },
        };
  return { view, open, show, close };
}
