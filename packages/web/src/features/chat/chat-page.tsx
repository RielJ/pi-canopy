import type { SyncStatus } from "@/features/sync/sync-client";
import {
  useGraphNode,
  useGraphSubscription,
  useSyncStatus,
  useThreadForks,
  useThreadSync,
} from "@/features/sync/sync-provider";
import type { ThreadSync } from "@/features/sync/thread-store";
import type { ForkContext } from "@/features/thread-actions/actions-context";
import { ThreadActionsProvider } from "@/features/thread-actions/actions-provider";
import { ForkGroupCardWithActions } from "@/features/thread-actions/fork-group-actions";
import { CompleteBranchButton } from "@/features/thread-actions/thread-actions-menu";
import { LineagePanel, useLineagePanel } from "@/features/lineage/lineage-panel";
import { GraphSection } from "@/features/lineage/lineage-list";
import { OverviewPanel } from "@/features/thread-panel/overview/overview-panel";
import { ThreadFilesPane } from "@/features/thread-panel/files/thread-files-pane";
import { useChangedFileCount } from "@/features/thread-panel/files/changed-file-count";
import type { ThreadPanes } from "@/features/thread-panel/panel-tabs";
import { DiffView } from "@/features/thread-panel/files/diff-view";
import { ChangesButton } from "@/features/changes/changes-button";
import { ChangesDialog } from "@/features/changes/changes-dialog";
import { useChangesRoute } from "@/features/changes/changes-route";
import { useDiffRoute } from "@/features/thread-panel/files/diff-route";
import { groupLabel } from "@/features/thread-panel/files/head-files-model";
import { useMediaQuery } from "@/lib/use-media-query";
import { ModelChip } from "@/features/run-settings/model-chip";
import { ModeChip, RunSettingsPanel } from "@/features/run-settings/run-settings-panel";
import { usePanelState } from "@/components/ui/responsive-panel";
import { formatComposerBanner } from "@pi-canopy/shared/transcript/composer";
import type { ForkGroupView } from "@pi-canopy/shared/cards/fork-group";
import { defaultRunSettingsView } from "@pi-canopy/shared/settings/run-settings";
import { Button } from "@/components/ui/button";
import { FileViewerProvider } from "@/features/files/file-viewer-provider";
import { useFileViewerOpen } from "@/features/files/file-viewer-context";
import { cn } from "@/lib/utils";
import {
  CHAT_PANE_ATTRIBUTE,
  useIsPaneCompact,
  usePaneFocused,
  useSessionRootId,
} from "@/features/panes/pane";
import { PaneControls } from "@/features/panes/pane-controls";
import { useLocation, useParams } from "@tanstack/react-router";
import { PanelLeftOpenIcon, PanelRightOpenIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { ChatTopBar } from "./header/chat-top-bar";
import { useThreadFacts } from "./header/thread-facts";
import { FeatureRootChatBar } from "@/features/feature-roots/feature-root-chat-bar";
import { useThreadChatSource } from "./chat-source";
import { ChatDropzone } from "./composer/composer";
import { useSessionCommands } from "./composer/session-commands";
import { ClosedTreeBanner } from "@/features/tree-close/closed-tree-banner";
import { ArchivedTreeBanner } from "@/features/archive/archived-tree";
import { useArchivedRootIds } from "@/features/archive/queries";
import { FRAME_HEIGHT, LEFT_COLUMN_QUERY, PAGE_FRAME, RIGHT_COLUMN_QUERY } from "./page-frame";
import {
  BuildButton,
  ComposerThreadActionsMenu,
  ForkCountChip,
  openBranchCount,
} from "./composer/composer-toolbar";
import { canStartBranch, useOriginNotice } from "./header/origin-notice";
import { JumpBar, Outline, OutlineSheet, useHasOutline } from "./transcript/outline";
import { useThreadPath } from "./header/thread-crumbs";
import { composerPlaceholder } from "./header/thread-header";
import { useDecisionStepper } from "./decisions/decision-stepper";
import { AllFinishedCard } from "@/features/started-sessions/all-finished-card";
import { StartedStrip } from "@/features/started-sessions/started-strip";
import { StatusLine } from "./decisions/status-line";
import { NeedsYouDock } from "./needs-you/needs-you-dock";
import { usePeekRoute } from "@/features/background-runs/peek-route";
import { RunPeek } from "@/features/background-runs/run-peek";
import { QueuedBubble, useQueuedBubble } from "./queued/queued-bubble";
import { RetryTurnButton } from "./transcript/retry-turn";
import { WakingBubbles } from "./waking/waking-bubbles";
import { useWakingSends } from "./waking/waking-sends";
import { ScrollerContext } from "./transcript/scroll/scroller";
import { Transcript } from "./transcript/transcript";
import { inheritedTokens } from "./transcript/transcript-model";
import { createTranscriptNav, TranscriptNavContext } from "./transcript/scroll/transcript-nav";

const STATUS_TEXT: Partial<Record<SyncStatus, string>> = {
  reconnecting: "Reconnecting… new messages will appear when the connection is back.",
  failed: "Live updates stopped.",
};

/**
 * The chat for one thread (spec §1): the outline, the transcript kept live over the sync socket,
 * and the composer.
 */
export function ChatPage({
  threadId,
  besideSessions = false,
}: {
  threadId: string;
  /** The session list takes the left column: the outline is a sheet, the graph only on the right. */
  besideSessions?: boolean;
}) {
  const sync = useThreadSync(threadId);
  const { status, error } = useSyncStatus();
  const notice = STATUS_TEXT[status];
  // Outside the keyed body, so a hidden outline stays hidden across threads. Until the user
  // hides or shows it, the outline opens only once it has something to list.
  const [outlineChoice, setOutlineChoice] = useState<boolean | undefined>();
  const [graphOpen, setGraphOpen] = useState(true);

  return (
    <section
      {...{ [CHAT_PANE_ATTRIBUTE]: "" }}
      aria-label="Conversation"
      className="flex min-w-0 flex-1 flex-col lg:min-h-0"
    >
      <ChatBody
        key={threadId}
        threadId={threadId}
        besideSessions={besideSessions}
        sync={sync}
        outlineChoice={outlineChoice}
        onOutlineOpenChange={setOutlineChoice}
        graphOpen={graphOpen}
        onGraphOpenChange={setGraphOpen}
        notice={
          notice === undefined ? null : (
            <p
              role="status"
              className="border-t px-4 py-1.5 text-center text-xs text-muted-foreground"
            >
              {status === "failed" && error !== undefined ? `${notice} ${error}` : notice}
            </p>
          )
        }
      />
    </section>
  );
}

/** A stable empty `pulledFrom` while the thread list loads. */
const EMPTY_IDS: readonly string[] = [];

/**
 * A side column (lg+ only): as tall as the page frame, which does not scroll; its sections scroll
 * on their own.
 */
const SIDE_COLUMN = "h-full w-64 shrink-0 flex-col gap-6 overflow-hidden py-4";

/**
 * Keyed by thread, so a switch drops the draft, the list's scroll and the outline position.
 * Three sections in the page frame: the Outline on the left, the chat column in the centre, the
 * Graph section (the lineage list) on the right. Below 1280 px the Graph section moves into the
 * left column above the outline; below 1024 px the left column folds, and the outline sheet and
 * the composer's lineage chip take over. Below 1024 px the chat column has no side rules.
 */
function ChatBody({
  threadId,
  besideSessions,
  sync,
  notice,
  outlineChoice,
  onOutlineOpenChange,
  graphOpen,
  onGraphOpenChange,
}: {
  threadId: string;
  besideSessions: boolean;
  sync: ThreadSync;
  notice: ReactNode;
  /** The user's hide or show; `undefined` follows whether the outline has anything to list. */
  outlineChoice: boolean | undefined;
  onOutlineOpenChange: (open: boolean) => void;
  graphOpen: boolean;
  onGraphOpenChange: (open: boolean) => void;
}) {
  const [nav] = useState(createTranscriptNav);
  const source = useThreadChatSource(threadId);
  const waking = useWakingSends(source, sync.store);
  const hasOutline = useHasOutline(sync.store);
  const isCompact = useIsPaneCompact();
  const graphSide = useGraphSide({ open: graphOpen && !isCompact, besideSessions });
  // The composer's lineage chip shows only while no Graph section is on screen.
  const graphShown = graphSide !== undefined;
  // A HEAD thread's id is its root's id (spec §5.2), the fallback outside a root route.
  const params = useParams({ strict: false });
  const rootId = useSessionRootId() ?? threadId;
  const paneFocused = usePaneFocused();
  const groups = useThreadForks(threadId);
  const hash = useLocation({ select: (location) => (paneFocused ? location.hash : "") });
  // FR-10: while a group is open, the composer says how many of its branches are still open.
  const openGroup = groups.find((group) => group.state === "open");
  const banner =
    openGroup === undefined
      ? null
      : ({
          kind: "waiting_on_branches",
          groupId: openGroup.id,
          openBranches: openGroup.total - openGroup.settled,
        } as const);
  const origin = useOriginNotice(threadId);
  const queued = useQueuedBubble({ threadId, rootId, store: sync.store });
  const thread = useThreadFacts(threadId);
  const archivedRoots = useArchivedRootIds();
  const brief = thread?.brief;
  const outlineOpen = !besideSessions && (outlineChoice ?? (hasOutline || brief !== undefined));
  const graph = useGraphSubscription(rootId);
  const path = useThreadPath(graph, threadId);
  const node = useGraphNode(graph, threadId);
  const diff = useDiffRoute(threadId);
  const peek = usePeekRoute();
  const changes = useChangesRoute();
  const diffNode = useGraphNode(graph, diff.nodeId);
  const filesCount = useChangedFileCount({ threadId, node, graph });
  const panes: ThreadPanes | undefined =
    params.projectId === undefined
      ? undefined
      : {
          overview: (
            <OverviewPanel
              projectId={params.projectId}
              threadId={threadId}
              node={node}
              graph={graph}
            />
          ),
          files: (
            <ThreadFilesPane threadId={threadId} node={node} graph={graph} onOpen={diff.open} />
          ),
          filesCount,
        };
  const ask = node?.ask;
  const decisions = useDecisionStepper({
    threadId,
    projectId: params.projectId,
    ask,
    store: sync.store,
  });
  const mode = path.at(-1)?.mode ?? thread?.mode ?? "discuss";
  const lineage = useLineagePanel();
  const runSettings = usePanelState();
  const [modelOpen, setModelOpen] = useState(false);
  const commands = useSessionCommands({ threadId, onModel: () => setModelOpen(true) });
  const renderGroup = (group: ForkGroupView) => (
    <ForkGroupCardWithActions group={group} rootId={rootId} />
  );
  const menu = (
    <ComposerThreadActionsMenu
      thread={thread}
      onOpenLineage={lineage.openFrom}
      onOpenRunSettings={thread === undefined ? undefined : runSettings.openFrom}
    />
  );
  const fork: ForkContext = {
    thread,
    nextBranchNumber: (openGroup?.total ?? 0) + 1,
    // Read when the dialog asks, so the count is the transcript as it is then.
    inheritedTokens: (anchorKey) => inheritedTokens(sync.store.getState().rows, anchorKey),
  };
  return (
    <ThreadActionsProvider threadId={threadId} rootId={rootId} fork={fork}>
      <TranscriptNavContext value={nav}>
        <FileViewerProvider threadId={threadId}>
          <ChatColumns
            graphSide={graphSide}
            hasLeftColumn={!besideSessions}
            overlay={
              diff.path === undefined ? (
                peek.runId === undefined ? null : (
                  <RunPeek
                    key={peek.runId}
                    threadId={threadId}
                    runId={peek.runId}
                    tab={peek.tab}
                    onSelect={peek.select}
                    onClose={peek.close}
                  />
                )
              ) : (
                <DiffView
                  key={`${diff.nodeId}:${diff.path}`}
                  threadId={diff.nodeId}
                  path={diff.path}
                  activityAt={diffNode?.lastActivityAt}
                  nodeTitle={diffNode === undefined ? undefined : groupLabel(diffNode)}
                  onClose={diff.close}
                />
              )
            }
            outline={
              outlineOpen ? (
                <Outline
                  store={sync.store}
                  brief={brief}
                  onCollapse={() => onOutlineOpenChange(false)}
                />
              ) : null
            }
            graph={(side, className) => (
              <GraphSection
                rootId={rootId}
                threadId={threadId}
                path={path}
                side={side}
                onCollapse={() => onGraphOpenChange(false)}
                className={className}
                panes={panes}
              />
            )}
          >
            <ChatDropzone
              mode={mode}
              source={source}
              store={sync.store}
              projectId={params.projectId}
              // An agent shares its pi with others, so it lists the project's skills only.
              commands={threadId === rootId ? commands : undefined}
              above={
                <>
                  {decisions.hint}
                  <StatusLine store={sync.store} threadId={sync.id} queued={queued !== undefined} />
                  <NeedsYouDock threadId={threadId} store={sync.store} />
                  <JumpBar />
                </>
              }
              banner={banner === null ? undefined : formatComposerBanner(banner)}
              instead={
                archivedRoots.has(thread?.rootId ?? rootId) ? (
                  <ArchivedTreeBanner menu={menu} />
                ) : thread?.closed === undefined ? (
                  decisions.instead
                ) : (
                  <ClosedTreeBanner closed={thread.closed} menu={menu} />
                )
              }
              startable={canStartBranch(thread)}
              // `position` is set only while the status is `queued`.
              queued={queued?.position !== undefined}
              wake={(node ?? thread)?.sleep === undefined ? undefined : waking.send}
              placeholder={composerPlaceholder(
                mode,
                thread?.settings.buildExecution ?? defaultRunSettingsView().buildExecution,
              )}
              slots={{
                mode: (
                  <RunSettingsPanel
                    panel={runSettings}
                    thread={thread}
                    anchor={
                      <ModeChip
                        mode={mode}
                        disabled={thread === undefined}
                        onOpen={runSettings.openFrom}
                      />
                    }
                  />
                ),
                // The model chip (DR.6): a pick applies from the thread's next message. ⋯ → Lineage
                // & graph still opens the panel while the section shows; it anchors to ⋯ then.
                leading: (
                  <>
                    {thread === undefined ? null : (
                      <ModelChip
                        projectId={params.projectId}
                        thread={thread}
                        open={modelOpen}
                        onOpenChange={setModelOpen}
                      />
                    )}
                    <LineagePanel
                      panel={lineage}
                      rootId={rootId}
                      threadId={threadId}
                      path={path}
                      pulledFrom={thread?.pulledFrom ?? EMPTY_IDS}
                      panes={panes}
                    >
                      {graphShown ? undefined : (
                        <ForkCountChip count={openBranchCount(groups)} onOpen={lineage.openFrom} />
                      )}
                    </LineagePanel>
                  </>
                ),
                // On a phone Build and Done move into ⋯ (spec, Responsive).
                trailing: (
                  <>
                    {/* On a build thread the primary button already builds. */}
                    {mode === "build" ? null : <BuildButton className="hidden sm:inline-flex" />}
                    <CompleteBranchButton thread={thread} className="hidden sm:inline-flex" />
                  </>
                ),
                menu,
              }}
            >
              <ChatTopBar
                threadId={threadId}
                rootId={rootId}
                notice={
                  <>
                    {notice}
                    {thread?.started === undefined || params.projectId === undefined ? null : (
                      <StartedStrip
                        sessions={thread.started.sessions}
                        projectId={params.projectId}
                      />
                    )}
                  </>
                }
                path={path}
                trailing={
                  <>
                    <ChangesButton graph={graph} node={node} onOpen={changes.open} />
                    {graphOpen || isCompact ? null : (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className={cn(
                          "hidden shrink-0 text-muted-foreground",
                          besideSessions ? "xl:-mr-2 xl:inline-flex" : "lg:-mr-2 lg:inline-flex",
                        )}
                        aria-label="Show graph"
                        onClick={() => onGraphOpenChange(true)}
                      >
                        <PanelRightOpenIcon />
                      </Button>
                    )}
                    <PaneControls />
                  </>
                }
                leading={
                  <>
                    <OutlineSheet
                      store={sync.store}
                      brief={brief}
                      className={besideSessions ? undefined : "lg:hidden"}
                    />
                    {outlineOpen || besideSessions ? null : (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        className="hidden shrink-0 text-muted-foreground lg:-ml-2 lg:inline-flex"
                        aria-label="Show outline"
                        onClick={() => onOutlineOpenChange(true)}
                      >
                        <PanelLeftOpenIcon />
                      </Button>
                    )}
                  </>
                }
              />
              <Transcript
                sync={sync}
                groups={groups}
                renderGroup={renderGroup}
                origin={origin}
                hash={hash}
                retry={
                  thread?.status.kind === "failed" ? (
                    <RetryTurnButton threadId={threadId} />
                  ) : undefined
                }
                actions={
                  <>
                    <FeatureRootChatBar threadId={threadId} rootId={rootId} />
                    {decisions.markers}
                    {thread?.started?.completeSummary === undefined ? null : (
                      <AllFinishedCard
                        threadId={threadId}
                        summary={thread.started.completeSummary}
                      />
                    )}
                  </>
                }
                queued={
                  queued === undefined ? undefined : (
                    <QueuedBubble threadId={threadId} view={queued} />
                  )
                }
                waking={waking.sends.length === 0 ? undefined : <WakingBubbles sends={waking} />}
              />
            </ChatDropzone>
          </ChatColumns>
          {changes.view === undefined ? null : (
            <ChangesDialog
              threadId={threadId}
              title={node?.title ?? thread?.title ?? "Changes"}
              graph={graph}
              view={changes.view}
              onShow={changes.show}
              onClose={changes.close}
            />
          )}
        </FileViewerProvider>
      </TranscriptNavContext>
    </ThreadActionsProvider>
  );
}

type Side = "left" | "right";

/**
 * Where the open Graph section shows: the right column from 1280 px, the left column (above the
 * outline) from 1024 px, nowhere below that or while it is hidden. Beside the session list there is
 * no left column.
 */
function useGraphSide({
  open,
  besideSessions,
}: {
  open: boolean;
  besideSessions: boolean;
}): Side | undefined {
  const left = useMediaQuery(LEFT_COLUMN_QUERY);
  const right = useMediaQuery(RIGHT_COLUMN_QUERY);
  if (!open || !left) return undefined;
  if (right) return "right";
  return besideSessions ? undefined : "left";
}

/**
 * The page frame's three sections. The chat column is not a card: from lg up a rule on each side
 * separates it from the side columns and runs the frame's full height. From 1280 px both side
 * columns always take their width, empty or not, so the chat stays centred when one is hidden. Below that the
 * left column shows only while it has something in it.
 */
function ChatColumns({
  graphSide,
  hasLeftColumn,
  outline,
  graph,
  overlay,
  children,
}: {
  graphSide: Side | undefined;
  hasLeftColumn: boolean;
  outline: ReactNode;
  graph: (side: Side, className?: string) => ReactNode;
  /**
   * Covers the chat column (full screen below lg) while the chat stays mounted underneath, so
   * closing it returns to the same scroll position (side panel SP-18, SP-20).
   */
  overlay?: ReactNode;
  children: ReactNode;
}) {
  const graphInLeft = graphSide === "left";
  const leftHasContent = outline !== null || graphInLeft;
  // The file viewer opens beside this frame. The side columns step aside (hidden, still mounted)
  // so the chat column keeps its width: squeezed between them it reflowed every row many times
  // taller, the list remounted the clicked row, and Escape had no link to give focus back to.
  const viewerOpen = useFileViewerOpen();
  const isCompact = useIsPaneCompact();
  // The chat column scrolls from lg up; below lg the window does (iOS collapses its address bar and a tap
  // on the status bar goes to the top only for the document's scroll).
  const cardScrolls = useMediaQuery(LEFT_COLUMN_QUERY);
  const [card, setCard] = useState<HTMLDivElement | null>(null);
  const scroller = cardScrolls ? (card ?? undefined) : null;
  return (
    <div
      className={cn(
        PAGE_FRAME,
        isCompact ? "lg:min-h-0 lg:px-0" : cn(FRAME_HEIGHT, "lg:px-6"),
        "flex flex-1 gap-6 md:px-4",
        // The session list's own rule is the one on the left.
        !hasLeftColumn && "lg:pl-0",
      )}
    >
      <div
        data-column="left"
        className={cn(
          SIDE_COLUMN,
          viewerOpen || !hasLeftColumn
            ? "hidden"
            : leftHasContent
              ? "hidden lg:flex"
              : "hidden xl:flex",
        )}
      >
        {graphInLeft ? graph("left", outline === null ? undefined : "max-h-[45%] shrink-0") : null}
        {outline}
      </div>
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <div
          ref={setCard}
          data-chat-column=""
          inert={overlay === undefined || overlay === null ? undefined : true}
          className={cn(
            "chat-scrollbar flex min-h-0 min-w-0 flex-1 flex-col lg:overflow-x-hidden lg:overflow-y-auto lg:overscroll-contain",
            !isCompact && "lg:border-r",
            hasLeftColumn && "lg:border-l",
          )}
        >
          <ScrollerContext value={scroller}>{children}</ScrollerContext>
        </div>
        {overlay === undefined || overlay === null ? null : (
          <div className="fixed inset-0 z-50 flex flex-col bg-background pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] lg:absolute lg:z-10 lg:border-x lg:pt-0 lg:pb-0">
            {overlay}
          </div>
        )}
      </div>
      <div
        data-column="right"
        className={cn(SIDE_COLUMN, viewerOpen || isCompact ? "hidden" : "hidden xl:flex")}
      >
        {graphSide === "right" ? graph("right") : null}
      </div>
    </div>
  );
}
