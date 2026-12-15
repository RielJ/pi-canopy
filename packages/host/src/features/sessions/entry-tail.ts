/**
 * Sends a live session's new entries as `canopy_entries` events, so the server's view gets them
 * without reading the file. pi emits `message_end` before it appends the message, and appends it
 * in the same synchronous step, so a flush queued as a microtask after the event sees the entry.
 *
 * Every entry is sent, including kinds the view ignores, so ordinals match the file
 * (`protocol/session-entries.ts`). An entry may reach the server twice, once read from the file
 * and once here; the server keys entries by ordinal, so the copies collapse.
 */
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { CANOPY_ENTRIES_EVENT, type CanopyEntriesEvent } from "@/features/protocol/session-entries";

/** Streaming events: they never append, and they fire per token. */
const NEVER_APPENDS = new Set(["message_update", "tool_execution_update"]);

export class EntryTail {
  private sent: number;
  private queued = false;

  /**
   * `loaded` is how many entries the session manager read from the file, taken before pi creates
   * the session: creating it appends entries of its own (model, thinking level), which are news.
   */
  constructor(
    private readonly entries: () => readonly SessionEntry[],
    loaded: number,
    private readonly emit: (event: CanopyEntriesEvent) => void,
  ) {
    this.sent = loaded;
  }

  /** Queues a flush after an event that may have appended. */
  after(eventType: string): void {
    if (NEVER_APPENDS.has(eventType) || this.queued) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      this.flush();
    });
  }

  /** Sends every entry appended since the last flush, if any. */
  flush(): void {
    const all = this.entries();
    if (all.length <= this.sent) return;
    const fresh = all.slice(this.sent);
    const first = this.sent + 1;
    this.sent = all.length;
    this.emit({
      type: CANOPY_ENTRIES_EVENT,
      first,
      // Spread copies: the event leaves the process as JSON, and pi keeps its own objects.
      entries: fresh.map((entry) => ({ ...entry })),
    });
  }
}
