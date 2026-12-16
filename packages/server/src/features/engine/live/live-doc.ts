/**
 * Folds a pi session into the thread view the web already reads (option1-rewrite.md, "Live UI
 * path"): Durable's `ConversationView` shape, with `pi.live` built from the host's events.
 *
 * Entries come from two places that number them the same way (`protocol/session-entries.ts`): an
 * idle session's file (`readSessionFile`) and a live session's `canopy_entries` events. They are
 * keyed by ordinal, so an entry seen in both counts once. The transcript is the active branch: the
 * newest entry and its ancestors by `parentId`, oldest first. An entry's id is its ordinal.
 *
 * The values are plain JSON: they cross the sync socket, where the web checks the envelope
 * (`web/src/features/sync/thread-view.ts`).
 */
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type { SessionFileContents } from "@pi-canopy/host/protocol/read-session";
import type { Card } from "@pi-canopy/shared/engine/cards";
import {
  CANOPY_ENTRIES_EVENT,
  CanopyEntriesEvent,
  type WireSessionEntry,
} from "@pi-canopy/host/protocol/session-entries";
import { z } from "zod";

export interface PiEntryRecord {
  id: number;
  conversationId: number;
  kind: string;
  model?: Message[];
  data?: unknown;
  /** On a compaction: the first entry its summary does not cover. */
  head?: number;
}

export type PiRunFailureReason = "model_error" | "aborted";

export interface PiToolSlot {
  callId: string;
  name: string;
  status: "running" | "done";
  output?: string;
}

export interface PiLiveState {
  /** Present while the session runs. */
  run?: { turns: number };
  generation?: {
    attempt: number;
    message?: AssistantMessage;
    retry?: { at: number; error: string };
  };
  tools?: PiToolSlot[];
  compactions?: { trigger: string; blocking: boolean; attempt: number }[];
  runFailure?: { reason: PiRunFailureReason; detail?: string };
}

export interface PiThreadView {
  conversation: { id: number };
  entries: PiEntryRecord[];
  /** `canopy.cards`: the open dialog cards of a pi node (`pi-trees/views/pi-thread-view.ts`). */
  docs: { "pi.live": PiLiveState; "canopy.cards"?: { cards: Card[] } };
}

