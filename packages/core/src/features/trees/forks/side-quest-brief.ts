/** What the small model gets to write a side quest's brief, and the brief without it. */
import type { TranscriptEntry } from "@/features/harness/port/transcript";

export type QuestRequest = {
  readonly title: string;
  readonly instruction?: string | undefined;
};

/** The conversation's newest characters the model reads. What was said last matters most. */
export const CONVERSATION_MAX = 60_000;

export const BRIEF_SYSTEM_PROMPT = [
  "The user is spinning off a side quest from a conversation with a coding agent. The side quest",
  "starts in a fresh conversation that sees only its brief. Write that brief: the goal, the context",
  "from the conversation it needs, and any constraints. Do not answer the conversation or do the",
  "work. Reply with the brief only, in a few short lines.",
].join(" ");

/** What the user and the agent wrote, without tool calls. Empty when neither wrote a thing. */
export function conversationText(entries: readonly TranscriptEntry[]): string {
  const text = entries
    .flatMap((entry) => {
      if (entry.kind !== "user" && entry.kind !== "assistant") return [];
      const said = entry.parts
        .flatMap((part) => (part.type === "text" ? [part.markdown] : []))
        .join("\n")
        .trim();
      return said === "" ? [] : [`${entry.kind === "user" ? "User" : "Agent"}: ${said}`];
    })
    .join("\n\n");
  return text.slice(-CONVERSATION_MAX);
}

export const briefRequestText = (
  { title, instruction }: QuestRequest,
  conversation: string,
): string =>
  [
    `<conversation>\n${conversation}\n</conversation>`,
    `Side quest: ${title}\nInstruction: ${instruction ?? "none"}`,
  ].join("\n\n");

/** The user's own words. */
export const fallbackBrief = ({ title, instruction }: QuestRequest): string =>
  instruction === undefined ? `Goal: ${title}.` : `Goal: ${title}. ${instruction}`;
