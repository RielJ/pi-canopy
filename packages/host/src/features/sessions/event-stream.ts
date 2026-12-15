/**
 * Per-session event numbering and the replay buffer (option1-rewrite.md, "Host ↔ server
 * protocol"). Every pi event gets the next `seq`; the last `capacity` events stay in memory so a
 * reconnecting server can ask for what it missed. When it asks for a range the buffer already
 * dropped, the reply says so with a gap and the server rebuilds from the session file.
 */
import type { PiEvent, SessionEvent } from "@/features/protocol/messages";

export const DEFAULT_REPLAY_CAPACITY = 2_000;

export interface Replay {
  events: SessionEvent[];
  gap?: { fromSeq: number; toSeq: number };
}

export class EventStream {
  private readonly buffer: SessionEvent[] = [];
  private readonly capacity: number;
  private seq: number;

  /** `lastSeq` continues the numbering when a session reopens on the same host. */
  constructor(
    readonly sessionKey: string,
    options: { capacity?: number; lastSeq?: number } = {},
  ) {
    this.capacity = options.capacity ?? DEFAULT_REPLAY_CAPACITY;
    this.seq = options.lastSeq ?? 0;
  }

  get lastSeq(): number {
    return this.seq;
  }

  /** Numbers the event and keeps it for replay. */
  push(event: PiEvent): SessionEvent {
    this.seq += 1;
    const numbered: SessionEvent = { sessionKey: this.sessionKey, seq: this.seq, event };
    this.buffer.push(numbered);
    if (this.buffer.length > this.capacity) this.buffer.shift();
    return numbered;
  }

  /** Every event after `sinceSeq` still in the buffer, plus a gap for the ones already dropped. */
  replay(sinceSeq: number): Replay {
    if (sinceSeq >= this.seq) return { events: [] };
    const oldest = this.buffer[0]?.seq ?? this.seq + 1;
    const events = this.buffer.filter((event) => event.seq > sinceSeq);
    if (oldest > sinceSeq + 1) return { events, gap: { fromSeq: sinceSeq + 1, toSeq: oldest - 1 } };
    return { events };
  }
}
