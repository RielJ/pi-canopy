import { movePane, closePane, focusedPane, panesOf, toggleZoom } from "@/features/panes/layout";
import type { PaneContent, PaneLayout } from "@/features/panes/layout";
import { LEFT_COLUMN_QUERY } from "@/features/chat/page-frame";
import { useKeptThreads } from "@/features/panes/kept-threads";
import { usePaneKeys } from "@/features/panes/pane-keys";
import { PanesView } from "@/features/panes/panes-view";
import { usePanes } from "@/features/panes/use-panes";
import { AllSessionsPage } from "@/features/sessions/all/all-sessions-page";
import { SessionsHome } from "@/features/sessions/sessions-home";
import { SessionsLayout } from "@/features/sessions/sessions-layout";
import { ShellIdSchema } from "@pi-canopy/shared/shells/shell";
import { useNextRows } from "@/features/sync/sync-provider";
import { useMediaQuery } from "@/lib/use-media-query";
import { getRouteApi, useMatch, useNavigate, useParams } from "@tanstack/react-router";
import { Activity } from "react";
import { toast } from "sonner";

const route = getRouteApi("/app/p/$projectId/sessions");
const allRoute = getRouteApi("/app/p/$projectId/sessions/terminal/all");

export function SessionsRoute() {
  const { projectId } = route.useParams();
  // Keyed: each project has its own panes.
  return <Sessions key={projectId} projectId={projectId} />;
}

/** The threads and shells in the panes. */
function shownIdsOf(layout: PaneLayout): ReadonlySet<string> {
  return new Set(
    panesOf(layout).flatMap(({ content }) => {
      if (content.kind === "thread") return content.threadId;
      return content.kind === "shell" ? content.shellId : [];
    }),
  );
}

/** What the URL names; undefined on a page without panes. */
function contentOf({
  rootId,
  threadId,
  shellId,
  isNew,
}: {
  rootId?: string;
  threadId?: string;
  shellId?: string;
  isNew: boolean;
}): PaneContent | undefined {
  if (threadId !== undefined && rootId !== undefined) return { kind: "thread", rootId, threadId };
  const shell = ShellIdSchema.safeParse(shellId);
  if (shell.success) return { kind: "shell", shellId: shell.data };
  return isNew ? { kind: "new" } : undefined;
}

const NONE: ReadonlySet<string> = new Set();

/** Terminals: the session list around its home, All sessions, or the panes (PA-1). */
function Sessions({ projectId }: { projectId: string }) {
  const { rootId, threadId, shellId } = useParams({ strict: false });
  // Not `useMatchRoute`: it still answers for the page being left while this one opens, and the
  // home below would then redirect a new session to the newest one.
  const isAll =
    useMatch({ from: "/app/p/$projectId/sessions/terminal/all", shouldThrow: false }) !== undefined;
  const isNew =
    useMatch({ from: "/app/p/$projectId/sessions/terminal/new", shouldThrow: false }) !== undefined;
  const content = contentOf({ rootId, threadId, shellId, isNew });
  const panes = usePanes({ projectId, content });
  const { layout } = panes;
  const goToNext = useGoToNext(projectId, threadId);
  const isWide = useMediaQuery(LEFT_COLUMN_QUERY);
  usePaneKeys({
    enabled: isWide && content !== undefined,
    onKey: (key) => {
      if (key === "next") return goToNext();
      panes.update(
        (current) => {
          if (key === "zoom") return toggleZoom(current);
          return key === "close" ? closePane(current, current.focusedId) : movePane(current, key);
        },
        { takesKeyboard: true },
      );
    },
  });

  const kept = useKeptThreads({ projectId, content, enabled: !isWide });
  const shows = content !== undefined && layout !== undefined;
  return (
    <SessionsLayout
      projectId={projectId}
      currentId={threadId ?? shellId}
      shownIds={shows && isWide ? shownIdsOf(layout) : NONE}
      page={content?.kind ?? (isAll ? "all" : "home")}
    >
      {/* On a phone the list covers the last chats, which stay mounted for the way back. */}
      {layout !== undefined && (shows || kept.length > 0) ? (
        <Activity mode={shows ? "visible" : "hidden"}>
          <PanesView layout={layout} panes={panes} kept={kept} isShown={shows} />
        </Activity>
      ) : null}
      {shows ? null : isAll ? (
        <AllSessions projectId={projectId} />
      ) : (
        <SessionsHome
          projectId={projectId}
          saved={
            layout !== undefined && panesOf(layout).length > 1
              ? focusedPane(layout)?.content
              : undefined
          }
        />
      )}
    </SessionsLayout>
  );
}

/** PA-6 `n`: the next session waiting for the user after the one on screen, round to the first. */
function useGoToNext(projectId: string, threadId: string | undefined): () => void {
  const navigate = useNavigate();
  const waiting = useNextRows().filter(({ group }) => group === "needs-you" || group === "plan");
  return () => {
    const index = waiting.findIndex((row) => row.threadId === threadId);
    const next = waiting[(index + 1) % waiting.length];
    if (next === undefined || next.threadId === threadId) {
      toast(next === undefined ? "No session needs you." : "No other session needs you.");
      return;
    }
    void navigate({
      to: "/p/$projectId/r/$rootId/t/$threadId",
      params: { projectId, rootId: next.rootId, threadId: next.threadId },
    });
  };
}

function AllSessions({ projectId }: { projectId: string }) {
  return <AllSessionsPage projectId={projectId} search={allRoute.useSearch()} />;
}
