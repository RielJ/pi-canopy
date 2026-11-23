import { useSyncStatus, useThreadSync, type SyncStatus } from "@/features/sync";
import { ChatDropzone } from "./composer";
import { Transcript } from "./transcript";

const STATUS_TEXT: Partial<Record<SyncStatus, string>> = {
  reconnecting: "Reconnecting… new messages will appear when the connection is back.",
  failed: "Live updates stopped.",
};

/** The chat for one thread (spec §1): its transcript, kept live over the sync
 * socket, and the composer. Keyed by thread so a switch drops the draft and the list's scroll. */
export function ChatPage({ threadId }: { threadId: string }) {
  const sync = useThreadSync(threadId);
  const { status, error } = useSyncStatus();
  const notice = STATUS_TEXT[status];

  return (
    <section aria-label="Conversation" className="flex flex-1 flex-col">
      {notice === undefined ? null : (
        <p
          role="status"
          className="sticky top-[calc(3.5rem+env(safe-area-inset-top))] z-[5] border-b bg-background/95 px-4 py-1.5 text-center text-xs text-muted-foreground"
        >
          {status === "failed" && error !== undefined ? `${notice} ${error}` : notice}
        </p>
      )}
      <ChatDropzone key={threadId} threadId={threadId} store={sync.store}>
        <Transcript sync={sync} />
      </ChatDropzone>
    </section>
  );
}
