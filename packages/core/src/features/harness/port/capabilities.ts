import type {
  BackgroundMemberFile,
  BackgroundMemberFileResponse,
  BackgroundRun,
} from "@pi-canopy/shared/background-runs/background-runs";
import type { Capabilities, Capability, CapabilityState } from "@pi-canopy/shared/harness";
import type { SetupStep } from "@pi-canopy/shared/project-setup/project-setup";
import type { HarnessSettingsView } from "@pi-canopy/shared/settings/harness-settings";
import type { ModelRef, ThinkingLevel } from "@pi-canopy/shared/threads/thread-requests";
import type {
  CanopyTool,
  ResumeFailure,
  ResumeRequest,
  ResumedSession,
  SavedSession,
  SessionGuard,
  SessionProcess,
  StartFailure,
} from "./harness";
import type { AskId, EntryKey, RequestId, SessionId } from "./ids";
import type { Result, SessionBusy, UnknownSession } from "./result";
import type { TranscriptEntry } from "./transcript";

/**
 * Capabilities HP-2 makes required. The shared list carries them as flags (the composer filters its
 * busy options by them), but every adapter must have them on, so the port pins them to `on: true`
 * and their methods live on `Harness` itself.
 */
export const REQUIRED_CAPABILITIES = [
  "abort",
  "steer",
  "followUp",
] as const satisfies readonly Capability[];
export type RequiredCapability = (typeof REQUIRED_CAPABILITIES)[number];

/** HP-3: each is declared by a flag, and core checks the flag before calling (HP-4). */
export type OptionalCapability = Exclude<Capability, RequiredCapability>;

export type ApprovalDecision =
  | { readonly kind: "approve" }
  | { readonly kind: "deny"; readonly reason: string };

/** `unavailable`: the copy could not be opened, with a reason and a hint to show. */
export type ForkFailure =
  | UnknownSession
  | SessionBusy
  | { readonly kind: "unknown_entry" }
  | StartFailure;

export interface ForkRequest {
  readonly sessionId: SessionId;
  /** The copy ends with this entry; absent: the whole transcript. */
  readonly at?: EntryKey;
  /** The copy's own: it can work in another folder than the source. */
  readonly guard: SessionGuard;
  readonly process: SessionProcess;
  /** Where the copy works; absent: the source's folder. */
  readonly cwd?: string;
  /** Absent: the source's. */
  readonly systemPrompt?: string;
  /** Absent: the source's. */
  readonly tools?: readonly CanopyTool[];
}
/** `compact_failed`: nothing to compact yet, or the summary failed; `reason` is for the user. */
export type CompactFailure =
  | UnknownSession
  | SessionBusy
  | { readonly kind: "compact_failed"; readonly reason: string };
export type RetryFailure = UnknownSession | SessionBusy | { readonly kind: "nothing_to_retry" };
export type PendingFailure = UnknownSession | { readonly kind: "not_pending" };

/** A harness-owned step of the project setup rail. */
export type HarnessSetupStep = Extract<SetupStep, { owner: "harness" }>;

/** What the setup agent (PS-1a) needs to propose changes on the harness's own steps. */
export interface HarnessSetupGuide {
  /** For the agent's system prompt: the steps' ids, their fields, and the values each takes. */
  readonly text: string;
  /** Read-only tools for these steps, such as a catalog search. */
  readonly tools: readonly CanopyTool[];
  /**
   * Checks a proposal and names it for the user. `from` is the value now, empty for none. A list
   * field takes one proposal per value; any other field keeps only the newest.
   */
  readonly check: (change: {
    readonly step: string;
    readonly field: string;
    readonly to: string;
  }) => Result<{ readonly title: string; readonly from: string; readonly isList: boolean }, string>;
}

/** One of the user's agent definitions: what a node that starts as it gets. */
export interface AgentProfile {
  readonly name: string;
  readonly description: string;
  readonly instructions: string;
  /** As the user wrote it: `provider/id`, an id, or part of one. */
  readonly model?: string;
  readonly thinkingLevel?: ThinkingLevel;
  /** Skill names. */
  readonly skills: readonly string[];
}

/** A signal-only capability: the flag changes what the harness emits, there is nothing to call. */
type SignalOnly = Readonly<Record<never, never>>;

/**
 * What each optional capability lets core call. Signal-only capabilities have no
 * method: with `usage` on the adapter emits its events, with it off it never does.
 */
