/**
 * Request markers (option1-rewrite.md, "Outbox"). Every message the server sends into a session
 * carries a `requestId`. When pi accepts the message, the host appends a `canopy.request` custom
 * entry to the session file (pi leaves custom entries out of the model's context). A resend with
 * a known id is then a no-op, so the server's outbox can retry any send whose outcome it never
 * heard, even across a host or server restart. A finished compaction leaves the same marker.
 */
import type { SessionManager } from "@earendil-works/pi-coding-agent";
import { z } from "zod";

export const REQUEST_MARKER = "canopy.request";

const MarkerEntry = z.looseObject({
  type: z.literal("custom"),
  customType: z.literal(REQUEST_MARKER),
  data: z.looseObject({ requestId: z.string() }),
});

type MarkerStore = Pick<SessionManager, "getEntries" | "appendCustomEntry">;

export class RequestMarkers {
  private readonly seen = new Set<string>();

  /** Reads the markers already in the session file. */
  constructor(private readonly sessionManager: MarkerStore) {
    for (const entry of sessionManager.getEntries()) {
      const marker = MarkerEntry.safeParse(entry);
      if (marker.success) this.seen.add(marker.data.data.requestId);
    }
  }

  has(requestId: string): boolean {
    return this.seen.has(requestId);
  }

  /** Call once pi accepted the message or compacted, so a refused request can be sent again. */
  mark(requestId: string): void {
    if (this.seen.has(requestId)) return;
    this.seen.add(requestId);
    this.sessionManager.appendCustomEntry(REQUEST_MARKER, { requestId });
  }
}
