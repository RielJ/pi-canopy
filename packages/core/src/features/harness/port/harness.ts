import type { HarnessId } from "@pi-canopy/shared/harness";
import type { BackgroundRunKind } from "@pi-canopy/shared/background-runs/background-runs";
import type { JsonObject } from "@pi-canopy/shared/json";
import type { WhenBusy } from "@pi-canopy/shared/transcript/composer";
import type { SessionCommand } from "@pi-canopy/shared/threads/commands/session-commands";
import type { UserPart } from "@pi-canopy/shared/transcript/transcript-parts";
import type { ModelOption } from "@pi-canopy/shared/settings/models";
import type { ModelRef, ThinkingLevel } from "@pi-canopy/shared/threads/thread-requests";
import type { CapabilityGrants } from "./capabilities";
import type { HarnessEventListener } from "./events";
import type { BackgroundRunId, RequestId, SessionId, TurnId } from "./ids";
import type { OneShotRequest, OneShotResult } from "./one-shot";
import type { Result, SessionBusy, UnknownSession } from "./result";
import type { TranscriptEntry } from "./transcript";

/** Whether the harness can run at all. `fixHint` tells the user what to do (HP-2). */
export type HealthReport =
  | { readonly kind: "available" }
  | { readonly kind: "unavailable"; readonly reason: string; readonly fixHint: string };

export type CanopyToolResult =
  | { readonly kind: "ok"; readonly text: string }
  | { readonly kind: "error"; readonly text: string };

/**
 * One of canopy's tools (plan, report, ask, …), handed to the harness for a node's role. The
 * harness exposes it to the model and calls `execute` when the model calls it.
 */
export interface CanopyTool {
  readonly name: string;
  readonly description: string;
  /** JSON Schema of the input. */
  readonly parameters: JsonObject;
  execute(args: {
    readonly callId: string;
    readonly input: JsonObject;
    readonly signal: AbortSignal;
  }): Promise<CanopyToolResult>;
}

/**
 * What a node's tool calls may touch. A harness with `toolApprovals` asks the user before a call
 * reaches outside `folder`. Required on every request that opens a session.
 */
export interface SessionGuard {
  /** The folder the node works in. */
  readonly folder: string;
  /** False: the node only reads, and every write is refused. */
  readonly writes: boolean;
  /** With `writes` false: what a refused write tells the node to do instead. */
  readonly writeRefusal?: string;
  /**
   * Set when `folder` is the node's own worktree: the node stays on `branch`, leaves `baseBranch`
   * alone and never pushes.
   */
  readonly git?: { readonly branch: string; readonly baseBranch: string };
  /** Where the node keeps temporary files, inside `folder`. Absent for a node that only reads. */
  readonly scratch?: GuardFolder;
  /**
   * The project's shared files: every node may read them, and a node that writes may write in the
   * folder with this `name`, its tree's.
   */
  readonly shared?: GuardFolder;
  /** Model requests one turn may make before the harness ends it. Absent: no limit. */
  readonly maxSteps?: number;
}

/** A folder canopy keeps in a git checkout (`@pi-canopy/shared/work-folders/work-folders`). */
export interface GuardFolder {
  readonly checkout: string;
  /** Its own part of a checkout that several sessions use. */
  readonly name?: string;
}

/**
 * `own`: nothing else runs in the session's process. `shared`: it may run beside other sessions. A
 * harness without a process per session ignores it.
 */
export type SessionProcess = "own" | "shared";

export interface StartRequest {
  /** The node's working directory (its worktree). */
  readonly cwd: string;
  readonly systemPrompt: string;
  /** Canopy's tools for the node's role. */
  readonly tools: readonly CanopyTool[];
  readonly guard: SessionGuard;
  readonly process: SessionProcess;
  /** Absent: the harness's default model. */
  readonly model?: ModelRef;
}

