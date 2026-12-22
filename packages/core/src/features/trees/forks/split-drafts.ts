/** What the small model gets to split a conversation, and the drafts it answers with. */
import { ThreadModeSchema } from "@pi-canopy/shared/threads/thread-fields";
import { TextSchema, TitleSchema } from "@pi-canopy/shared/threads/thread-requests";
import { z } from "zod";
import { jsonReply } from "@/lib/json-reply";
import { MAX_CHILDREN_PER_CALL } from "../children/child-args";

export const SPLIT_SYSTEM_PROMPT = [
  "Split the work discussed in a conversation with a coding agent into threads the user can run on",
  "their own. Each thread starts in a fresh conversation that sees only its brief. Do not answer the",
  "conversation or do the work. Reply with one JSON object only, no markdown:",
  '{"threads": [{"title": string, "brief": string, "mode": "discuss" | "build", "dependsOn": number[]}]}.',
  "title: short and unique. brief: the goal, what done means, and the context it needs.",
  "mode: build to change code, discuss to explore and decide.",
  "dependsOn: the 0-based indexes of earlier threads in the list that must be done first.",
  `Give at most ${MAX_CHILDREN_PER_CALL} threads, each after the ones it depends on.`,
].join(" ");

const DraftSchema = z.object({
  title: TitleSchema,
  brief: TextSchema,
  mode: ThreadModeSchema,
  dependsOn: z.array(z.int().min(0)).default([]),
});
export type SplitDraft = z.infer<typeof DraftSchema>;

const ReplySchema = z.object({ threads: z.array(DraftSchema).min(1).max(MAX_CHILDREN_PER_CALL) });

export const splitRequestText = (hint: string | undefined, conversation: string): string =>
  `<conversation>\n${conversation}\n</conversation>\n\nHint from the user: ${hint ?? "none"}`;

/**
 * The drafts of a reply, or undefined when it is not the asked-for JSON. A draft can only depend on
 * an earlier one, so the drafts never wait for each other in a circle.
 */
export function parseSplitDrafts(reply: string): SplitDraft[] | undefined {
  const parsed = ReplySchema.safeParse(jsonReply(reply));
  if (!parsed.success) return undefined;
  return parsed.data.threads.map((draft, index) => ({
    ...draft,
    dependsOn: [...new Set(draft.dependsOn)].filter((on) => on < index),
  }));
}
