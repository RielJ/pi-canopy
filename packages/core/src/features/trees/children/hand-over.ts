/**
 * One thing that a node makes for another one (`waitsFor` with `until: handed_over`).
 *
 * - The node that owes it knows: from its brief, or from a message when the need came later. It
 *   cannot report `done` before it handed the thing over or said that it cannot.
 * - The waiting node starts with what it got in its brief. Once it runs, a newer version reaches it
 *   as a message.
 * - What never comes pauses the waiting node (`paused.ts`), and its lead is told.
 */
import { randomUUID } from "node:crypto";
import { HandFilesSchema, MESSAGE_TEXT_MAX } from "@pi-canopy/shared/canopy-tools/messaging";
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import { z } from "zod";
import { err, ok, type Result } from "@/features/harness/port/result";
import { canopyNote, findNode, handedOverText, idAndTitle, owedText } from "../messages/node-texts";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import type { NodeOutbox } from "../sessions/node-outbox";
import { defineLoadingTool, type NodeTool, toolError, toolText } from "../tools/define-tool";
import { type HandFiles, withFiles } from "../worktrees/hand-files";
import { isOpen } from "./child-state";
import { byThreadId, tellPaused } from "./paused";
import type { ChildScheduler } from "./scheduler";

type Owed = { readonly to: ThreadRecord; readonly need: string };

const isOwed = (node: ThreadRecord, from: ThreadId): boolean => {
  const state = node.handOvers[from];
  return isOpen(node) && !node.archived && (state === "open" || state === "told");
};

/** What `from` still has to hand over. */
export const owedBy = (
  records: Pick<ThreadRecords, "listThreads">,
  from: Pick<ThreadRecord, "id" | "treeId">,
): Owed[] =>
  records
    .listThreads({ treeId: from.treeId, archived: true })
    .filter((node) => isOwed(node, from.id))
    .map((to) => ({ to, need: to.needs[from.id] ?? "what it waits for" }));

/** Tells running nodes what they owe since the last time. Runs inside a batch. */
export function tellOwed(
  {
    records,
    outbox,
  }: {
    readonly records: Pick<ThreadRecords, "listThreads" | "setHandOver" | "updateThread">;
    readonly outbox: Pick<NodeOutbox, "post">;
  },
  treeId: TreeId,
): void {
  const members = records.listThreads({ treeId, archived: true });
  for (const from of members) {
    if (from.lifecycle !== "active") continue;
    const untold = members.filter(
      (node) => isOwed(node, from.id) && node.handOvers[from.id] === "open",
    );
    if (untold.length === 0) continue;
    for (const { id } of untold) records.setHandOver({ id, from: from.id, state: "told" });
    // It is not done before it handed this over.
    if (from.reportedAt !== null) {
      records.updateThread({ id: from.id, patch: { reportedAt: null } });
    }
    outbox.post({
      // The state above says that it was told, so this key never has to stop a second message.
      key: `owed:${from.id}:${randomUUID()}`,
      threadId: from.id,
      text: canopyNote(
        owedText(untold.map((to) => ({ to, need: to.needs[from.id] ?? "what it waits for" }))),
      ),
    });
  }
}

/** Tells who waited that these things never come: the lead of a draft, else the node itself. */
export function tellNeverComes(
  {
    records,
    outbox,
  }: {
    readonly records: Pick<ThreadRecords, "listThreads">;
    readonly outbox: Pick<NodeOutbox, "post">;
  },
  {
    from,
    waiting,
    why,
    key,
  }: {
    readonly from: ThreadRecord;
    readonly waiting: readonly Owed[];
    readonly why: string;
    /** Unique per event. */
    readonly key: string;
  },
): void {
  if (waiting.length === 0) return;
  const members = byThreadId(records.listThreads({ treeId: from.treeId, archived: true }));
  tellPaused(outbox, {
    paused: waiting.flatMap(({ to }) => (to.lifecycle === "draft" ? [to] : [])),
    members,
    why,
    key,
  });
  for (const { to, need } of waiting) {
    if (to.lifecycle === "draft") continue;
    outbox.post({
      key: `paused:${key}:${to.id}`,
      threadId: to.id,
      text: canopyNote(`${why} So this does not come: ${need}.`),
    });
  }
}

