/**
 * What a send does with a thread's picked skills, inside the submitting commit:
 * - Run-first (loop factory FR-S5): the blocks of the thread's `runFirst` skills start its first
 *   user turn, before the brief, as pi's `/skill:name` would.
 * - Missing (FR-S7): a picked skill gone from disk gets one `canopy.notice` (`skill_missing`) in
 *   the thread; the thread runs without it.
 *
 * Both are recorded, not inferred from history: a fork sees its parent's user messages, and a
 * queued first input is not in the transcript yet. `ThreadSkillMarks` (keyed by thread id) is
 * written in the commit that submits the prefixed turn or the notice. A later send, or a retry of
 * the first one, finds the marks set and adds nothing; a retry also reuses its `requestId`, so
 * Durable returns the submission that already carries the prefix.
 */
import type { TextContent } from "@earendil-works/pi-ai";
import {
  type Conversation,
  defineDocFamily,
  type Tx,
  type UserInput,
} from "@earendil-works/pi-durable";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import {
  CANOPY_NOTICE_KIND,
  type CanopyNoticeData,
} from "@pi-canopy/shared/threads/transcript-entries";
import { withRunFirst } from "./thread-skills";

export type ThreadSkillMarksDoc = {
  /** The run-first prefix went out with a user turn. */
  runFirstSent: boolean;
  /** Picked skills already named in a `skill_missing` notice. */
  missingNoticed: string[];
};

/** `canopy.threadSkillMarks`, keyed by thread id. */
export const ThreadSkillMarks = defineDocFamily<ThreadSkillMarksDoc, ThreadSkillMarksDoc>({
  kind: "canopy.threadSkillMarks",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: () => true,
});

/** A thread's picked skills at send time, read from disk now. */
export type SendSkills = {
  /** The run-first blocks; `undefined` when it picked none or none of them is on disk. */
  readonly prefix: string | undefined;
  /** Picked or run-first names not on disk (or unreadable), in pick order. */
  readonly missing: readonly string[];
};

/** Provided by the skills feature (`SkillsFeature.skillsAtSend`). */
export type SkillsAtSend = (input: {
  readonly threadId: string;
  readonly thread: ThreadDoc;
  readonly root: ThreadDoc;
}) => Promise<SendSkills>;

export const NO_SEND_SKILLS: SendSkills = { prefix: undefined, missing: [] };

/** `content` with `prefix` at the start of its first text part (a new part when it has none). */
export function prefixUserInput(prefix: string, content: UserInput): UserInput {
  if (typeof content === "string") return withRunFirst(prefix, content);
  const first = content.findIndex((part) => part.type === "text");
  if (first === -1) return [{ type: "text", text: prefix } satisfies TextContent, ...content];
  return content.map((part, i) =>
    i === first && part.type === "text" ? { ...part, text: withRunFirst(prefix, part.text) } : part,
  );
}

/** The notice sentence for `skills` gone from disk. */
export function skillMissingText(skills: readonly string[]): string {
  const names = skills.join(", ");
  return skills.length === 1
    ? `Skill ${names} is missing from disk; this thread runs without it.`
    : `Skills ${names} are missing from disk; this thread runs without them.`;
}

const NO_MARKS: ThreadSkillMarksDoc = { runFirstSent: false, missingNoticed: [] };

/**
 * In its own commit, before the send's commit: writes one `skill_missing` notice naming the
 * missing skills not noticed yet. Its own commit because Durable's `submit` reads tables, which a
 * commit may not do after a `write` submission; it also puts the notice above the user's turn.
 */
export async function noticeMissingSkills({
  tx,
  conversation,
  threadId,
  missing,
}: {
  tx: Tx;
  conversation: Conversation;
  threadId: string;
  missing: readonly string[];
}): Promise<void> {
  if (missing.length === 0) return;
  const marks = await tx.doc(ThreadSkillMarks, threadId, NO_MARKS);
  const fresh = missing.filter((name) => !marks.missingNoticed.includes(name));
  if (fresh.length === 0) return;
  marks.missingNoticed = [...marks.missingNoticed, ...fresh];
  await conversation.submit(tx, {
    type: "write",
    entry: {
      kind: CANOPY_NOTICE_KIND,
      data: {
        cause: "skill_missing",
        text: skillMissingText(fresh),
        skills: fresh,
      } satisfies CanopyNoticeData,
    },
  });
}

/**
 * In the submitting commit: `content` prefixed when this is the thread's first prefixed turn, and
 * the mark set. No prefix: `content` unchanged and nothing written.
 */
export async function applyRunFirst({
  tx,
  threadId,
  prefix,
  content,
}: {
  tx: Tx;
  threadId: string;
  prefix: string | undefined;
  content: UserInput;
}): Promise<UserInput> {
  if (prefix === undefined) return content;
  const marks = await tx.doc(ThreadSkillMarks, threadId, NO_MARKS);
  if (marks.runFirstSent) return content;
  marks.runFirstSent = true;
  return prefixUserInput(prefix, content);
}
