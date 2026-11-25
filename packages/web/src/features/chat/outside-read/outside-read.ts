/**
 * Outside-read requests (`.pi/tasks/outside-reads.md`, Design 3 and 4): a discuss read tool
 * (`read`, `ls`, `grep`, `run`) asked for a path outside the repo whose folder the user has not
 * allowed. Its result carries `details: { kind: "outside-read-request", path, dir }`; the
 * transcript draws that call as an approval card. Pure; no React.
 */
import {
  OutsideReadRequestDetailsSchema,
  type OutsideReadDecision,
  type OutsideReadRequestDetails,
} from "@pi-canopy/shared/api/endpoints";
import {
  userText,
  type ToolResultMessage,
  type TranscriptRow,
} from "../transcript/transcript-model";

/** The request in a tool result's `details`, or undefined when the result is not one. */
export function outsideReadRequest(
  result: ToolResultMessage | undefined,
): OutsideReadRequestDetails | undefined {
  const parsed = OutsideReadRequestDetailsSchema.safeParse(result?.details);
  return parsed.success ? parsed.data : undefined;
}

/**
 * The user message the server sends for a decision (`decisionText` in
 * `server/src/features/runs/outside-reads/outside-read-route.ts`).
 */
export function decisionText(decision: OutsideReadDecision, dir: string): string {
  return `${decision === "allow" ? "Allowed" : "Denied"} reading ${dir}.`;
}

function decisionOf(text: string, dir: string): OutsideReadDecision | undefined {
  const trimmed = text.trim();
  if (trimmed === decisionText("allow", dir)) return "allow";
  if (trimmed === decisionText("deny", dir)) return "deny";
  return undefined;
}

/**
 * Each answered request's decision, by tool call id. The first later user message that reads
 * `Allowed reading <dir>.` or `Denied reading <dir>.` for its folder decides it. Usually that is
 * the next user message; when one reply asked for two folders, the second answer comes after the
 * first one's message. Until then the card keeps its buttons. Deny stores nothing on the thread,
 * so the transcript is the only record of it.
 */
export function outsideReadDecisions(
  rows: readonly TranscriptRow[],
): ReadonlyMap<string, OutsideReadDecision> {
  const decisions = new Map<string, OutsideReadDecision>();
  let waiting: { callId: string; dir: string }[] = [];
  for (const row of rows) {
    if (row.kind === "assistant") {
      for (const part of row.message.content) {
        if (part.type !== "toolCall") continue;
        const request = outsideReadRequest(row.results.get(part.id));
        if (request !== undefined) waiting.push({ callId: part.id, dir: request.dir });
      }
    } else if (row.kind === "user" && waiting.length > 0) {
      const text = userText(row.message.content);
      waiting = waiting.filter(({ callId, dir }) => {
        const decision = decisionOf(text, dir);
        if (decision === undefined) return true;
        decisions.set(callId, decision);
        return false;
      });
    }
  }
  return decisions;
}