/** A session the harness saved itself, outside canopy too: `pi` in a terminal. */
export interface SavedSession {
  /** Names it in {@link ResumeRequest}. Not a path. */
  readonly savedId: string;
  /** The session `resume` makes of it, whether or not it ran yet. */
  readonly sessionId: SessionId;
  readonly name?: string;
  readonly firstMessage: string;
  readonly messageCount: number;
  readonly modifiedAt: number;
  /** Another process writes it now, so a message to it fails until that one ends. */
  readonly isBusy: boolean;
}

/** `cwd` is the folder the saved session is listed under. It keeps its own model. */
export interface ResumeRequest extends Omit<StartRequest, "model"> {
  readonly savedId: string;
}

/** With the model and level the saved session runs with, so canopy can show and keep them. */
export interface ResumedSession {
  readonly sessionId: SessionId;
  readonly model?: ModelRef;
  readonly thinkingLevel?: ThinkingLevel;
}

export type ResumeFailure = { readonly kind: "unknown_saved" };

export type StartFailure = {
  readonly kind: "unavailable";
  readonly reason: string;
  readonly fixHint: string;
};

/** The models the harness can use now. */
export interface HarnessModels {
  readonly models: readonly ModelOption[];
  /** The harness's own default, one of `models`; null when it has none it can use. */
  readonly defaultModel: ModelRef | null;
}

export interface AttachRequest {
  readonly sessionId: SessionId;
  /** Tool handlers are in-process closures, so a restart passes them again. */
  readonly tools: readonly CanopyTool[];
  /**
   * Replaces the one the session has. The session next opens in its `folder`, which can differ from
   * the one it started in: a moved project.
   */
  readonly guard: SessionGuard;
  /** Applies when the session next starts a process; one that runs stays where it is. */
  readonly process: SessionProcess;
}

/**
 * One message for a node. Idempotent on `requestId`: delivering a known id again changes nothing
 * and returns `duplicate`, so a reconciler may retry a delivery whose outcome it does not know.
 */
export interface Delivery {
  readonly sessionId: SessionId;
  readonly requestId: RequestId;
  readonly parts: readonly UserPart[];
  /**
   * How a busy session takes the message: `steer` lands after the current tool call, `followUp`
   * after the current turn, `interrupt` aborts the turn and starts a new one. Ignored when idle:
   * the message starts a turn. Decided at delivery time, not when core queued it.
   */
  readonly whenBusy: WhenBusy;
  /** A session that runs a turn does not take the message: `busy`, and nothing changed. */
  readonly onlyWhenFree?: boolean;
}

export type DeliveryOutcome =
  | { readonly kind: "started"; readonly turnId: TurnId }
  | { readonly kind: "steered"; readonly turnId: TurnId }
  | { readonly kind: "queued" }
  /** Refused because of `onlyWhenFree`. The same `requestId` can be delivered later. */
  | { readonly kind: "busy" }
  /** The harness ran it itself, as a slash command: no turn, and no user message in the transcript. */
  | { readonly kind: "handled" }
  /** The `requestId` was delivered before; nothing changed. */
  | { readonly kind: "duplicate" };

export interface BackgroundRunRef {
  readonly runId: BackgroundRunId;
  readonly kind: BackgroundRunKind;
  readonly label: string;
}

/**
 * Where a session is. `running` wins over `background`. A session without the `backgroundWork`
 * capability goes idle when its turn ends (NS-3).
 */
export type SessionActivity =
  | { readonly kind: "idle" }
  | {
      readonly kind: "running";
      readonly turnId: TurnId;
      /** A command of the turn waits for other work on this machine to end. */
      readonly isQueued?: true;
    }
  /** No turn runs and the history is being summarized, until `compactionEnded`. */
  | { readonly kind: "compacting" }
  | {
      readonly kind: "background";
      readonly runs: readonly [BackgroundRunRef, ...BackgroundRunRef[]];
    };

export type Unsubscribe = () => void;

