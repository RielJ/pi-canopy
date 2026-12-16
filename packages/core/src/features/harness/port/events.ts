import type { BackgroundRunKind } from "@pi-canopy/shared/background-runs/background-runs";
import type { ToolCallView, UserPart } from "@pi-canopy/shared/transcript/transcript-parts";
import type { UsageView } from "@pi-canopy/shared/usage";
import type { AskId, BackgroundRunId, RequestId, SessionId, TurnId } from "./ids";

/** How a turn ended. */
export type TurnOutcome =
  | { readonly kind: "completed" }
  | { readonly kind: "aborted" }
  | { readonly kind: "failed"; readonly message: string };

/**
 * What a session streams. Every turn is bracketed: `turnStarted` comes before any event of that
 * turn and `turnEnded` after the last one. Background events belong to the session, not a turn, and
 * may arrive after `turnEnded` (NS-1).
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
    }
  | {
      readonly type: "textDelta";
      readonly sessionId: SessionId;
      readonly turnId: TurnId;
      readonly delta: string;
    }
  | {
      readonly type: "thinkingDelta";
      readonly sessionId: SessionId;
      readonly turnId: TurnId;
      readonly delta: string;
      readonly redacted: boolean;
    }
  | {
      /** `call.kind` and `call.paths` are set by the adapter (pi-kit §5). */
      readonly type: "toolCallStarted";
      readonly sessionId: SessionId;
      readonly turnId: TurnId;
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
      readonly type: "backgroundIdle";
      readonly sessionId: SessionId;
      readonly runId: BackgroundRunId;
    }
  | {
      readonly type: "turnEnded";
      readonly sessionId: SessionId;
      readonly turnId: TurnId;
      readonly outcome: TurnOutcome;
    };

export type HarnessEventType = HarnessEvent["type"];

export type HarnessEventListener = (event: HarnessEvent) => void;

/** The turn an event belongs to; `null` for session-level background events. */
export function eventTurnId(event: HarnessEvent): TurnId | null {
  switch (event.type) {
    case "turnStarted":
    case "userMessage":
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
    case "backgroundIdle":
      return null;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
}
