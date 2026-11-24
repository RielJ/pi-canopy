/**
 * Run-first skills (loop factory FR-S5): the blocks of a thread's `runFirst` skills start its first
 * user turn, before the brief, as pi's `/skill:name` would.
 *
 * "First" is recorded, not inferred from history: a fork sees its parent's user messages, and a
 * queued first input is not in the transcript yet. `RunFirstSent` (keyed by thread id) is set in
 * the commit that submits the prefixed turn. A later send, or a retry of the first one, finds it set
 * and sends its text unchanged; a retry also reuses its `requestId`, so Durable returns the
 * submission that already carries the prefix.
 */
import type { TextContent } from "@earendil-works/pi-ai";
import { defineDocFamily, type Tx, type UserInput } from "@earendil-works/pi-durable";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { withRunFirst } from "./thread-skills";

export type RunFirstSentDoc = { sent: boolean };

/** `canopy.runFirstSent`, keyed by thread id: whether the run-first prefix went out. */
export const RunFirstSent = defineDocFamily<RunFirstSentDoc, RunFirstSentDoc>({
  kind: "canopy.runFirstSent",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: () => true,
});

/**
 * The run-first prefix of a thread, read from disk now; `undefined` when it picked none or none of
 * them is on disk. The skills feature provides it (`SkillsFeature.runFirstText`).
 */
export type RunFirstText = (input: {
  readonly threadId: string;
  readonly thread: ThreadDoc;
  readonly root: ThreadDoc;
}) => Promise<string | undefined>;

/** `content` with `prefix` at the start of its first text part (a new part when it has none). */
export function prefixUserInput(prefix: string, content: UserInput): UserInput {
  if (typeof content === "string") return withRunFirst(prefix, content);
  const first = content.findIndex((part) => part.type === "text");
  if (first === -1) return [{ type: "text", text: prefix } satisfies TextContent, ...content];
  return content.map((part, i) =>
    i === first && part.type === "text" ? { ...part, text: withRunFirst(prefix, part.text) } : part,
  );
}

/**
 * In the submitting commit: `content` prefixed when this is the thread's first prefixed turn, and
 * the mark set. No prefix: `content` unchanged and nothing written.
 */
export async function firstTurnContent(
  tx: Tx,
  threadId: string,
  prefix: string | undefined,
  content: UserInput,
): Promise<UserInput> {
  if (prefix === undefined) return content;
  const mark = await tx.doc(RunFirstSent, threadId, { sent: false });
  if (mark.sent) return content;
  mark.sent = true;
  return prefixUserInput(prefix, content);
}
