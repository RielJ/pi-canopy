/**
 * A Terminal tab's open pi session: the host it lives on and its transcript, folded from the
 * session file and the host's events into the same view a tree thread streams.
 */
import type { SessionEvent, SessionStatus } from "@pi-canopy/host/protocol/messages";
import type {
  TerminalSessionHolder,
  TerminalSessionStatus,
} from "@pi-canopy/shared/terminal/terminal-api";
import type { HostClient } from "@/features/engine/hosts/host-client";
import { LiveDoc, type PiThreadView } from "@/features/engine/live/live-doc";

/** Send request ids remembered per session, for retried sends. */
const SEEN_REQUESTS = 256;

export class TerminalSession {
  readonly doc: LiveDoc;
  status: TerminalSessionStatus = "opening";
  /** The host is gone or the tab closed: the next use opens a new session. */
  ended = false;
  private lastSeq = 0;
  private readonly listeners = new Set<() => void>();
  private readonly seen = new Set<string>();
  private notifyQueued = false;
  /** Set once the session registered with the router; ends the registration. */
  unregister: () => void = () => {};
  /**
   * Another writer had the file when the tab opened it: the transcript comes from the file, no
   * host session exists, and sends are refused.
   */
  readOnly: TerminalSessionHolder | undefined;

  constructor(
    readonly tabId: string,
    conversationId: number,
    public host: HostClient | undefined,
  ) {
    this.doc = new LiveDoc(conversationId);
  }

  view(): PiThreadView {
    return this.doc.view();
  }

  /** `listener` runs after changes, at most once per event-loop turn. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onEvent({ seq, event }: SessionEvent): void {
    // A replay after reattaching repeats events already folded.
    if (seq <= this.lastSeq) return;
    this.lastSeq = seq;
    this.doc.applyEvent(event);
    this.changed();
  }

  onStatus(status: SessionStatus): void {
    if (status === "closed") this.ended = true;
    this.status = status;
    this.changed();
  }

  /** The host went away: the tab reopens the session from its file on next use. */
  lost(): void {
    this.ended = true;
    this.host = undefined;
    this.status = "idle";
    this.changed();
  }

  /** True the first time `requestId` is seen; false for a retry of a request already sent. */
  firstSend(requestId: string): boolean {
    if (this.seen.has(requestId)) return false;
    this.seen.add(requestId);
    if (this.seen.size > SEEN_REQUESTS) {
      const oldest = this.seen.values().next();
      if (oldest.done !== true) this.seen.delete(oldest.value);
    }
    return true;
  }

  /** Forget a send that failed, so its retry is sent again. */
  forgetSend(requestId: string): void {
    this.seen.delete(requestId);
  }

  changed(): void {
    if (this.notifyQueued) return;
    this.notifyQueued = true;
    setImmediate(() => {
      this.notifyQueued = false;
      for (const listener of this.listeners) listener();
    });
  }
}
