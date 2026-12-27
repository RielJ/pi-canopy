import { usePanelState } from "@/components/ui/responsive-panel";
import { AgentNeighbours } from "@/features/sessions/agent-neighbours";
import { useMediaQuery } from "@/lib/use-media-query";
import { HeaderTagRow, TagPanel } from "@/features/tags/header-tags";
import { useGraphNode, useGraphSubscription } from "@/features/sync/sync-provider";
import { useRoots } from "@/features/threads/queries";
import { OutcomeChip } from "@/features/tree-close/outcome-chip";
import type { TreeNode } from "@pi-canopy/shared/tree/tree";
import { defaultRunSettingsView } from "@pi-canopy/shared/settings/run-settings";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Link, useCanGoBack, useRouter } from "@tanstack/react-router";
import { ChevronLeftIcon } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";
import { ONE_COLUMN_QUERY } from "../page-frame";
import { backTarget, SESSIONS_BACK } from "./back-target";
import { StatusJump, WaitingBar } from "./status-jump";
import { ArchivedTreeBar } from "./archived-tree-bar";
import { type ThreadFacts, useThreadFacts } from "./thread-facts";
import { ChainLine } from "./chain-line";
import { GateLine } from "./gate-line";
import { ThreadCrumbs } from "./thread-crumbs";
import { modeChip, type ModeChip } from "./thread-header";
import { ThreadTitle } from "./thread-title";
import { TOP_BAR_ATTRIBUTE } from "./top-bars";

const TOP_BAR = { [TOP_BAR_ATTRIBUTE]: "" };

/**
 * The chat's header, sticky at the top of the chat's scroll: under the app header while the window
 * scrolls (below lg), at the chat column's top from lg up. One quiet row: a back chevron, the mode
 * chip and the title, then the status chip. ⋯ Thread actions lives in the composer toolbar (spec
 * §1). The title opens the thread's menu (rename, tags, copy link, archive). Above the title, a
 * small line says where the thread comes from: its ancestors on a branch (W10.1), its base commit
 * on a root. Tags and the agent's suggestions sit under the title only when there are some
 * (W11.4). The title comes from the thread's own header (`thread.header`). The status and mode
 * come from the root's graph topic, the live values the graph and the fork card show; the
 * header's are only the fallback until the graph lists the thread.
 *
 * Where the session list has no column of its own (below lg), the first row is `‹ Sessions` and
 * the status, the title gets a row to itself, and the agents next to this one follow (PA-7).
 */
export function ChatTopBar({
  threadId,
  rootId,
  notice,
  leading,
  trailing,
  path,
}: {
  threadId: string;
  rootId: string;
  /** Root to this thread, from the graph topic; empty or one node shows no parent line. */
  path: readonly TreeNode[];
  notice?: ReactNode;
  /** Before the title: the phone outline button, and desktop "Show outline" while it is hidden. */
  leading?: ReactNode;
  /** After the status: desktop "Show graph" while the Graph section is hidden. */
  trailing?: ReactNode;
}) {
  const thread = useThreadFacts(threadId);
  const live = useGraphNode(useGraphSubscription(rootId), threadId);
  const chip = useModeChip(live, thread);
  const baseShortSha = useBaseShortSha(live, thread);
  const tagPanel = usePanelState();
  const isOneColumn = useMediaQuery(ONE_COLUMN_QUERY);
  // The closed tree's outcome, on its root HEAD.
  const closedRoot =
    thread?.closed !== undefined && thread.id === thread.closed.rootId ? thread.closed : undefined;
  const tags = {
    threadId,
    rootId,
    tags: thread?.tags ?? [],
    suggestedTags: thread?.suggestedTags ?? [],
  };
  return (
    <div
      {...TOP_BAR}
      className="sticky top-[calc(var(--app-header-h)+1px+env(safe-area-inset-top))] z-10 bg-background lg:top-0"
    >
      {/* The rule spans the chat column's content edges, the same as the messages and the
          composer. */}
      <div className="mx-auto w-full max-w-3xl px-4">
        {/* Row 1 centres back, the title block and status on one axis; row 2 (build lines, tags)
            sits under the title column. */}
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 border-b py-1.5">
          <div className="flex items-center gap-1">
            {isOneColumn ? <SessionsLink /> : <BackButton path={path} />}
            {leading}
          </div>
          <div className={cn("flex min-w-0 flex-col", isOneColumn && "order-1 col-span-full")}>
            {path.length > 1 ? (
              <ThreadCrumbs path={path} />
            ) : path.length === 0 && threadId !== rootId ? (
              // An agent always has a parent: its line's height, until the graph names it.
              <div aria-hidden className="h-5 pointer-coarse:h-11" />
            ) : baseShortSha === undefined ? null : (
              <p className="truncate text-xs leading-5 text-muted-foreground">
                <span className="text-muted-foreground/70">about </span>
                <span className="font-mono">{baseShortSha}</span>
              </p>
            )}
            <div className="flex min-w-0 items-center gap-2">
              {chip === undefined ? null : <ModeChipView chip={chip} build={chip.build} />}
              <ThreadTitle
                threadId={threadId}
                title={live?.title ?? thread?.title}
                thread={thread}
                onOpenTags={tagPanel.openFrom}
              />
            </div>
          </div>
          <div
            className={cn(
              "flex shrink-0 items-center gap-1.5",
              isOneColumn && "col-start-2 col-end-4 justify-self-end",
            )}
          >
            {thread === undefined ? null : (
              <>
                <TagPanel {...tags} panel={tagPanel} />
                {/* On a phone the composer's closed banner already names the outcome. */}
                {closedRoot === undefined ? null : (
                  <OutcomeChip closed={closedRoot} className="max-sm:hidden" />
                )}
                <StatusJump status={live?.status ?? thread.status} sleep={(live ?? thread).sleep} />
              </>
            )}
            {trailing}
          </div>
          <div
            className={cn(
              "flex min-w-0 flex-col empty:hidden",
              isOneColumn ? "order-2 col-span-full" : "col-start-2 col-end-4",
            )}
          >
            <BuildLines threadId={threadId} live={live} />
            <HeaderTagRow {...tags} panel={tagPanel} />
          </div>
        </div>
      </div>
      {isOneColumn ? (
        <div className="mx-auto w-full max-w-3xl px-4">
          <AgentNeighbours threadId={threadId} rootId={rootId} />
        </div>
      ) : null}
      {thread?.archivedAncestor === undefined ||
      // A closed tree's root unarchives only through Reopen, on the composer's banner.
      thread.archivedAncestor.id === thread.closed?.rootId ? (
        <WaitingBar status={live?.status ?? thread?.status} />
      ) : (
        <ArchivedTreeBar ancestor={thread.archivedAncestor} />
      )}
      {notice}
    </div>
  );
}