const HandOverArgsSchema = z
  .strictObject({
    to: z
      .string()
      .trim()
      .min(1)
      .describe("The node that needs it: its ID (3A.4A), or its exact title."),
    text: z
      .string()
      .trim()
      .min(1)
      .max(MESSAGE_TEXT_MAX)
      .optional()
      .describe("What it needs, complete: the node does not see your conversation."),
    files: HandFilesSchema.optional(),
    cannot: z
      .string()
      .trim()
      .min(1)
      .max(1000)
      .optional()
      .describe("Instead of `text`: why you cannot hand it over. The lead of that node is told."),
  })
  .refine(({ text, cannot }) => (text === undefined) !== (cannot === undefined), {
    message: "Give one of text, cannot",
  })
  .refine(({ files, cannot }) => files === undefined || cannot === undefined, {
    message: "Files go with text, not with cannot",
  });

export function createHandOverTool({
  records,
  outbox,
  scheduler,
  handFiles,
}: {
  readonly records: Pick<ThreadRecords, "getThread" | "listThreads" | "setHandOver">;
  readonly outbox: Pick<NodeOutbox, "post">;
  readonly scheduler: Pick<ChildScheduler, "kick" | "startReady">;
  readonly handFiles: HandFiles;
}): NodeTool {
  /** The node `ref` names, when it waits for something from `from`. */
  const waitingNode = (
    from: ThreadId,
    ref: string,
  ): Result<{ readonly me: ThreadRecord; readonly to: ThreadRecord }, string> => {
    const me = records.getThread(from);
    if (me === undefined) return err("This node has no record.");
    const asking = records
      .listThreads({ treeId: me.treeId, archived: true })
      .filter((node) => isOpen(node) && node.handOvers[me.id] !== undefined);
    const found = findNode(asking, ref);
    if (found.kind === "found") return ok({ me, to: found.node });
    return err(
      asking.length === 0
        ? "No open node waits for something you hand over."
        : `"${ref}" does not name one node that waits for something from you. These do: ` +
            `${asking.map(idAndTitle).join(", ")}.`,
    );
  };

  return defineLoadingTool({
    name: "hand_over",
    description:
      "Give another node the one thing it waits for from you, as soon as that is ready: it does " +
      "not wait until you are done. Your brief or a message says who needs what. Call it again " +
      "when the thing changed. Your commits do not go along; `files` do, as copies that stay as " +
      "they are now.",
    args: HandOverArgsSchema,
    async load({ to, files = [] }, threadId) {
      // Before the copying: a wrong name leaves no files behind.
      const target = waitingNode(threadId, to);
      return target.ok ? handFiles({ from: threadId, files }) : target;
    },
    execute({ to: ref, text: written, cannot }, { threadId, key }, copies) {
      const target = waitingNode(threadId, ref);
      if (!target.ok) return toolError(target.error);
      const { me, to } = target.value;
      const need = to.needs[me.id] ?? "what it waits for";
      const afterCommit = async () => scheduler.kick(me.treeId);
      if (written === undefined) {
        records.setHandOver({ id: to.id, from: me.id, state: "refused" });
        const waiting = records.getThread(to.id) ?? to;
        const why = `${idAndTitle(me)} cannot hand over what ${idAndTitle(to)} needs: ${cannot}`;
        tellNeverComes(
          { records, outbox },
          { from: me, waiting: [{ to: waiting, need }], why, key },
        );
        return { ...toolText(`Noted. ${idAndTitle(to)} does not get it from you.`), afterCommit };
      }
      const text = withFiles(written, copies);
      records.setHandOver({ id: to.id, from: me.id, state: "handed_over", text });
      if (to.lifecycle === "active") {
        outbox.post({
          key: `handed-over:${key}`,
          threadId: to.id,
          text: canopyNote(handedOverText([{ from: me, need, text }])),
        });
        return { ...toolText(`Sent to ${idAndTitle(to)}.`), afterCommit };
      }
      const startsNow = scheduler.startReady(me.treeId).includes(to.id);
      return {
        ...toolText(
          `${idAndTitle(to)} has it${startsNow ? " and starts now" : ", and reads it when it starts"}.`,
        ),
        afterCommit,
      };
    },
  });
}