const ENTRY_KIND = {
  system: "pi.system",
  user: "pi.user",
  assistant: "pi.assistant",
  toolResult: "pi.tool-result",
  compaction: "pi.compaction",
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMessage(value: unknown): value is Message {
  return (
    isRecord(value) &&
    typeof value.role === "string" &&
    value.role in ENTRY_KIND &&
    value.role !== "compaction" &&
    (typeof value.content === "string" || Array.isArray(value.content))
  );
}

function isAssistant(value: unknown): value is AssistantMessage {
  return isMessage(value) && value.role === "assistant";
}

const MessageSchema = z.custom<Message>(isMessage);
const AssistantSchema = z.custom<AssistantMessage>(isAssistant);

/** The pi events the fold reads; the rest pass by. */
const FoldedEvent = z.discriminatedUnion("type", [
  CanopyEntriesEvent,
  z.object({ type: z.literal("agent_start") }),
  z.object({ type: z.literal("turn_start") }),
  z.object({ type: z.literal("turn_end") }),
  z.object({ type: z.literal("message_update"), message: z.unknown() }),
  z.object({ type: z.literal("message_end"), message: z.unknown() }),
  z.object({
    type: z.literal("tool_execution_start"),
    toolCallId: z.string(),
    toolName: z.string(),
  }),
  z.object({
    type: z.literal("tool_execution_update"),
    toolCallId: z.string(),
    partialResult: z.unknown(),
  }),
  z.object({ type: z.literal("tool_execution_end"), toolCallId: z.string() }),
  z.object({ type: z.literal("agent_end"), willRetry: z.boolean().optional() }),
  z.object({ type: z.literal("agent_settled") }),
  z.object({ type: z.literal("compaction_start"), reason: z.string() }),
  z.object({ type: z.literal("compaction_end") }),
  z.object({
    type: z.literal("auto_retry_start"),
    attempt: z.number(),
    delayMs: z.number(),
    errorMessage: z.string(),
  }),
]);

const MessageEntry = z.looseObject({ type: z.literal("message"), message: MessageSchema });
const CustomMessageEntry = z.looseObject({
  type: z.literal("custom_message"),
  customType: z.string(),
  content: z.union([z.string(), z.array(z.unknown())]),
  display: z.boolean(),
  details: z.unknown().optional(),
});
const CompactionEntry = z.looseObject({
  type: z.literal("compaction"),
  summary: z.string(),
  firstKeptEntryId: z.string(),
  tokensBefore: z.number(),
});

/** Text of a tool's partial result (`{ content: [{ type: "text", text }] }`). */
function partialText(result: unknown): string | undefined {
  if (!isRecord(result) || !Array.isArray(result.content)) return undefined;
  return result.content
    .flatMap((part: unknown) =>
      isRecord(part) && part.type === "text" && typeof part.text === "string" ? [part.text] : [],
    )
    .join("");
}

/** Why a finished answer failed the run, or nothing when it answered. */
function failureOf(message: AssistantMessage): PiLiveState["runFailure"] {
  if (message.stopReason === "error") {
    return message.errorMessage === undefined
      ? { reason: "model_error" }
      : { reason: "model_error", detail: message.errorMessage };
  }
  if (message.stopReason === "aborted") return { reason: "aborted" };
  return undefined;
}

export class LiveDoc {
  private readonly byOrdinal = new Map<number, WireSessionEntry>();
  private live: PiLiveState = {};
  /** The newest answer of the current run, read when the run ends. */
  private lastAnswer: AssistantMessage | undefined;

  constructor(private readonly conversationId: number) {}

  /** Entries read from the session file. */
  addFile(contents: SessionFileContents): void {
    for (const { ordinal, entry } of contents.entries) this.byOrdinal.set(ordinal, entry);
  }

  /** One host event (`SessionEvent.event`): a `canopy_entries` batch or a pi session event. */
  applyEvent(event: unknown): void {
    const parsed = FoldedEvent.safeParse(event);
    if (!parsed.success) return;
    const folded = parsed.data;
    switch (folded.type) {
      case CANOPY_ENTRIES_EVENT:
        folded.entries.forEach((entry, i) => this.byOrdinal.set(folded.first + i, entry));
        return;
      case "agent_start":
        this.live = { run: { turns: 0 } };
        this.lastAnswer = undefined;
        return;
      case "turn_start":
        if (this.live.run) this.live.run = { turns: this.live.run.turns + 1 };
        return;
      case "message_update": {
        const message = AssistantSchema.safeParse(folded.message);
        if (message.success) {
          const attempt = this.live.generation?.attempt ?? 1;
          this.live.generation = { attempt, message: message.data };
        }
        return;
      }
      case "message_end": {
        const message = AssistantSchema.safeParse(folded.message);
        if (message.success) {
          this.lastAnswer = message.data;
          delete this.live.generation;
        }
        return;
      }
      case "tool_execution_start":
        this.live.tools = [
          ...(this.live.tools ?? []),
          { callId: folded.toolCallId, name: folded.toolName, status: "running" },
        ];
        return;
      case "tool_execution_update": {
        const output = partialText(folded.partialResult);
        this.updateTool(folded.toolCallId, (slot) =>
          output === undefined ? slot : { ...slot, output },
        );
        return;
      }
      case "tool_execution_end":
        this.updateTool(folded.toolCallId, (slot) => ({ ...slot, status: "done" }));
        return;
      case "turn_end":
        delete this.live.tools;
        return;
      case "agent_end": {
        if (folded.willRetry === true) return;
        const failure = this.lastAnswer === undefined ? undefined : failureOf(this.lastAnswer);
        if (failure !== undefined) this.live.runFailure = failure;
        return;
      }
      case "agent_settled": {
        const { runFailure } = this.live;
        this.live = runFailure === undefined ? {} : { runFailure };
        return;
      }
      case "compaction_start":
        this.live.compactions = [
          { trigger: folded.reason, blocking: folded.reason !== "threshold", attempt: 1 },
        ];
        return;
      case "compaction_end":
        delete this.live.compactions;
        return;
      case "auto_retry_start":
        this.live.generation = {
          attempt: folded.attempt + 1,
          retry: { at: Date.now() + folded.delayMs, error: folded.errorMessage },
        };
        return;
      default: {
        const unhandled: never = folded;
        return unhandled;
      }
    }
  }

  view(): PiThreadView {
    return {
      conversation: { id: this.conversationId },
      entries: this.branch().flatMap((ordinal) => this.record(ordinal) ?? []),
      docs: { "pi.live": structuredClone(this.live) },
    };
  }

  private updateTool(callId: string, update: (slot: PiToolSlot) => PiToolSlot): void {
    const { tools } = this.live;
    if (tools === undefined) return;
    this.live.tools = tools.map((slot) => (slot.callId === callId ? update(slot) : slot));
  }

  /** Ordinals on the active branch, oldest first. */
  private branch(): number[] {
    const ordinalOf = new Map<string, number>();
    let newest = 0;
    for (const [ordinal, entry] of this.byOrdinal) {
      ordinalOf.set(entry.id, ordinal);
      newest = Math.max(newest, ordinal);
    }
    const path: number[] = [];
    let current = this.byOrdinal.get(newest);
    let ordinal = newest;
    // An entry whose parent has not arrived yet ends the walk; the next batch fills it in.
    while (current !== undefined) {
      path.push(ordinal);
      const parent = current.parentId === null ? undefined : ordinalOf.get(current.parentId);
      if (parent === undefined) break;
      ordinal = parent;
      current = this.byOrdinal.get(parent);
    }
    return path.reverse();
  }

  private record(ordinal: number): PiEntryRecord | undefined {
    const entry = this.byOrdinal.get(ordinal);
    const base = { id: ordinal, conversationId: this.conversationId };
    const message = MessageEntry.safeParse(entry);
    if (message.success) {
      const { message: body } = message.data;
      return { ...base, kind: ENTRY_KIND[body.role], model: [body] };
    }
    const custom = CustomMessageEntry.safeParse(entry);
    if (custom.success && custom.data.display) {
      const { customType, details } = custom.data;
      return details === undefined
        ? { ...base, kind: customType }
        : { ...base, kind: customType, data: details };
    }
    const compaction = CompactionEntry.safeParse(entry);
    if (compaction.success) {
      const { summary, tokensBefore, firstKeptEntryId } = compaction.data;
      const head = this.ordinalOfId(firstKeptEntryId);
      return {
        ...base,
        kind: ENTRY_KIND.compaction,
        data: { summary, tokensBefore },
        ...(head === undefined ? {} : { head }),
      };
    }
    return undefined;
  }

  private ordinalOfId(id: string): number | undefined {
    for (const [ordinal, entry] of this.byOrdinal) if (entry.id === id) return ordinal;
    return undefined;
  }
}
