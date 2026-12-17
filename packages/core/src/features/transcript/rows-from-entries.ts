import type { Capabilities } from "@pi-canopy/shared/harness";
import type {
  AssistantRow,
  NoticeRow,
  TranscriptRow,
  UserRow,
} from "@pi-canopy/shared/transcript/transcript-rows";
import type { TranscriptEntry } from "@/features/harness/port/transcript";
import type { UsageView } from "@pi-canopy/shared/usage";

type UserEntry = Extract<TranscriptEntry, { readonly kind: "user" }>;
type AssistantEntry = Extract<TranscriptEntry, { readonly kind: "assistant" }>;
type NoticeEntry = Extract<TranscriptEntry, { readonly kind: "notice" }>;

/**
 * The timestamp of an entry the harness gave none for. `0` is plainly wrong on screen, which beats
 * a made-up time; an adapter that knows the time sets `at`.
 */
const UNKNOWN_AT = 0;

export function userRowFrom(args: {
  readonly entry: UserEntry;
  readonly seq: number;
  readonly capabilities: Capabilities;
}): UserRow {
  const { entry, seq, capabilities } = args;
  return {
    kind: "user",
    key: entry.key,
    seq,
    at: entry.at ?? UNKNOWN_AT,
    parts: [...entry.parts],
    forkable: capabilities.fork.on,
  };
}

/**
 * `turnEnd` true is the turn's last reply and the only one that shows usage: `usage` is then the
 * reported usage, or `null` when the harness reported none (US-2). Not a turn end: no `usage`.
 */
export function assistantRowFrom(args: {
  readonly entry: AssistantEntry;
  readonly seq: number;
  readonly capabilities: Capabilities;
  readonly turnEnd: boolean;
  readonly usage: UsageView | null;
  /** The turn's wall time, which only the live stream knows (F50). Absent: not shown. */
  readonly durationMs?: number;
}): AssistantRow {
  const { entry, seq, capabilities, turnEnd, usage, durationMs } = args;
  return {
    kind: "assistant",
    key: entry.key,
    seq,
    at: entry.at ?? UNKNOWN_AT,
    parts: [...entry.parts],
    end: entry.end ?? "done",
    ...(entry.error === undefined ? {} : { error: entry.error }),
    turnEnd,
    ...(turnEnd ? { usage } : {}),
    ...(turnEnd && durationMs !== undefined ? { durationMs } : {}),
    forkable: capabilities.fork.on,
  };
}

export function noticeRowFrom(args: {
  readonly entry: NoticeEntry;
  readonly seq: number;
}): NoticeRow {
  const { entry, seq } = args;
  return {
    kind: "notice",
    key: entry.key,
    seq,
    notice: entry.notice ?? "compaction",
    text: entry.text,
  };
}

/**
 * The rows a saved transcript shows (CT-2). A row's `seq` is its entry's position, so a usage entry
 * takes a number it never shows; `firstSeq` is the position of `entries[0]`.
 *
 * A turn's last reply is an assistant entry no assistant entry follows. The usage entry right after
 * it, if any, is that reply's usage. The port has no turn marker on entries, so a turn a steer split
 * ends its first part at the steer.
 */
export function rowsFromEntries(args: {
  readonly entries: readonly TranscriptEntry[];
  readonly capabilities: Capabilities;
  readonly firstSeq?: number;
}): TranscriptRow[] {
  const { entries, capabilities, firstSeq = 0 } = args;
  const rows: TranscriptRow[] = [];
  entries.forEach((entry, index) => {
    const seq = firstSeq + index;
    switch (entry.kind) {
      case "user":
        rows.push(userRowFrom({ entry, seq, capabilities }));
        return;
      case "assistant": {
        const next = entries[index + 1];
        const turnEnd = next?.kind !== "assistant";
        const usage = next?.kind === "usage" ? next.usage : null;
        rows.push(assistantRowFrom({ entry, seq, capabilities, turnEnd, usage }));
        return;
      }
      case "notice":
        rows.push(noticeRowFrom({ entry, seq }));
        return;
      case "usage":
        return;
      default: {
        const _exhaustive: never = entry;
        return _exhaustive;
      }
    }
  });
  return rows;
}
