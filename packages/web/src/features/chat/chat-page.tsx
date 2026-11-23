import {
  useSyncStatus,
  useThreadForks,
  useThreadSync,
  type SyncStatus,
  type ThreadSync,
} from "@/features/sync";
import { ForkGroupCardWithActions, ThreadActionsProvider } from "@/features/thread-actions";
import { composerBanner, formatComposerBanner, type ForkGroupView } from "@pi-canopy/shared";
import { useParams } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { ChatTopBar } from "./chat-top-bar";
import { ChatDropzone } from "./composer";
import { JumpBar, Outline } from "./outline";
import { Transcript } from "./transcript";
import { createTranscriptNav, TranscriptNavContext } from "./transcript-nav";

const STATUS_TEXT: Partial<Record<SyncStatus, string>> = {
  reconnecting: "Reconnecting… new messages will appear when the connection is back.",
  failed: "Live updates stopped.",
};

/**
 * The chat for one thread (spec §1): the outline, the transcript kept live over the sync socket,
 * and the composer.
 */
export function ChatPage({ threadId }: { threadId: string }) {
  const sync = useThreadSync(threadId);
  const { status, error } = useSyncStatus();
  const notice = STATUS_TEXT[status];

  return (
    <section aria-label="Conversation" className="flex flex-1 flex-col">
      <ChatBody
        key={threadId}
        threadId={threadId}
        sync={sync}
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
 * wide screen the outline is a sticky sidebar; on a phone it opens as a sheet from the jump bar.
 */
function ChatBody({
  threadId,
  sync,
  notice,
}: {
  threadId: string;
  sync: ThreadSync;
  notice: ReactNode;
}) {
  const [nav] = useState(createTranscriptNav);
  // A HEAD thread's id is its root's id (spec §5.2), the fallback outside a root route.
  const { rootId = threadId } = useParams({ strict: false });
  const groups = useThreadForks(threadId);
  const banner = composerBanner(groups);
  const renderGroup = (group: ForkGroupView) => (
    <ForkGroupCardWithActions group={group} rootId={rootId} />
  );
  return (
    <ThreadActionsProvider threadId={threadId} rootId={rootId}>
      <TranscriptNavContext value={nav}>
        <div className="flex flex-1 lg:grid lg:grid-cols-[16rem_minmax(0,1fr)]">
          <aside className="sticky top-[calc(3.5rem+env(safe-area-inset-top))] hidden h-[calc(100dvh-3.5rem-env(safe-area-inset-top))] self-start overflow-y-auto border-r px-2 py-4 lg:block">
            <Outline store={sync.store} />
          </aside>
          <ChatDropzone
            threadId={threadId}
            store={sync.store}
            above={<JumpBar store={sync.store} />}
            banner={banner === null ? undefined : formatComposerBanner(banner)}
          >
            <ChatTopBar threadId={threadId} notice={notice} />
            <Transcript sync={sync} groups={groups} renderGroup={renderGroup} />
          </ChatDropzone>
        </div>
      </TranscriptNavContext>
    </ThreadActionsProvider>
  );
}
