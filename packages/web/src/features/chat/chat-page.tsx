import type { SyncStatus } from "@/features/sync/sync-client";
import {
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
import { ModeChip, RunSettingsPanel } from "@/features/run-settings/run-settings-panel";
import { usePanelState } from "@/components/ui/responsive-panel";
import {
  composerBanner,
  formatComposerBanner,
  type ForkGroupView,
} from "@pi-canopy/shared/api/views";
import { defaultRunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import { Button } from "@/components/ui/button";
import { FileViewerProvider } from "@/features/files/file-viewer-provider";
import { cn } from "@/lib/utils";
import { useLocation, useParams } from "@tanstack/react-router";
import { PanelLeftOpenIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { ChatTopBar, useThreadItem, type ChatBack } from "./header/chat-top-bar";
import { FeatureRootChatBar } from "@/features/feature-roots/feature-root-chat-bar";
import { ChatDropzone } from "./composer/composer";
import {
  BuildButton,
  ComposerThreadActionsMenu,
  ForkCountChip,
  openBranchCount,
} from "./composer/composer-toolbar";
import { canStartBranch, useOriginNotice } from "./header/origin-notice";
import { JumpBar, Outline, OutlineSheet } from "./transcript/outline";
import { useThreadPath } from "./header/thread-crumbs";
import { composerPlaceholder } from "./header/thread-header";
import { QueuedBubble, useQueuedBubble } from "./queued/queued-bubble";
import { RetryTurnButton } from "./transcript/retry-turn";
import { Transcript } from "./transcript/transcript";
import { inheritedTokens } from "./transcript/transcript-model";
import { createTranscriptNav, TranscriptNavContext } from "./transcript/transcript-nav";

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
  rootId,
  back,
  titleNote,
  strip,
  executionInSubline = true,
}: {
  threadId: string;
  /** The thread's root when the route has no `$rootId` param (Improve). */
  rootId?: string;
  back?: ChatBack;
  titleNote?: ReactNode;
  /** A card across the chat under the crumbs, at the chat column's width (Improve's confirm card). */
  strip?: ReactNode;
  /** False drops the execution from the header subline (Improve). */
  executionInSubline?: boolean;
}) {
  const sync = useThreadSync(threadId);
  const { status, error } = useSyncStatus();
  const notice = STATUS_TEXT[status];
  // Outside the keyed body, so a hidden outline stays hidden across threads.
  const [outlineOpen, setOutlineOpen] = useState(true);

  return (
    <section aria-label="Conversation" className="flex flex-1 flex-col">
      <ChatBody
        key={threadId}
        threadId={threadId}
        rootId={rootId}
        back={back}
        titleNote={titleNote}
        strip={strip}
        executionInSubline={executionInSubline}
        sync={sync}
        outlineOpen={outlineOpen}
        onOutlineOpenChange={setOutlineOpen}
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

/**
 * Keyed by thread, so a switch drops the draft, the list's scroll and the outline position. On a
 * wide screen the outline is a sticky sidebar; on a phone it opens as a sheet from the header.
 */
/** A stable empty `pulledFrom` while the thread list loads. */
const EMPTY_IDS: readonly string[] = [];

function ChatBody({
  threadId,
  rootId: rootIdProp,
  back,
  titleNote,
  strip,
  executionInSubline,
  sync,
  notice,
  outlineOpen,
  onOutlineOpenChange,
}: {
  threadId: string;
  rootId: string | undefined;
  back: ChatBack | undefined;
  titleNote: ReactNode;
  strip: ReactNode;
  executionInSubline: boolean;
  sync: ThreadSync;
  notice: ReactNode;
  outlineOpen: boolean;
  onOutlineOpenChange: (open: boolean) => void;
}) {
  const [nav] = useState(createTranscriptNav);
  // A HEAD thread's id is its root's id (spec §5.2), the fallback outside a root route.
  const params = useParams({ strict: false });
  const rootId = rootIdProp ?? params.rootId ?? threadId;
  const groups = useThreadForks(threadId);
  const hash = useLocation({ select: (location) => location.hash });
  const banner = composerBanner(groups);
  const origin = useOriginNotice(threadId);
  const queued = useQueuedBubble({ threadId, rootId, store: sync.store });
  const thread = useThreadItem(threadId);
  const path = useThreadPath(useGraphSubscription(rootId), threadId);
  const mode = path.at(-1)?.mode ?? thread?.mode ?? "discuss";
  const lineage = useLineagePanel();
  const runSettings = usePanelState();
  const renderGroup = (group: ForkGroupView) => (
    <ForkGroupCardWithActions group={group} rootId={rootId} />
  );
  const openGroup = groups.find((group) => group.state === "open");
  const fork: ForkContext = {
    thread,
    nextBranchNumber: (openGroup?.total ?? 0) + 1,
    // Read when the dialog asks, so the count is the transcript as it is then.
    inheritedTokens: (anchorEntryId) => inheritedTokens(sync.store.getState().items, anchorEntryId),
  };
  return (
    <ThreadActionsProvider threadId={threadId} rootId={rootId} fork={fork}>
      <TranscriptNavContext value={nav}>
        <FileViewerProvider threadId={threadId}>
          {/* With the outline open the chat column stays centred on the page and the outline
              sits right beside it: the side columns share the spare width, and the left one is
              never narrower than the outline. */}
          <div
            className={cn(
              "flex flex-1",
              outlineOpen &&
                "lg:grid lg:grid-cols-[minmax(16rem,1fr)_minmax(0,50rem)_minmax(0,1fr)]",
            )}
          >
            {outlineOpen ? (
              <aside className="sticky top-[calc(3.5rem+env(safe-area-inset-top))] hidden h-[calc(100dvh-3.5rem-env(safe-area-inset-top))] w-64 self-start justify-self-end flex-col overflow-hidden py-4 pr-2 pl-4 lg:flex">
                <Outline store={sync.store} onCollapse={() => onOutlineOpenChange(false)} />
              </aside>
            ) : null}
            <ChatDropzone
              threadId={threadId}
              store={sync.store}
              projectId={params.projectId}
              above={<JumpBar />}
              banner={banner === null ? undefined : formatComposerBanner(banner)}
              startable={canStartBranch(thread)}
              // `position` is set only while the status is `queued`.
              queued={queued?.position !== undefined}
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
                leading: (
                  <LineagePanel
                    panel={lineage}
                    rootId={rootId}
                    threadId={threadId}
                    path={path}
                    pulledFrom={thread?.pulledFrom ?? EMPTY_IDS}
                  >
                    <ForkCountChip count={openBranchCount(groups)} onOpen={lineage.openFrom} />
                  </LineagePanel>
                ),
                // On a phone Build and Done move into ⋯ (spec, Responsive).
                trailing: (
                  <>
                    <BuildButton className="hidden sm:inline-flex" />
                    <CompleteBranchButton thread={thread} className="hidden sm:inline-flex" />
                  </>
                ),
                menu: (
                  <ComposerThreadActionsMenu
                    thread={thread}
                    onOpenLineage={lineage.openFrom}
                    onOpenRunSettings={thread === undefined ? undefined : runSettings.openFrom}
                  />
                ),
              }}
            >
              <ChatTopBar
                threadId={threadId}
                rootId={rootId}
                notice={notice}
                back={back}
                titleNote={titleNote}
                path={path}
                executionInSubline={executionInSubline}
                leading={
                  <>
                    <OutlineSheet store={sync.store} className="lg:hidden" />
                    {outlineOpen ? null : (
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
              <FeatureRootChatBar threadId={threadId} rootId={rootId} />
              {strip === undefined || strip === null ? null : (
                <div className="mx-auto w-full max-w-3xl px-4">
                  {/* The rule spans the content edges, like the header's. */}
                  <div className="border-b py-3">{strip}</div>
                </div>
              )}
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
                queued={
                  queued === undefined ? undefined : (
                    <QueuedBubble threadId={threadId} view={queued} />
                  )
                }
              />
            </ChatDropzone>
          </div>
        </FileViewerProvider>
      </TranscriptNavContext>
    </ThreadActionsProvider>
  );
}
