/**
 * `remove_node`: drops a node and every open node below it; their runs stop. `mark-dropped.ts` has
 * what happens to the nodes that waited for it.
 *
 * Removing work that started needs the user's yes: the call then changes nothing, opens a card on
 * the lead and parks it. The answer reads the records again, because the tree moved on meanwhile.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { AfterDrop } from "@pi-canopy/shared/threads/thread-requests";
import { END_YOUR_TURN } from "../cards/ask-user";
import type { CardStore } from "../cards/card-store";
import { clipCardText } from "../cards/card-text";
import { canopyNote, idAndTitle } from "../messages/node-texts";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import type { NodeOutbox } from "../sessions/node-outbox";
import type { NodeSessions } from "../sessions/node-sessions";
import { defineNodeTool, type NodeTool, toolError, toolText } from "../tools/define-tool";
import { RemoveNodeArgsSchema } from "./child-args";
import { isOpen, stateName } from "./child-state";
import { markDropped, tellPausedLeads } from "./mark-dropped";
import type { ChildScheduler } from "./scheduler";
import { type OpenTarget, openTarget } from "./subtree";

/** What a removal did, in words, and its effects outside the store once it committed. */
type Removal = { readonly text: string; readonly afterCommit: () => Promise<void> };

export interface NodeRemoval {
  readonly tool: NodeTool;
  /**
   * Applies the user's answer and tells the lead. For use inside a batch; run what it returns once
   * that committed.
   */
  answered(args: {
    readonly leadId: ThreadId;
    readonly targetId: ThreadId;
    readonly title: string;
    readonly isYes: boolean;
    readonly after?: AfterDrop | undefined;
    /** Unique per question: the message to the lead goes out once. */
    readonly key: string;
  }): () => Promise<void>;
}

/** What goes when the target is removed. */
const openWithin = ({ tree, target }: OpenTarget): ThreadRecord[] =>
  tree.members.filter((thread) => isOpen(thread) && tree.isWithin(thread.id, target.id));

const isStarted = (thread: ThreadRecord): boolean => thread.lifecycle === "active";

export function createNodeRemoval({
  records,
  cards,
  outbox,
  scheduler,
  sessions,
  onDropped,
}: {
  records: ThreadRecords;
  cards: Pick<CardStore, "list" | "open">;
  outbox: Pick<NodeOutbox, "post">;
  scheduler: Pick<ChildScheduler, "kick" | "startReady">;
  sessions: Pick<NodeSessions, "stopRun">;
  /** Ends what removed nodes wait on. Runs in the transaction that drops them. */
  onDropped: (ids: readonly ThreadId[]) => void;
}): NodeRemoval {
  function remove(
    found: OpenTarget,
    { after, key }: { after: AfterDrop | undefined; key: string },
  ): Removal {
    const { tree, target } = found;
    const within = openWithin(found);
    const dropped = markDropped(records, { target, within, after });
    onDropped(dropped.nodes.map(({ id }) => id));
    const paused = tellPausedLeads(outbox, { dropped, target, readerId: tree.editor.id, key });
    const stopped = within.filter(isStarted).map(({ id }) => id);
    const unblocked = scheduler.startReady(target.treeId);
    const others = within.length - 1;
    const later = dropped.nodes.slice(within.length);
    const names = (nodes: readonly ThreadRecord[]) => nodes.map(idAndTitle).join(", ");
    return {
      text: [
        `Removed ${idAndTitle(target)}${others > 0 ? ` and ${others} node(s) below it` : ""}.`,
        ...(later.length > 0 ? [`Also removed, because they came after it: ${names(later)}.`] : []),
        ...(dropped.kept.length > 0
          ? [`Not removed, because their work has started: ${names(dropped.kept)}.`]
          : []),
        ...(stopped.length > 0 ? [`Stopped: ${tree.titles(stopped)}.`] : []),
        ...(unblocked.length > 0 ? [`Started: ${tree.titles(unblocked)}.`] : []),
        ...(paused === undefined ? [] : [paused]),
      ].join("\n"),
      async afterCommit() {
        scheduler.kick(target.treeId);
        await Promise.all(stopped.map((id) => sessions.stopRun(id)));
      },
    };
  }

  /** Opens the card, unless one about the same node is open. */
  function askUser(
    found: OpenTarget,
    args: { reason: string; after: AfterDrop | undefined; key: string },
  ): void {
    const { tree, target } = found;
    const isAsked = cards
      .list({ threadId: tree.editor.id })
      .some(
        ({ purpose, state }) =>
          state.kind === "open" && purpose.kind === "removeNode" && purpose.targetId === target.id,
      );
    if (isAsked) return;
    const nodes = openWithin(found).map((thread) => `- "${thread.title}" (${stateName(thread)})`);
    cards.open({
      threadId: tree.editor.id,
      sourceKey: `remove-node:${args.key}`,
      content: {
        kind: "prompt",
        origin: "canopy",
        prompt: {
          kind: "confirm",
          title: clipCardText(`Remove "${target.title}"?`),
          message: clipCardText(
            `Why: ${args.reason}\n\nThese stop and are removed:\n${nodes.join("\n")}` +
              (args.after === "drop"
                ? "\n\nThe nodes after it that have not started are removed too."
                : ""),
          ),
        },
      },
      purpose: {
        kind: "removeNode",
        targetId: target.id,
        title: target.title,
        ...(args.after === undefined ? {} : { after: args.after }),
      },
    });
  }

  return {
    tool: defineNodeTool({
      name: "remove_node",
      description:
        "Remove a node below you that is not done, with every open node below it; their runs " +
        "stop. When one of them has started, the user is asked first. `after` says what happens to " +
        "the nodes after it. Any other node that waited for it is paused until you change its wait.",
      args: RemoveNodeArgsSchema,
      execute({ threadId: ref, reason, after }, { threadId, key }) {
        const found = openTarget({ records, editorId: threadId, ref });
        if (!found.ok) return toolError(found.error);
        if (!openWithin(found.value).some(isStarted)) {
          const { text, afterCommit } = remove(found.value, { after, key });
          return { ...toolText(text), afterCommit };
        }
        askUser(found.value, { reason, after, key });
        const { target } = found.value;
        return {
          ...toolText(
            `Nothing is removed yet: ${idAndTitle(target)} has work that started, so the user is asked ` +
              `first. ${END_YOUR_TURN}`,
          ),
          // A parked lead leaves room for the next child.
          afterCommit: async () => scheduler.kick(target.treeId),
        };
      },
    }),

    answered({ leadId, targetId, title, isYes, after, key }) {
      const tell = (text: string) => outbox.post({ key, threadId: leadId, text: canopyNote(text) });
      const name = idAndTitle(records.getThread(targetId) ?? { title });
      const found = openTarget({ records, editorId: leadId, ref: targetId });
      if (!found.ok) {
        tell(
          `The user answered your question about removing ${name}, but nothing changed. ` +
            found.error,
        );
        return async () => {};
      }
      if (!isYes) {
        tell(`The user said no: ${name} is not removed. Keep it in the plan.`);
        return async () => {};
      }
      const { text, afterCommit } = remove(found.value, { after, key });
      tell(`The user agreed. ${text}`);
      return afterCommit;
    },
  };
}
