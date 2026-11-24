/**
 * The meta line of a Needs-you row on the Next screen (W11.2): the pending `ask_user` question, or
 * the first line of the agent's last answer when the cause is `turn_finished`.
 */
import type { Context } from "@earendil-works/chord/context";
import type { ConversationId, EntryRecord, Harness } from "@earendil-works/pi-durable";
import { z } from "zod";
import { ASK_USER_TOOL_NAME } from "@/features/runs/ask-user";
import type { NeedsYouCause } from "@/features/threads/lifecycle/derive-status";
import { firstLine } from "./next-rows";

/** Newest entries read per Needs-you thread to find its meta line. */
const META_ENTRIES = 20;

const AskUserDetailsSchema = z.object({ question: z.string() });

/** Pure: the meta line from a thread's newest entries, newest first. */
export function needsYouMetaFrom(
  newestFirst: readonly Pick<EntryRecord, "model">[],
  cause: NeedsYouCause,
): string {
  for (const entry of newestFirst) {
    const message = entry.model?.[0];
    if (message === undefined) continue;
    if (cause === "ask_user") {
      if (message.role !== "toolResult" || message.toolName !== ASK_USER_TOOL_NAME) continue;
      const details = AskUserDetailsSchema.safeParse(message.details);
      return details.success ? firstLine(details.data.question) : "";
    }
    if (message.role !== "assistant") continue;
    const text = message.content
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("\n");
    if (text.trim() !== "") return firstLine(text);
  }
  return "";
}

/** Reads the meta line of one Needs-you thread from its transcript. */
export async function loadNeedsYouMeta({
  harness,
  conversationId,
  cause,
  context,
}: {
  harness: Harness;
  conversationId: ConversationId;
  cause: NeedsYouCause;
  context: Context;
}): Promise<string> {
  const conversation = await harness.conversation(conversationId, context);
  if (conversation === undefined) return "";
  const page = await conversation.entries(
    { order: "descending" },
    META_ENTRIES,
    undefined,
    context,
  );
  return needsYouMetaFrom(page.items, cause);
}
