import { usePanelState } from "@/components/ui/responsive-panel";
import { useThreadDetails } from "@/features/chat-list/queries";
import { HeaderTagRow, TagPanel } from "@/features/tags/header-tags";
import { useGraphNode, useGraphSubscription } from "@/features/sync/sync-provider";
import { useRoots } from "@/features/threads/queries";
import { OutcomeChip } from "@/features/tree-close/outcome-chip";
import type { ChatListItem, GraphNode } from "@pi-canopy/shared/api/views";
import { defaultRunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Link, useCanGoBack, useRouter } from "@tanstack/react-router";
import { ChevronLeftIcon } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";
import { backTarget, type ChatBack } from "./back-target";
import { StatusJump, WaitingBar } from "./status-jump";
import { ArchivedTreeBar } from "./archived-tree-bar";
import { ChainLine } from "./chain-line";
import { GateLine } from "./gate-line";
import { ThreadCrumbs } from "./thread-crumbs";
import { modeChip, type ModeChip } from "./thread-header";
import { ThreadTitle } from "./thread-title";
import { TOP_BAR_ATTRIBUTE } from "./top-bars";

const TOP_BAR = { [TOP_BAR_ATTRIBUTE]: "" };

/**
 * The open thread's list item (title, kind, status), or undefined until the list loads. A thread
 * the open list leaves out is archived, or sits in an archived tree (spec §3); the archived list,
 * fetched only then, has its row with `archivedAncestor`.
 */
export function useThreadItem(threadId: string): ChatListItem | undefined {
  const open = useThreadDetails(false);
  const fromOpen = open.data?.find((item) => item.id === threadId);
  const putAway = useThreadDetails(true, {
    enabled: open.data !== undefined && fromOpen === undefined,
  });
  return fromOpen ?? putAway.data?.find((item) => item.id === threadId);
}

/**
 * The chat's header, sticky at the top of the chat's scroll: under the app header while the window
 * scrolls (below lg), at the chat column's top from lg up. One quiet row: a back chevron, the mode
 * chip and the title, then the status chip. ⋯ Thread actions lives in the composer toolbar (spec
 * §1). The title opens the thread's menu (rename, tags, copy link, archive). Above the title, a
 * small line says where the thread comes from: its ancestors on a branch (W10.1), its base commit
 * on a root. Tags and the agent's suggestions sit under the title only when there are some
 * (W11.4). The title comes from the thread list, which most visits have loaded already. The status
 * and mode come from the root's graph topic, the live values the graph and the fork card show; the
 * list's (fetched once) are only the fallback until the graph lists the thread.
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
  /** Root to this thread, from the graph topic; empty or one node shows no parent line. */
  path: readonly GraphNode[];
  notice?: ReactNode;
  /** Before the title: the phone outline button, and desktop "Show outline" while it is hidden. */
  leading?: ReactNode;
  /** After the status: desktop "Show graph" while the Graph section is hidden. */
  trailing?: ReactNode;
  /** The list a parentless chat goes back to (Improve passes its own); Chats by default. */
  back?: ChatBack;
  /** Under the title, e.g. Improve's restart note. */
  titleNote?: ReactNode;
  /** False drops the execution from the mode chip (Improve: its chats never queue). */
  executionInSubline?: boolean;
}) {
  const thread = useThreadItem(threadId);
  const live = useGraphNode(useGraphSubscription(rootId), threadId);
  const chip = useModeChip(live, thread, executionInSubline);
  const baseShortSha = useBaseShortSha(live, thread);
  const tagPanel = usePanelState();
  // The closed tree's outcome, on its root HEAD and its feature's driver.
  const closedRoot =
    thread?.closed !== undefined &&
    (thread.id === thread.closed.rootId || thread.driver?.featureRootId === thread.closed.rootId)
      ? thread.closed
      : undefined;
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
        {/* Row 1 centres back, the title block and status on one axis; row 2 (a note, the tags)
            sits under the title column. */}
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 border-b py-1.5">
          <div className="flex items-center gap-1">
            <BackButton path={path} back={back} />
            {leading}
          </div>
          <div className="flex min-w-0 flex-col">
            {path.length > 1 ? (
              <ThreadCrumbs path={path} />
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
          <div className="flex shrink-0 items-center gap-1.5">
            {thread === undefined ? null : (
              <>
                <TagPanel {...tags} panel={tagPanel} />
                {/* On a phone the composer's closed banner already names the outcome. */}
                {closedRoot === undefined ? null : (
                  <OutcomeChip closed={closedRoot} className="max-sm:hidden" />
                )}
                <StatusJump status={live?.status ?? thread.status} />
              </>
            )}
            {trailing}
          </div>
          <div className="col-start-2 col-end-4 flex min-w-0 flex-col empty:hidden">
            {titleNote}
            <BuildLines threadId={threadId} live={live} />
            <HeaderTagRow {...tags} panel={tagPanel} />
          </div>
        </div>
      </div>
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
function BuildLines({ threadId, live }: { threadId: string; live: GraphNode | undefined }) {
  if (live?.mode !== "build") return null;
  return (
    <>
      {live.gate === undefined ? null : <GateLine threadId={threadId} gate={live.gate} />}
      {live.chain === undefined ? null : <ChainLine chain={live.chain} />}
    </>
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
function BackButton({ path, back }: { path: readonly GraphNode[]; back: ChatBack | undefined }) {
  const router = useRouter();
  const canGoBack = useCanGoBack();
  const up = backTarget(path, back);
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
  live: GraphNode | undefined,
  thread: ChatListItem | undefined,
  withExecution: boolean,
): (ModeChip & { readonly build: boolean }) | undefined {
  const mode = live?.mode ?? thread?.mode;
  if (mode === undefined) return undefined;
  const chip = modeChip({
    mode,
    buildExecution: thread?.settings.buildExecution ?? defaultRunSettingsView().buildExecution,
    withExecution,
  });
  return { ...chip, build: mode === "build" };
}

/** A root's abbreviated base commit, shown above its title; undefined on a branch. */
function useBaseShortSha(
  live: GraphNode | undefined,
  thread: ChatListItem | undefined,
): string | undefined {
  const isRoot = (live?.kind ?? thread?.kind) === "head";
  const { data: roots } = useRoots({ enabled: isRoot });
  if (!isRoot) return undefined;
  const sha = roots?.find((root) => root.id === (live?.rootId ?? thread?.rootId))?.baseShortSha;
  return sha === "" ? undefined : sha;
}
