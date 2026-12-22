/** `ask` and `reply`: a node asks another node or the user, and stops until the answer comes. */
import {
  ASK_TOOL_NAME,
  AskArgsSchema,
  REPLY_TOOL_NAME,
  ReplyArgsSchema,
} from "@pi-canopy/shared/canopy-tools/messaging";
import type { AskKind } from "@pi-canopy/shared/cards/cards";
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import { z } from "zod";
import { END_YOUR_TURN } from "../cards/ask-user";
import type { Found } from "../children/subtree";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import { defineNodeTool, type NodeTool, toolError, toolText } from "../tools/define-tool";
import type { Asks } from "./asks";

const USER_KINDS: ReadonlySet<AskKind> = new Set(["product", "secret", "permission"]);

/** Only the targets that are built: no `{ ownerOf }` and no driver. */
const AskToolArgsSchema = AskArgsSchema.omit({ to: true, escalate: true }).extend({
  to: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .describe(
      'Who answers: "parent", "you" (the user), or the id or title of a node in this tree.',
    ),
});

/** The node `ref` names, or null for the user. */
function targetOf({
  records,
  asker,
  ref,
}: {
  records: Pick<ThreadRecords, "listThreads">;
  asker: ThreadRecord;
  ref: string;
}): Found<ThreadId | null> {
  if (ref === "you") return { ok: true, value: null };
  if (ref === "parent") return { ok: true, value: asker.parentId };
  const members = records.listThreads({ treeId: asker.treeId, archived: true });
  const bare = ref.replace(/^thread:/, "");
  const byId = members.find((thread) => thread.id === bare);
  const titled = members.filter((thread) => thread.title === bare);
  const running = titled.filter((thread) => thread.lifecycle === "active");
  const found =
    byId ?? (titled.length === 1 ? titled[0] : running.length === 1 ? running[0] : undefined);
  if (found === undefined) {
    const nodes = members
      .filter((thread) => thread.lifecycle === "active" && thread.id !== asker.id)
      .map((thread) => `- ${thread.id} "${thread.title}"`);
    return {
      ok: false,
      error:
        `${titled.length > 1 ? "More than one node" : "No node"} in this tree is titled "${ref}". ` +
        (nodes.length === 0 ? "No other node runs now." : `Use an id:\n${nodes.join("\n")}`),
    };
  }
  return found.id === asker.id
    ? { ok: false, error: "You cannot ask yourself." }
    : { ok: true, value: found.id };
}

export function createAskTools({
  records,
  asks,
  kick,
}: {
  records: Pick<ThreadRecords, "getThread" | "listThreads">;
  asks: Pick<Asks, "send" | "reply">;
  kick: (treeId: TreeId) => void;
}): { readonly ask: NodeTool; readonly reply: NodeTool } {
  return {
    ask: defineNodeTool({
      name: ASK_TOOL_NAME,
      description:
        "Ask your parent, another node or the user a question you cannot answer yourself. The " +
        "call returns at once; end your turn after it, and the answer arrives as your next message.",
      args: AskToolArgsSchema,
      execute({ to, kind, question }, call) {
        const asker = records.getThread(call.threadId);
        if (asker === undefined) return toolError("This node has no record.");
        const target: Found<ThreadId | null> = USER_KINDS.has(kind)
          ? { ok: true, value: null }
          : targetOf({ records, asker, ref: to });
        if (!target.ok) return toolError(target.error);
        const ask = asks.send({ threadId: asker.id, to: target.value, kind, question });
        const answerer =
          ask.to === null ? "the user" : `"${records.getThread(ask.to)?.title ?? ask.to}"`;
        return {
          ...toolText(`The question was sent to ${answerer}. ${END_YOUR_TURN}`),
          afterCommit: async () => kick(asker.treeId),
        };
      },
    }),
    reply: defineNodeTool({
      name: REPLY_TOOL_NAME,
      description: "Answer a question another node asked you, with the ask id from its message.",
      args: ReplyArgsSchema,
      execute({ askId, answer }, call) {
        const replied = asks.reply({ askId, answer, by: call.threadId });
        if (!replied.ok) return toolError(replied.error);
        return {
          ...toolText("Your answer was sent."),
          async afterCommit() {
            const treeId = records.getThread(call.threadId)?.treeId;
            if (treeId !== undefined) kick(treeId);
          },
        };
      },
    }),
  };
}