export interface OptionalMethods {
  /**
   * A new session whose history is the source's transcript up to and including `at`. The source is
   * never changed.
   */
  fork: {
    fork(args: ForkRequest): Promise<Result<SessionId, ForkFailure>>;
  };
  /**
   * `null` puts the session back on the harness's own default model. Without a default the session
   * keeps the model it has, and that is no failure.
   */
  setModel: {
    setModel(args: {
      readonly sessionId: SessionId;
      readonly model: ModelRef | null;
    }): Promise<Result<void, UnknownSession>>;
  };
  /** `null` puts the session back on the harness's default level for its current model. */
  setThinking: {
    setThinking(args: {
      readonly sessionId: SessionId;
      readonly level: ThinkingLevel | null;
    }): Promise<Result<void, UnknownSession>>;
  };
  /**
   * Resolves once the summary is saved. A delivery made meanwhile waits for it; `abort` stops it,
   * and it then resolves as `compact_failed`. Idempotent on `requestId`, like delivery: a repeat of
   * one whose summary was saved resolves at once.
   */
  compact: {
    compact(args: {
      readonly sessionId: SessionId;
      readonly requestId: RequestId;
      /** What the summary must keep, in the user's words. */
      readonly instructions?: string;
    }): Promise<Result<void, CompactFailure>>;
  };
  /** Runs the last turn again, or lets it go on. Idempotent on `requestId`, like delivery. */
  retry: {
    retry(args: {
      readonly sessionId: SessionId;
      readonly requestId: RequestId;
      /** What a harness that cannot repeat a turn sends the session to make it go on. */
      readonly prompt: string;
    }): Promise<Result<void, RetryFailure>>;
  };
  /** Sessions the harness saved without canopy can be listed and taken over (SE-8). */
  terminal: {
    /** Newest first. */
    savedSessions(args: { readonly cwd: string }): Promise<readonly SavedSession[]>;
    /**
     * Makes a saved session one of canopy's, asleep: it starts no process. It writes on in its own
     * file, which `discard` leaves alone. The same saved session always gives the same id, so it
     * never gets a second writer.
     */
    resume(args: ResumeRequest): Promise<Result<ResumedSession, ResumeFailure>>;
  };
  /**
   * On: the adapter also emits `backgroundBusy`, `backgroundProgress` and `backgroundIdle`; off:
   * never. The methods work on a session that is not attached.
   */
  backgroundWork: {
    /** Every run the session started, finished ones too, oldest first. */
    backgroundRuns(args: {
      readonly sessionId: SessionId;
    }): Promise<Result<readonly BackgroundRun[], UnknownSession>>;
    /** `runId` and `key` come from a request: they are looked up, never used as a path. */
    backgroundMemberFile(args: {
      readonly sessionId: SessionId;
      readonly runId: string;
      readonly key: string;
      readonly file: BackgroundMemberFile;
    }): Promise<
      Result<BackgroundMemberFileResponse, UnknownSession | { readonly kind: "unknown_member" }>
    >;
    /** What the member did so far, looked up like `backgroundMemberFile`. Empty before its first reply. */
    backgroundMemberTranscript(args: {
      readonly sessionId: SessionId;
      readonly runId: string;
      readonly key: string;
    }): Promise<
      Result<readonly TranscriptEntry[], UnknownSession | { readonly kind: "unknown_member" }>
    >;
  };
  usage: SignalOnly;
  setupSteps: {
    setupSteps(args: { readonly cwd: string }): Promise<readonly HarnessSetupStep[]>;
    setupGuide(args: { readonly cwd: string }): HarnessSetupGuide;
  };
  settingsPanel: {
    settingsView(): Promise<HarnessSettingsView>;
  };
  /** Releases a call held after `approvalRequested`. */
  toolApprovals: {
    resolveApproval(args: {
      readonly sessionId: SessionId;
      readonly callId: string;
      readonly decision: ApprovalDecision;
    }): Promise<Result<void, PendingFailure>>;
  };
  /** Resumes the harness's own ask after `askRequested`. */
  nativeAsks: {
    answerAsk(args: {
      readonly sessionId: SessionId;
      readonly askId: AskId;
      /** `null`: the user declined, and the harness's ask ends as cancelled. */
      readonly answer: string | null;
    }): Promise<Result<void, PendingFailure>>;
  };
  agentProfiles: {
    /** Read each time, so an edited definition counts for the next node. */
    agentProfiles(): Promise<readonly AgentProfile[]>;
  };
}

/** A capability that is off, with the reason shown on the disabled control. */
export interface CapabilityOff {
  readonly on: false;
  readonly reason: string;
}

/**
 * One optional capability. Its methods exist only on the `on: true` branch, so core must narrow on
 * `on` before it can call them (HP-4): the type system rules out calling a method the flag denies,
 * and there is no `harness.id` check to write.
 */
export type Grant<C extends OptionalCapability> =
  | ({ readonly on: true } & OptionalMethods[C])
  | CapabilityOff;

/** Every capability's grant. Assignable to the shared `Capabilities` flags as is. */
export type CapabilityGrants = { readonly [C in RequiredCapability]: { readonly on: true } } & {
  readonly [C in OptionalCapability]: Grant<C>;
};

function flag(grant: { readonly on: true } | CapabilityOff): CapabilityState {
  return grant.on ? { on: true } : { on: false, reason: grant.reason };
}

/** The wire flags for a harness's grants: drops the methods, keeps `on` and `reason`. */
export function capabilityFlags(grants: CapabilityGrants): Capabilities {
  return {
    fork: flag(grants.fork),
    setModel: flag(grants.setModel),
    setThinking: flag(grants.setThinking),
    compact: flag(grants.compact),
    retry: flag(grants.retry),
    abort: flag(grants.abort),
    steer: flag(grants.steer),
    followUp: flag(grants.followUp),
    backgroundWork: flag(grants.backgroundWork),
    terminal: flag(grants.terminal),
    usage: flag(grants.usage),
    setupSteps: flag(grants.setupSteps),
    settingsPanel: flag(grants.settingsPanel),
    toolApprovals: flag(grants.toolApprovals),
    nativeAsks: flag(grants.nativeAsks),
    agentProfiles: flag(grants.agentProfiles),
  };
}
