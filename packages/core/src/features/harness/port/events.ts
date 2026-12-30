import type { BackgroundRunKind } from "@pi-canopy/shared/background-runs/background-runs";
import type { ToolCallView, UserPart } from "@pi-canopy/shared/transcript/transcript-parts";
import type { UsageView } from "@pi-canopy/shared/usage";
import type { AskId, BackgroundRunId, ReplyId, RequestId, SessionId, TurnId } from "./ids";
import type { TranscriptEntry } from "./transcript";

/**
 * What ended a turn that nobody stopped. `limit`: the harness, at the guard's `maxSteps`. `process`:
 * the process that ran it went away.
 */
export type TurnCut = "limit" | "process";

/** How a turn ended. `aborted`: canopy asked for it, for the user or to close the session. */
export type TurnOutcome =
  | { readonly kind: "completed" }
  | { readonly kind: "aborted" }
  | { readonly kind: "failed"; readonly message: string; readonly cut?: TurnCut };

/**
 * What a session streams. Every turn is bracketed: `turnStarted` comes before any event of that
 * turn and `turnEnded` after the last one. Background events belong to the session, not a turn, and
 * may arrive after `turnEnded` (NS-1).
 *
 * A turn has one or more replies (one assistant message each). `replyStarted` comes before any
 * delta or tool call of that reply; `replyEnded` after the last one. `part` is the index of a part
 * in its reply, dense from 0 in order of first appearance: every new text, thinking or tool block is
 * a new part, even two text blocks in a row. Several deltas can share one `part`.
 */