/**
 * The one interface core uses to run nodes (HP-1). Core never checks `id` to decide what to call;
 * it reads `capabilities`.
 *
 * Capabilities are static per adapter instance, not per session. The shared contract carries one
 * set per tree (`TreeHarness.capabilities`) and the UI disables controls from it before any session
 * exists; a per-session set could change under a rendered control, and a grant read once can be
 * narrowed once. What varies per session (a model without thinking levels) is the method's own
 * failure, not the flag. An adapter that learns its capabilities at runtime (by probing the
 * harness's version) does so before it constructs the instance.
 */
export interface Harness {
  readonly id: HarnessId;
  readonly capabilities: CapabilityGrants;

  health(): Promise<HealthReport>;
  /**
   * For the model pickers. Read each time, so a login shows without a restart. With `folder`, the
   * models a session in that project folder could use: what the project itself adds is listed too.
   */
  models(args?: { readonly folder?: string }): Promise<Result<HarnessModels, StartFailure>>;

  /** A new node session. Its id is what core persists to `attach` later. */
  start(request: StartRequest): Promise<Result<SessionId, StartFailure>>;
  /** Re-attaches to a session after a canopy restart. Events resume from the attach on. */
  attach(request: AttachRequest): Promise<Result<void, UnknownSession>>;
  /**
   * Whether the harness has the session open now, attached or not. True for one that outlived a
   * canopy restart: a turn can still run in it, and `attach` starts nothing new.
   */
  isHeld(args: { readonly sessionId: SessionId }): Promise<boolean>;
  /**
   * Frees the process an idle session uses and keeps its history. The session stays attached:
   * subscriptions last, reads work, and the next call that needs a process starts one. `busy` when
   * anything runs in it, waits for the user or is being delivered. No-op on one that sleeps.
   */
  sleep(args: {
    readonly sessionId: SessionId;
  }): Promise<Result<void, UnknownSession | SessionBusy>>;
  /**
   * Ends a session and removes what the harness stored for it, its history too. Only for a session
   * no thread was ever saved for: nothing can bring it back. A running turn is stopped first.
   */
  discard(args: { readonly sessionId: SessionId }): Promise<Result<void, UnknownSession>>;

  deliver(delivery: Delivery): Promise<Result<DeliveryOutcome, UnknownSession>>;
  /** Stops the current turn; it ends with `aborted`. No-op on a session that is not running. */
  abort(args: { readonly sessionId: SessionId }): Promise<Result<void, UnknownSession>>;
  activity(args: {
    readonly sessionId: SessionId;
  }): Promise<Result<SessionActivity, UnknownSession>>;
  /**
   * How long each shell command of the session that still runs has been running. One can outlive its
   * turn: it is not part of `activity`, because a forgotten dev server would keep a node open. None
   * for a session that sleeps or a harness that cannot tell.
   */
  commandAges(args: { readonly sessionId: SessionId }): Promise<readonly number[]>;
  /**
   * When each of these commands started (epoch ms), as last heard: for showing a status, so it asks
   * no process and wakes no session. `commandsChanged` says when it differs outside a turn. Empty
   * when the harness is not told about its commands.
   */
  commandStarts(args: { readonly sessionId: SessionId }): readonly number[];
  /** Ends the commands `commandAges` lists. A failure is only logged. */
  endCommands(args: { readonly sessionId: SessionId }): Promise<void>;

  /**
   * Streams the session's events from now on. First come the `askRequested` of the asks that wait
   * now, with the ids they had: an ask can outlive a server restart, before anyone subscribed.
   */
  subscribe(args: {
    readonly sessionId: SessionId;
    readonly listener: HarnessEventListener;
  }): Result<Unsubscribe, UnknownSession>;
  /**
   * The transcript, converted on read from the harness's own session file (TR-1). Also for a
   * session nothing attached since a restart.
   */
  transcript(args: {
    readonly sessionId: SessionId;
  }): Promise<Result<readonly TranscriptEntry[], UnknownSession>>;

  /** The session's slash commands; none for a harness that has none. */
  commands(args: {
    readonly sessionId: SessionId;
  }): Promise<Result<readonly SessionCommand[], UnknownSession>>;

  /** A bare completion with the small model (SC-2). */
  oneShot(request: OneShotRequest): Promise<OneShotResult>;
}