/** The mode before the title: muted for Discuss, the primary tone for Build. */
function ModeChipView({ chip, build }: { chip: ModeChip; build: boolean }) {
  return (
    <span
      title={chip.title}
      className={cn(
        "shrink-0 rounded-md px-1.5 py-0.5 text-xs leading-4 whitespace-nowrap",
        build ? "bg-primary/15 text-primary" : "bg-muted text-muted-foreground",
      )}
    >
      {chip.label}
    </span>
  );
}

/** A Build node's lines under its title: the latest gate (U1) and its chain step (U6). */
function BuildLines({ threadId, live }: { threadId: string; live: TreeNode | undefined }) {
  if (live?.mode !== "build") return null;
  return (
    <>
      {live.gate === undefined ? null : <GateLine threadId={threadId} gate={live.gate} />}
      {live.chain === undefined ? null : <ChainLine chain={live.chain} />}
    </>
  );
}

/** The way back to the list where the list is a page of its own. */
function SessionsLink() {
  return (
    <Button
      asChild
      variant="ghost"
      size="sm"
      className="-ml-2 gap-1 pr-2.5 pl-1 text-primary hover:text-primary pointer-coarse:h-11"
    >
      <Link from="/p/$projectId" to={SESSIONS_BACK.to}>
        <ChevronLeftIcon aria-hidden className="size-5" />
        Sessions
      </Link>
    </Button>
  );
}

/** A click the browser should handle itself: a modifier key or a button other than the main one. */
function opensElsewhere(event: MouseEvent): boolean {
  return event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
}

/**
 * The `‹` before the title. With an app page behind this one in the tab's history (the tree, Chats,
 * another node), a click goes back to it, like the browser's Back. Opened straight from a link, it
 * goes up instead: to the parent thread, else to the list the chat lives in. Going up replaces the
 * history entry, so the parent's `‹` goes up again rather than back down to this chat. The link's
 * href is always the way up, for open-in-new-tab. Centred on the title and subline together,
 * 32 px, 44 px on touch. `-ml-2` lines the chevron's stroke up with the messages' left edge.
 */
function BackButton({ path }: { path: readonly TreeNode[] }) {
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const up = backTarget(path);
  const label = canGoBack ? "Back" : up.label;
  const onClick = (event: MouseEvent) => {
    if (!canGoBack || opensElsewhere(event)) return;
    event.preventDefault();
    router.history.back();
  };
  const icon = <ChevronLeftIcon className="size-5" />;
  return (
    <Button
      asChild
      variant="ghost"
      size="icon"
      className="-ml-2 shrink-0 text-muted-foreground hover:text-foreground pointer-coarse:-my-1.5 pointer-coarse:size-11"
    >
      {up.kind === "thread" ? (
        <Link
          from="/p/$projectId"
          to="/p/$projectId/r/$rootId/t/$threadId"
          params={{ rootId: up.rootId, threadId: up.threadId }}
          replace
          aria-label={label}
          title={label}
          onClick={onClick}
        >
          {icon}
        </Link>
      ) : (
        <Link to={up.to} replace aria-label={label} title={label} onClick={onClick}>
          {icon}
        </Link>
      )}
    </Button>
  );
}

/**
 * W10.6: the mode chip's label and tooltip. The mode comes from the live graph node; the list item
 * fills it in until the graph lists the thread. The model is on the composer's model chip (DR.6).
 */
function useModeChip(
  live: TreeNode | undefined,
  thread: ThreadFacts | undefined,
): (ModeChip & { readonly build: boolean }) | undefined {
  const mode = live?.mode ?? thread?.mode;
  if (mode === undefined) return undefined;
  const chip = modeChip({
    mode,
    buildExecution: thread?.settings.buildExecution ?? defaultRunSettingsView().buildExecution,
  });
  return { ...chip, build: mode === "build" };
}

/** A root's abbreviated base commit, shown above its title; undefined on a branch. */
function useBaseShortSha(
  live: TreeNode | undefined,
  thread: ThreadFacts | undefined,
): string | undefined {
  const isRoot = (live?.kind ?? thread?.kind) === "head";
  const { data: roots } = useRoots({ enabled: isRoot });
  if (!isRoot) return undefined;
  const sha = roots?.find((root) => root.id === (live?.rootId ?? thread?.rootId))?.baseShortSha;
  return sha === "" ? undefined : sha;
}
