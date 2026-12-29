/**
 * What a node has to say for itself: the text of its last report, else its last reply. Read from
 * the session's transcript, which is where the harness keeps both.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import { z } from "zod";
import type { TranscriptEntry } from "@/features/harness/port/transcript";
import { ok, type Result } from "@/features/harness/port/result";
import type { ThreadRecords } from "../records/thread-records";
import type { NodeSessions, SessionFailure } from "../sessions/node-sessions";

/** Only the text: a report from before `result` existed has nothing else. */
const ReportedSchema = z.object({ text: z.string().trim().min(1) });

/** Undefined when the node has written nothing yet. */
export type SummaryOf = (threadId: ThreadId) => Promise<Result<string | undefined, SessionFailure>>;

export function lastSummary(entries: readonly TranscriptEntry[]): string | undefined {
  let reply: string | undefined;
  for (const entry of entries.toReversed()) {
    if (entry.kind !== "assistant") continue;
    for (const part of entry.parts.toReversed()) {
      if (part.type !== "toolCall" || part.name !== "report" || part.status !== "done") continue;
      const args = ReportedSchema.safeParse(part.args);
      if (args.success) return args.data.text;
    }
    const text = entry.parts
      .flatMap((part) => (part.type === "text" ? [part.markdown] : []))
      .join("\n\n")
      .trim();
    if (reply === undefined && text !== "") reply = text;
  }
  return reply;
}

export function createSummaryOf({
  records,
  sessions,
}: {
  records: Pick<ThreadRecords, "getThread">;
  sessions: Pick<NodeSessions, "ensureSession">;
}): SummaryOf {
  return async (threadId) => {
    if (records.getThread(threadId)?.sessionId == null) return ok(undefined);
    const session = await sessions.ensureSession(threadId);
    if (!session.ok) return session;
    const { sessionId, harness } = session.value;
    const entries = await harness.transcript({ sessionId });
    return ok(entries.ok ? lastSummary(entries.value) : undefined);
  };
}
