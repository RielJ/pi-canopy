/**
 * One Terminal tab's open session on this server: the entries its file holds, the run going on, and
 * the harness events both turn into. The entries are kept in memory because pi writes a new
 * session's file only after the first reply.
 */
import { randomUUID } from "node:crypto";
import {
  CANOPY_ENTRIES_EVENT,
  CanopyEntriesEvent,
  type OrdinalEntry,
} from "@pi-canopy/host/protocol/session-entries";
import type { SessionEvent, SessionStatus } from "@pi-canopy/host/protocol/messages";
import type { Ts } from "@pi-canopy/shared/keys";
import type {
  TerminalSessionHolder,
  TerminalSessionStatus,
} from "@pi-canopy/shared/terminal/terminal-tab";
import { PiEventMapper } from "@/features/harness/pi/events/event-mapper";
import type { HostConnection } from "@/features/harness/pi/hosts/host-client";
import { transcriptFromEntries } from "@/features/harness/pi/transcript/pi-transcript";
import type { HarnessEvent } from "@/features/harness/port/events";
import { RequestIdSchema, SessionIdSchema, TurnIdSchema } from "@/features/harness/port/ids";
import type { TranscriptEntry } from "@/features/harness/port/transcript";

/** What a tab's subscribers hear. */
export type TabChange =
  | { readonly kind: "event"; readonly event: HarnessEvent; readonly at: Ts }
  /** The tab's status, title, model, thinking level or open cards may differ. */
  | { readonly kind: "state" }
  /** The transcript changed other than by a turn's events: read it again. */
  | { readonly kind: "reset" };

export type TimedEvent = { readonly event: HarnessEvent; readonly at: Ts };

type Message = { readonly requestId: string; readonly text: string };

export type TabSessionOptions = {
  readonly key: string;
  readonly cwd: string;
  /** The entries saved before the first event this session will hear. */
  readonly entries: readonly OrdinalEntry[];
  readonly now: () => Ts;
  readonly changed: (change: TabChange) => void;
  readonly warn: (fields: Record<string, unknown>, message: string) => void;
};

export class TabSession {
  /** Undefined while it opens, after its host went away, and for a read-only tab. */
  connection: HostConnection | undefined;
  /** Another writer has the file, so this session only shows it. */
  readOnly: TerminalSessionHolder | undefined;
  unregister: () => void = () => {};
  status: TerminalSessionStatus = "opening";

  private readonly entries: OrdinalEntry[];
  private readonly mapper: PiEventMapper;
  /** The running turn's events, for a subscriber that joins in the middle of it. */
  private turn: TimedEvent[] = [];
  /** The message sent while idle, until pi starts its run. */
  private starting: Message | undefined;
  /** Events that arrive during a reattach wait here until the replay before them is in. */
  private held: SessionEvent[] | undefined;

  constructor(private readonly options: TabSessionOptions) {
    this.entries = [...options.entries];
    const sessionId = SessionIdSchema.parse(options.key);
    // Nothing to do for pi's compaction events: the entry a compaction saves sends a `reset`.
    const ignored = { onCompaction: () => {} };
    this.mapper = new PiEventMapper({
      ...ignored,
      sessionId: () => sessionId,
      cwd: options.cwd,
      entries: options.entries,
      emit: (event) => this.emit(event),
      onTurn: () => {},
      warn: options.warn,
    });
  }

  /** A turn runs. The host's status also says `running` while only background children do. */
  get running(): boolean {
    return this.mapper.turnId !== undefined;
  }

  /** The saved conversation, its newest entries included before pi writes the file. */
  transcript(): TranscriptEntry[] {
    return transcriptFromEntries({ entries: this.entries, cwd: this.options.cwd });
  }

  turnEvents(): readonly TimedEvent[] {
    return this.turn;
  }

  /** Call before sending: pi's events for the message can arrive before the host's answer. */
  expect(message: Message & { readonly whenBusy: "steer" | "followUp" | undefined }): void {
    if (this.mapper.turnId === undefined) {
      this.starting = message;
      return;
    }
    this.mapper.expect({
      requestId: RequestIdSchema.parse(message.requestId),
      text: message.text,
      whenBusy: message.whenBusy ?? "followUp",
    });
  }

  onEvent(event: SessionEvent): void {
    if (this.held !== undefined) this.held.push(event);
    else this.apply(event);
  }

  onStatus(status: SessionStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.options.changed({ kind: "state" });
  }

  /** Holds the events that arrive until {@link replayed} gets the ones before them. */
  holdEvents(): void {
    this.held = [];
  }

  replayed(args: {
    readonly events: readonly SessionEvent[];
    readonly status: SessionStatus | undefined;
    /** The host no longer had the oldest events, so the run's start may be among them. */
    readonly gap: boolean;
  }): void {
    const held = this.held ?? [];
    this.held = undefined;
    const last = args.events.at(-1)?.seq ?? 0;
    for (const event of args.events) this.apply(event);
    if (args.gap && args.status === "running") this.beginRun();
    for (const event of held) if (event.seq > last) this.apply(event);
    if (this.status === "opening") this.onStatus(args.status ?? "idle");
  }

  /** The host is gone. A run it had going did not finish. */
  lost(reason: string): void {
    this.connection = undefined;
    this.unregister();
    this.mapper.failStart(`The pi host went away (${reason}).`);
    this.onStatus("closed");
  }

  private apply({ event }: SessionEvent): void {
    // pi says a run starts, whoever started it: a message, or an extension on its own.
    if (event.type === "agent_start") this.beginRun();
    if (event.type !== CANOPY_ENTRIES_EVENT) {
      this.mapper.handle(event);
      return;
    }
    const parsed = CanopyEntriesEvent.safeParse(event);
    if (!parsed.success) return;
    const known = this.entries.at(-1)?.ordinal ?? 0;
    const added = parsed.data.entries
      .map((entry, index) => ({ ordinal: parsed.data.first + index, entry }))
      .filter(({ ordinal }) => ordinal > known);
    this.entries.push(...added);
    this.mapper.handle(event);
    // No harness event carries a compaction, and its notice takes a row position.
    if (added.some(({ entry }) => entry.type === "compaction")) {
      this.options.changed({ kind: "reset" });
    }
  }

  private beginRun(): void {
    if (this.mapper.turnId !== undefined) return;
    const message = this.starting ?? { requestId: `run-${randomUUID()}`, text: "" };
    this.starting = undefined;
    this.mapper.begin({
      turnId: TurnIdSchema.parse(`turn-${randomUUID()}`),
      requestId: RequestIdSchema.parse(message.requestId),
      text: message.text,
    });
  }

  private emit(event: HarnessEvent): void {
    const at = this.options.now();
    if (event.type === "turnStarted") this.turn = [];
    this.turn.push({ event, at });
    // A failed turn's events stay: its failure row exists nowhere else.
    if (event.type === "turnEnded" && event.outcome.kind !== "failed") this.turn = [];
    this.options.changed({ kind: "event", event, at });
  }
}
