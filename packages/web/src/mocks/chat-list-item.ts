import type { CompletionView } from "@pi-canopy/shared/cards/fork-group";
import type { DriverState, PendingCompletionView } from "@pi-canopy/shared/grow/grow";
import type { Tag } from "@pi-canopy/shared/keys";
import type { RunSettingsView } from "@pi-canopy/shared/settings/run-settings";
import type { ChatRow } from "@pi-canopy/shared/threads/chat-list";
import type { StartedSessions } from "@pi-canopy/shared/threads/started-sessions";

/**
 * A mock thread: the fixtures' one row, from which the mock server projects the contract's
 * `ChatRow`, `ThreadHeader` and `ComposerState` (`chatRowOf`, `threadHeader`, `composerOf` in
 * `thread-fixtures.ts`). It is not a wire type. It holds what those three read between them, built
 * from contract types, and leaves out the fields a fixture may omit: `harness` (always `pi`),
 * `shortId` and `tags`.
 */
export type ChatListItem = Omit<ChatRow, "harness" | "shortId" | "tags"> & {
  shortId?: ChatRow["shortId"];
  tags?: Tag[];
  suggestedTags?: Tag[];
  /** Threads this one waits on. */
  dependsOn: string[];
  /** Threads whose summaries this one pulled. */
  pulledFrom: string[];
  settings: RunSettingsView;
  completion?: CompletionView;
  brief?: string;
  /** The build message waiting in the queue. */
  queuedMessage?: { text: string; imageCount: number };
  /** Starts by itself when Ready. Absent reads as false. */
  autoStart?: boolean;
  projectId?: string;
  /** Present only on a driver. */
  driver?: DriverState & { waves?: number };
  pendingCompletion?: PendingCompletionView;
  /** Present only on a head that started other sessions. */
  started?: StartedSessions;
  taskId?: string;
};
