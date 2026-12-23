import { usePaneFocused } from "@/features/panes/pane";
import { useCanGoBack, useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { useCallback } from "react";

/** The peek overlay's Compare tab; any other `peek` value is a member key. */
export const COMPARE_TAB = "compare";

/**
 * The background run open in the peek overlay, kept in the URL (`?run=<id>&peek=<key>`) so
 * browser Back closes it, as the diff view does. `peek` is a member key or {@link COMPARE_TAB};
 * without it the overlay shows the run's first member. It opens over the focused pane only.
 */
export function usePeekRoute() {
  const focused = usePaneFocused();
  const runId = useSearch({
    strict: false,
    select: (search) => (focused ? search.run : undefined),
  });
  const tab = useSearch({ strict: false, select: (search) => search.peek });
  const navigate = useNavigate();
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const open = useCallback(
    (run: string, peek: string) => {
      void navigate({ to: ".", search: (prev) => ({ ...prev, run, peek }) });
    },
    [navigate],
  );
  // Switching tabs replaces the entry, so one Back still closes the overlay.
  const select = useCallback(
    (peek: string) => {
      void navigate({ to: ".", search: (prev) => ({ ...prev, peek }), replace: true });
    },
    [navigate],
  );
  // Back, so the browser's history and Close agree; a link that opened on the overlay has no
  // chat entry behind it, so Close swaps the overlay for the chat instead.
  const close = useCallback(() => {
    if (canGoBack) {
      router.history.back();
      return;
    }
    void navigate({
      to: ".",
      search: (prev) => ({ ...prev, run: undefined, peek: undefined }),
      replace: true,
    });
  }, [canGoBack, navigate, router]);
  return { runId, tab, open, select, close };
}
