/**
 * Tree workflow C5b: a Done node answers an ask from a reply-only fork of its conversation. The
 * fork is no tree node: it has no thread row, no worktree, and only `reply` and `branch_read`. This
 * conversation doc, written in the fork's creating commit, names the node it answers for, so
 * `reply` journals the answer as that node's and `branch_read` reads that node's branch.
 */
import {
  type ConversationId,
  configure,
  defineDoc,
  type DocumentReader,
  type Extension,
  type Harness,
  ProviderDoc,
} from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";

export type ReplyForDoc = {
  /** The Done node's thread id; empty on a conversation that is no reply fork. */
  nodeId: string;
  askId: string;
};

export const ReplyForDocs = defineDoc<ReplyForDoc>({
  kind: "canopy.replyFor",
  version: 1,
  scope: "conversation",
  history: "latest",
  // A fork of a reply fork is no reply fork.
  fork: "initial",
  initial: () => ({ nodeId: "", askId: "" }),
  checkpointWhen: () => true,
});

/** The node `conversationId` answers for, when it is a reply fork. */
export async function replyForOf(
  reader: Pick<DocumentReader, "snapshot">,
  conversationId: ConversationId,
  context: Context,
): Promise<string | undefined> {
  const doc = await reader.snapshot(ReplyForDocs, conversationId, context);
  return doc === undefined || doc.nodeId === "" ? undefined : doc.nodeId;
}

/** The tool the reply fork reads its node's branch with. */
export const BRANCH_READ_TOOL_NAME = "branch_read";

/** Tool rounds a reply fork takes at most: a few reads, then `reply`. */
export const REPLY_MAX_TURNS = 6;

/**
 * Opens the reply-only fork a Done node answers an ask in (C5b): a fork of its conversation at its
 * latest entry, so it remembers what it built, with only `extension`'s tools (`reply`,
 * `branch_read`), no `cwd` (no worktree, no coding tools) and a `canopy.replyFor` doc naming the
 * node. As the side-quest writer does, it copies the provider session id for a cache hit.
 */
export function createOpenReplyConversation(input: {
  readonly harness: Pick<Harness, "conversation" | "commit" | "snapshot">;
  readonly conversationOf: (threadId: string) => ConversationId | undefined;
  /** The reply extension: `reply` and `branch_read` only. */
  readonly extension: () => Extension | undefined;
  readonly context: Context;
}): (request: { nodeId: string; askId: string }) => Promise<ConversationId | undefined> {
  const { harness, context } = input;
  return async ({ nodeId, askId }) => {
    const extension = input.extension();
    const id = input.conversationOf(nodeId);
    if (extension === undefined || id === undefined) return undefined;
    const conversation = await harness.conversation(id, context);
    if (conversation === undefined) return undefined;
    const at = await harness.commit((tx) => tx.latestEntryId(id), context);
    if (at === undefined) return undefined;
    const provider = await harness.snapshot(ProviderDoc, id, context);
    const fork = await conversation.fork(
      at,
      {
        ownership: { kind: "ownerless" },
        init: async (tx, forkId) => {
          const doc = await tx.doc(ReplyForDocs, forkId);
          doc.nodeId = nodeId;
          doc.askId = askId;
          await configure(tx, forkId, {
            extensions: [extension],
            tools: null,
            modelTools: null,
            cwd: null,
            maxTurns: REPLY_MAX_TURNS,
          });
          if (provider !== undefined) {
            const copy = await tx.doc(ProviderDoc, forkId);
            copy.sessionId = provider.sessionId;
          }
        },
      },
      context,
    );
    return fork.id;
  };
}
