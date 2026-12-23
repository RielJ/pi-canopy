import type { BackgroundRun } from "@pi-canopy/shared/background-runs/background-runs";
import type { ModelRef } from "@pi-canopy/shared/threads/thread-requests";
import type { UserPart } from "@pi-canopy/shared/transcript/transcript-parts";
import type { ScriptedTurn } from "../port/contract-fixture";
import type { DeliveryOutcome, SessionGuard, SessionProcess } from "../port/harness";
import { EntryKeySchema, type EntryKey, type RequestId, type SessionId } from "../port/ids";
import type { TranscriptEntry } from "../port/transcript";

/** What a fake session keeps across a restart: the stand-in for a harness's session file. */
export interface FakeSessionRecord {
  readonly id: SessionId;
  readonly cwd: string;
  readonly systemPrompt: string;
  /** The last one core gave; the fake runs no tools, so it checks nothing against it. */
  guard: SessionGuard;
  /** The last one core gave; the fake has no processes. */
  process: SessionProcess;
  model: ModelRef | null;
  thinking: string | null;
  readonly entries: TranscriptEntry[];
  /** Every delivery applied, by request id, so a retried delivery is not applied twice. */
  readonly delivered: Map<RequestId, DeliveryOutcome>;
  /** Every saved compaction, by request id. */
  readonly compacted: Set<RequestId>;
  /** Every background run the session started, oldest first. */
  readonly backgroundRuns: BackgroundRun[];
  /** Message of the last turn, for `retry`. */
  lastUserParts: readonly UserPart[] | null;
  nextKey: number;
  nextTurn: number;
}

/** Sessions and the turn script, shared by every fake harness built over it (one per "restart"). */
export interface FakeStore {
  readonly sessions: Map<SessionId, FakeSessionRecord>;
  readonly script: ScriptedTurn[];
  /** Slash commands, without the slash, that a message runs with no turn. */
  readonly commands: Set<string>;
  /** Sessions saved without canopy, by `savedId`. */
  readonly saved: Map<string, FakeSavedSession>;
  nextSession: number;
}

export interface FakeSavedSession {
  readonly sessionId: SessionId;
  readonly cwd: string;
  readonly firstMessage: string;
  readonly model: ModelRef;
  readonly entries: readonly TranscriptEntry[];
}

export function createFakeStore(): FakeStore {
  return { sessions: new Map(), script: [], commands: new Set(), saved: new Map(), nextSession: 1 };
}

export function nextEntryKey(record: FakeSessionRecord): EntryKey {
  const key = EntryKeySchema.parse(`${record.id}/e${record.nextKey}`);
  record.nextKey += 1;
  return key;
}
