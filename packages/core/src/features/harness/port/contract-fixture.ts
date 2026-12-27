import type { BackgroundRunKind } from "@pi-canopy/shared/background-runs/background-runs";
import type { JsonObject } from "@pi-canopy/shared/json";
import type { ModelRef, ThinkingLevel } from "@pi-canopy/shared/threads/thread-requests";
import type { ToolKind } from "@pi-canopy/shared/transcript/transcript-parts";
import type { UsageView } from "@pi-canopy/shared/usage";
import type { Harness, SessionGuard } from "./harness";
import type { SessionId } from "./ids";

/**
 * The scenario language of the contract suite. A fixture makes its harness's model behave this way:
 * the fake reads it directly, the pi adapter (CP5) through a scripted provider.
 */
export type ScriptedStep =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "thinking"; readonly text: string }
  | {
      readonly kind: "toolCall";
      readonly name: string;
      readonly toolKind: ToolKind;
      /** Repo-relative paths the adapter must report for this call. */
      readonly paths: readonly string[];
      readonly args: JsonObject;
      readonly output: string;
      /** The call fails with `output` as its error. */
      readonly fails?: boolean;
    }
  /** Waits for `ContractFixture.release`; the session stays `running`. */
  | { readonly kind: "hold" }
  /** With `nativeAsks`: the harness's own ask, resumed by `answerAsk`. Skipped without it. */
  | { readonly kind: "ask"; readonly question: string; readonly options: readonly string[] }
  /** With `toolApprovals`: the next tool call is held until approved or denied. */
  | { readonly kind: "requireApproval"; readonly readFolders?: readonly string[] }
  /** With `backgroundWork`: a run that stays busy until `ContractFixture.finishBackground`. */
  | {
      readonly kind: "background";
      readonly runId: string;
      readonly runKind: BackgroundRunKind;
      readonly label: string;
    };

export interface ScriptedTurn {
  readonly steps: readonly ScriptedStep[];
  /** `null`: the harness does not report usage for this turn (US-2). */
  readonly usage: UsageView | null;
}

/** The guard of a test session that may write in `folder`. */
export const writesIn = (folder: string): SessionGuard => ({ folder, writes: true });

/** What the contract suite needs from a harness under test. */
export interface ContractFixture {
  /** The current harness: after `restart`, the new one. */
  readonly harness: Harness;
  /** Appends turns the harness's model plays, in order, across sessions. */
  script(turns: readonly ScriptedTurn[]): void;
  /** With `compact`: the next compaction waits for `release`. Script it in order with the turns. */
  holdCompaction(): void;
  /** Lets a turn held on a `hold` step, or a held compaction, continue. */
  release(args: { readonly sessionId: SessionId }): void;
  /** Ends a background run started by a `background` step. */
  finishBackground(args: { readonly sessionId: SessionId; readonly runId: string }): void;
  /**
   * Simulates a canopy restart: a new harness over the same sessions, nothing attached yet. The
   * controls above then act on the new harness.
   */
  restart(): Promise<Harness>;
  /** With `terminal`: a session the harness saves in `cwd` without canopy. Returns its `savedId`. */
  saveOutside(message: string): string;
  /** A fresh directory to start sessions in. */
  readonly cwd: string;
  /** A model `setModel` accepts, and a thinking level `setThinking` accepts. */
  readonly model: ModelRef;
  readonly thinkingLevel: ThinkingLevel;
}
