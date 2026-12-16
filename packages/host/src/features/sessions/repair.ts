/**
 * Closes the tool calls a killed host left open (SP1, option1-rewrite.md "Durability"). pi writes
 * a message at `message_end`, so a host killed during a tool leaves the session file ending at the
 * assistant's `toolCall` with no result. pi would send "No result provided" on the next request
 * without writing it; a written error result tells the model and the views what happened.
 *
 * Only the calls of the branch's last assistant message are closed, and only when nothing but its
 * own tool results follows it: a call further back was already answered by pi's tool loop or
 * skipped, and a result appended at the tail would land out of order.
 */
import type { SessionManager } from "@earendil-works/pi-coding-agent";

export const INTERRUPTED_TOOL_TEXT =
  "Tool did not finish: the pi host stopped while it ran. Its outcome is unknown.";

type Branch = ReturnType<SessionManager["getBranch"]>;

/** The open calls to close: the last assistant message's calls with no result after it. */
export function danglingToolCalls(branch: Branch): { id: string; name: string }[] {
  const results = new Set<string>();
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i];
    if (entry?.type !== "message") continue;
    const { message } = entry;
    if (message.role === "toolResult") {
      results.add(message.toolCallId);
      continue;
    }
    if (message.role !== "assistant") return [];
    return message.content.flatMap((block) =>
      block.type === "toolCall" && !results.has(block.id)
        ? [{ id: block.id, name: block.name }]
        : [],
    );
  }
  return [];
}

/** Appends an error result for each open call; returns how many it wrote. */
export function repairDanglingToolCalls(
  sessionManager: Pick<SessionManager, "getBranch" | "appendMessage">,
  now: () => number = Date.now,
): number {
  const open = danglingToolCalls(sessionManager.getBranch());
  for (const call of open) {
    sessionManager.appendMessage({
      role: "toolResult",
      toolCallId: call.id,
      toolName: call.name,
      isError: true,
      timestamp: now(),
      content: [{ type: "text", text: INTERRUPTED_TOOL_TEXT }],
    });
  }
  return open.length;
}