export type HarnessEvent =
  | {
      readonly type: "turnStarted";
      readonly sessionId: SessionId;
      readonly turnId: TurnId;
      /** The delivery that started the turn. */
      readonly requestId: RequestId;
    }
  | {
      /** A user message entered the transcript: the one that started a turn, a steer, or a follow-up. */
      readonly type: "userMessage";
      readonly sessionId: SessionId;
      readonly turnId: TurnId;
      readonly requestId: RequestId;
      readonly parts: readonly UserPart[];
      /** The saved user entry, with its stable `key`: it already exists in `transcript()`. */
      readonly entry: Extract<TranscriptEntry, { readonly kind: "user" }>;
    }
  | {
      /** One assistant message begins. */
      readonly type: "replyStarted";
      readonly sessionId: SessionId;
      readonly turnId: TurnId;
      readonly replyId: ReplyId;
    }
  | {
      readonly type: "textDelta";
      readonly sessionId: SessionId;
      readonly turnId: TurnId;
      readonly replyId: ReplyId;
      readonly part: number;
      readonly delta: string;
    }
  | {
      readonly type: "thinkingDelta";
      readonly sessionId: SessionId;
      readonly turnId: TurnId;
      readonly replyId: ReplyId;
      readonly part: number;
      readonly delta: string;
      readonly redacted: boolean;
    }
  | {
      /** `call.kind` and `call.paths` are set by the adapter (pi-kit §5). */
      readonly type: "toolCallStarted";
      readonly sessionId: SessionId;
      readonly turnId: TurnId;
      readonly replyId: ReplyId;
      readonly part: number;
      readonly call: ToolCallView;
    }
  | {
      /** More output from a running call. */
      readonly type: "toolCallUpdated";
      readonly sessionId: SessionId;
      readonly turnId: TurnId;
      readonly callId: string;
      readonly outputDelta: string;
    }
  | {
      /** The call with its result joined in; `status` is `done` or `error`. */
      readonly type: "toolCallEnded";
      readonly sessionId: SessionId;
      readonly turnId: TurnId;
      readonly call: ToolCallView;
    }
  | {
      /**
       * The reply is saved. `entry` is its assistant entry with the stable `key`, so it already
       * exists in `transcript()` when this fires: the adapter waits for the saved entry first.
       */
      readonly type: "replyEnded";
      readonly sessionId: SessionId;
      readonly turnId: TurnId;
      readonly replyId: ReplyId;
      readonly entry: Extract<TranscriptEntry, { readonly kind: "assistant" }>;
    }
  | {
      /** The harness retries a failed model request; the turn goes on. */
      readonly type: "retrying";
      readonly sessionId: SessionId;
      readonly turnId: TurnId;
      /** 1 for the first retry. */
      readonly attempt: number;
      readonly error: string;
    }
  | {
      /** Only with the `usage` capability. No event means "not reported", never zero (US-2). */
      readonly type: "usage";
      readonly sessionId: SessionId;
      readonly turnId: TurnId;
      readonly usage: UsageView;
    }
  | {
      /** Only with `toolApprovals`: the call is held until `resolveApproval`. */
      readonly type: "approvalRequested";
      readonly sessionId: SessionId;
      readonly turnId: TurnId;
      readonly call: ToolCallView;
      /** Why the harness asks, for the user. */
      readonly reason?: string;
      /** Only when all it asks for is reading outside the session's folder: what it would read. */
      readonly readFolders?: readonly string[];
    }
  | {
      /** Only with `nativeAsks`: the harness's own ask, resumed by `answerAsk`. */
      readonly type: "askRequested";
      readonly sessionId: SessionId;
      readonly turnId: TurnId;
      readonly askId: AskId;
      readonly question: string;
      /** Empty: free-text answer. */
      readonly options: readonly string[];
    }
  | {
      /** Only with `backgroundWork`. The node is not idle until every busy run goes idle (NS-1). */
      readonly type: "backgroundBusy";
      readonly sessionId: SessionId;
      readonly runId: BackgroundRunId;
      /** Unknown harness kinds map to `other` (F9). */
      readonly kind: BackgroundRunKind;
      readonly label: string;
    }
  | {
      /** A busy run may have more members, or more finished ones: read `backgroundRuns` again. */
      readonly type: "backgroundProgress";
      readonly sessionId: SessionId;
      readonly runId: BackgroundRunId;
    }
  | {
      readonly type: "backgroundIdle";
      readonly sessionId: SessionId;
      readonly runId: BackgroundRunId;
    }
  | {
      /** The harness summarizes the session's history: `compact`, or on its own when it is full. */
      readonly type: "compactionStarted";
      readonly sessionId: SessionId;
    }
  | {
      /** The compaction is over, however it ended: saved, failed, aborted or lost with its host. */
      readonly type: "compactionEnded";
      readonly sessionId: SessionId;
    }
  | {
      /** The turn starts or stops waiting for other work on this machine: read `activity` again. */
      readonly type: "queueChanged";
      readonly sessionId: SessionId;
    }
  | {
      /** A shell command started or ended while no turn runs: read `commandStarts` again. */
      readonly type: "commandsChanged";
      readonly sessionId: SessionId;
    }
  | {
      readonly type: "turnEnded";
      readonly sessionId: SessionId;
      readonly turnId: TurnId;
      readonly outcome: TurnOutcome;
    };

export type HarnessEventType = HarnessEvent["type"];

export type HarnessEventListener = (event: HarnessEvent) => void;

/** The turn an event belongs to; `null` for session-level background and compaction events. */
export function eventTurnId(event: HarnessEvent): TurnId | null {
  switch (event.type) {
    case "turnStarted":
    case "userMessage":
    case "replyStarted":
    case "replyEnded":
    case "retrying":
    case "textDelta":
    case "thinkingDelta":
    case "toolCallStarted":
    case "toolCallUpdated":
    case "toolCallEnded":
    case "usage":
    case "approvalRequested":
    case "askRequested":
    case "turnEnded":
      return event.turnId;
    case "backgroundBusy":
    case "backgroundProgress":
    case "backgroundIdle":
    case "compactionStarted":
    case "compactionEnded":
    case "queueChanged":
    case "commandsChanged":
      return null;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
}
