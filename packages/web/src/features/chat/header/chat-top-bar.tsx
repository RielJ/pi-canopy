import { usePanelState } from "@/components/ui/responsive-panel";
import { useThreads } from "@/features/chat-list/queries";
import { HeaderTagRow, TagEditTrigger, TagPanel } from "@/features/tags/header-tags";
import { useGraphNode, useGraphSubscription } from "@/features/sync/sync-provider";
import { useRoots } from "@/features/threads/queries";
import { ThreadStatusChip } from "@/features/threads/status-chip";
import type { ChatListItem, GraphNode } from "@pi-canopy/shared/api/views";
import { defaultRunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import { Button } from "@/components/ui/button";
import { Link } from "@tanstack/react-router";
import { ChevronLeftIcon } from "lucide-react";
import type { ReactNode } from "react";
import { backTarget, type ChatBack } from "./back-target";
import { ThreadCrumbs } from "./thread-crumbs";
import { headerSubline } from "./thread-header";
import { TOP_BAR_ATTRIBUTE } from "./top-bars";

const TOP_BAR = { [TOP_BAR_ATTRIBUTE]: "" };

/** The open thread's list item (title, kind, status), or undefined until the list loads. */
export function useThreadItem(threadId: string): ChatListItem | undefined {
  const { data: threads } = useThreads(false);
  return threads?.find((item) => item.id === threadId);
}

/**
 * The chat's header, sticky at the top of the chat's scroll: under the app header while the window
 * scrolls (below lg), at the chat column's top from lg up. It holds a back chevron, the thread's title and chips, and the sync notice under them. ⋯ Thread actions lives in the composer toolbar (spec §1). The title comes from
 * the thread list, which most visits have loaded already. The status comes from the root's graph
 * topic, the live status the graph and the fork card show; the list's status (fetched once) is
 * only the fallback until the graph lists the thread. On a branch the title line is the thread's
 * path (W10.1), so the title is not repeated in a crumb row. Tags and the agent's suggestions sit
 * under the title (W11.4); the tag button opens their editor. A branch carries no Branch chip: its
 * crumbs already name the parent.
 */
export function ChatTopBar({
  threadId,
  rootId,
  notice,
  leading,
  trailing,
  back,
  titleNote,
  path,
  executionInSubline = true,
}: {
  threadId: string;
  rootId: string;
  /** Root to this thread, from the graph topic; empty or one node shows a plain title. */
  path: readonly GraphNode[];
  notice?: ReactNode;
  /** Before the title: the phone outline button, and desktop "Show outline" while it is hidden. */
  leading?: ReactNode;
  /** After the status: desktop "Show graph" while the Graph section is hidden. */
  trailing?: ReactNode;
  /** The list a parentless chat goes back to (Improve passes its own); Chats by default. */
  back?: ChatBack;
  /** Under the title and subline, e.g. Improve's restart note. */
  titleNote?: ReactNode;
  /** False drops the execution from the subline (Improve: its chats never queue). */
  executionInSubline?: boolean;
}) {
  const thread = useThreadItem(threadId);
  const live = useGraphNode(useGraphSubscription(rootId), threadId);
  const subline = useSubline(live, thread, executionInSubline);
  const tagPanel = usePanelState();
  const tags = {
    threadId,
    rootId,
    tags: thread?.tags ?? [],
    suggestedTags: thread?.suggestedTags ?? [],
  };
  return (
    <div
      {...TOP_BAR}
      className="sticky top-[calc(3.5rem+1px+env(safe-area-inset-top))] z-10 bg-background lg:top-0"
    >
      {/* The rule spans the chat column's content edges, the same as the messages and the
          composer. */}
      <div className="mx-auto w-full max-w-3xl px-4">
        {/* Row 1 centres back, title + subline and status on one axis; row 2 (a note, the tags)
            sits under the title column. */}
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 border-b py-1.5">
          <div className="flex items-center gap-1">
            <BackButton path={path} back={back} />
            {leading}
          </div>
          <div className="flex min-w-0 flex-col">
            {path.length > 1 ? (
              <ThreadCrumbs path={path} />
            ) : (
              <h1 className="truncate text-sm font-medium">{live?.title ?? thread?.title}</h1>
            )}
            {subline === undefined ? null : (
              <p className="truncate font-mono text-xs text-muted-foreground">{subline}</p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {thread === undefined ? null : (
              <>
                <TagEditTrigger panel={tagPanel} count={tags.tags.length} />
                <TagPanel {...tags} panel={tagPanel} />
                <ThreadStatusChip status={live?.status ?? thread.status} />
              </>
            )}
            {trailing}
          </div>
          <div className="col-start-2 col-end-4 flex min-w-0 flex-col empty:hidden">
            {titleNote}
            <HeaderTagRow {...tags} panel={tagPanel} />
          </div>
        </div>
      </div>
      {notice}
    </div>
  );
}

/**
 * The `‹` before the title: to the parent thread, else to the list the chat lives in. Centred on
 * the title and subline together, 32 px, 44 px on touch. `-ml-2` lines the chevron's stroke up with
 * the messages' left edge.
 */
function BackButton({ path, back }: { path: readonly GraphNode[]; back: ChatBack | undefined }) {
  const target = backTarget(path, back);
  const icon = <ChevronLeftIcon className="size-5" />;
  return (
    <Button
      asChild
      variant="ghost"
      size="icon"
      className="-ml-2 shrink-0 text-muted-foreground hover:text-foreground pointer-coarse:-my-1.5 pointer-coarse:size-11"
    >
      {target.kind === "thread" ? (
        <Link
          from="/p/$projectId"
          to="/p/$projectId/r/$rootId/t/$threadId"
          params={{ rootId: target.rootId, threadId: target.threadId }}
          aria-label={target.label}
          title={target.label}
        >
          {icon}
        </Link>
      ) : (
        <Link to={target.to} aria-label={target.label} title={target.label}>
          {icon}
        </Link>
      )}
    </Button>
  );
}

/**
 * W10.6: `Mode · execution`, plus `about <short sha>` on a root. The model is on the composer's model
 * chip (DR.6). The mode comes from the live graph node; the list item fills in the mode until the graph lists the thread. The status is
 * the chip beside the title, never the subline.
 */
function useSubline(
  live: GraphNode | undefined,
  thread: ChatListItem | undefined,
  withExecution: boolean,
): string | undefined {
  const isRoot = (live?.kind ?? thread?.kind) === "head";
  const { data: roots } = useRoots({ enabled: isRoot });
  const mode = live?.mode ?? thread?.mode;
  if (mode === undefined) return undefined;
  const baseShortSha = isRoot
    ? roots?.find((root) => root.id === (live?.rootId ?? thread?.rootId))?.baseShortSha
    : undefined;
  return headerSubline({
    mode,
    buildExecution: thread?.settings.buildExecution ?? defaultRunSettingsView().buildExecution,
    withExecution,
    ...(baseShortSha === undefined ? {} : { baseShortSha }),
  });
}
