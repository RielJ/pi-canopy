/**
 * Messaging tools for pi-engine nodes (option1-rewrite.md slice 30): `report`, `message_node`,
 * `ask` and `reply`, engine-neutral {@link CanopyTool}s. Durable threads keep the `ask`, `reply`
 * and `send` of `journal/messaging` until the Durable path is deleted (slice 47).
 *
 * Every message is a `prompt` delivery through the outbox, written in the same transaction as its
 * journal entry. The engine decides at delivery time: an idle node starts a turn, a closed one is
 * opened first, and a busy one queues it (`whenBusy`). Reports and messages to other trees wait
 * for the recipient's turn to end (`followUp`); questions and answers are steered in, because the
 * other node is waiting on them.
 *
 * Each entry id carries the call's key, so a replayed call returns the result it gave before and
 * queues nothing.
 *
 * `ask` does not hold the asker: it returns at once and the answer arrives as a new message, the
 * way `peer_send` works between pi sessions. Questions for the user go through `ask_user`, which
 * renders the answer card.
 */
import {
  type AskTarget,
  JOURNAL_TEXT_MAX,
  type JournalEntry,
} from "@pi-canopy/shared/journal/journal";
import {
  ASK_TOOL_NAME,
  AskArgsSchema,
  askIdOf,
  REPLY_TOOL_NAME,
  ReplyArgsSchema,
} from "@pi-canopy/shared/journal/messaging";
import {
  MESSAGE_NODE_TOOL_NAME,
  MessageNodeArgsSchema,
  REPORT_TOOL_NAME,
  ReportArgsSchema,
} from "@pi-canopy/shared/journal/node-messages";
import type { WhenBusy } from "@/features/engine/ports/node-engine";
import type { NodeRecord, TreeReader, TreeTx } from "@/features/engine/ports/tree-store";
import {
  type CanopyTool,
  type CanopyToolCall,
  type CanopyToolResult,
  callKey,
  defineCanopyTool,
  toolError,
  toolText,
} from "@/features/engine/tools/canopy-tool";
import { isDropped } from "@/features/pi-trees/children/children";
import { queueDriverMail } from "@/features/pi-trees/driver/driver-mail";
import { driverKey, PiDriverDocs } from "@/features/pi-trees/milestones/pi-milestones";
import { AskDocs, JournalDocs, treeDoc } from "./node-message-docs";

/** Ask kinds only the user can answer. */
const USER_KINDS = new Set(["product", "secret", "permission"]);

function clip(text: string): string {
  return text.length <= JOURNAL_TEXT_MAX ? text : `${text.slice(0, JOURNAL_TEXT_MAX - 1)}…`;
}

function who(node: NodeRecord): string {
  return `${node.title} (${node.id})`;
}

/** The entry this call wrote before, when the call is a replay. */
async function replayed(
  tx: TreeReader,
  treeId: string,
  entryId: string,
): Promise<JournalEntry | undefined> {
  return tx.read(JournalDocs, treeDoc(treeId, entryId));
}

/** Journals `entry` and queues `text` for `to`, in the caller's transaction. */
async function post(
  tx: TreeTx,
  {
    entry,
    to,
    text,
    whenBusy,
    call,
  }: {
    entry: JournalEntry;
    to: string;
    text: string;
    whenBusy: WhenBusy;
    call: CanopyToolCall;
  },
): Promise<void> {
  await tx.put(JournalDocs, treeDoc(entry.rootId, entry.id), entry);
  await tx.send({ nodeId: to, requestId: `msg:${callKey(call)}`, kind: "prompt", text, whenBusy });
}

/**
 * Journals `entry` and queues `text` for the driver thread `driverId`, in the caller's transaction
 * (slice 39f). The driver mailbox hands it over after the commit.
 */
async function postToDriver(
  tx: TreeTx,
  {
    entry,
    me,
    driverId,
    text,
  }: { entry: JournalEntry; me: NodeRecord; driverId: string; text: string },
): Promise<void> {
  await tx.put(JournalDocs, treeDoc(entry.rootId, entry.id), entry);
  await queueDriverMail(tx, entry.id, {
    driverId,
    fromId: me.id,
    fromTitle: me.title,
    text,
    at: entry.at,
  });
}

/** The driver of `me`'s tree when `me` is its HEAD; undefined otherwise. */
async function driverOfHead(tx: TreeReader, me: NodeRecord): Promise<string | undefined> {
  if (me.parentId !== undefined) return undefined;
  return (await tx.read(PiDriverDocs, driverKey(me.id)))?.driverId;
}

/** The node in `members` that `to` names by id or by title (case-insensitive, unique). */
function named(
  members: readonly NodeRecord[],
  to: string,
): { ok: true; node: NodeRecord } | { ok: false; message: string } {
  const byId = members.find((node) => node.id === to);
  if (byId !== undefined) return { ok: true, node: byId };
  const wanted = to.toLowerCase();
  const byTitle = members.filter((node) => node.title.toLowerCase() === wanted);
  if (byTitle.length === 1 && byTitle[0] !== undefined) return { ok: true, node: byTitle[0] };
  if (byTitle.length > 1) {
    return {
      ok: false,
      message: `${byTitle.length} nodes are titled "${to}": use an id (${byTitle.map((node) => node.id).join(", ")}).`,
    };
  }
  return { ok: false, message: `No node "${to}" here. Known: ${members.map(who).join(", ")}.` };
}

export function createNodeMessageTools(): CanopyTool[] {
  const report = defineCanopyTool({
    name: REPORT_TOOL_NAME,
    label: "Report",
    description:
      "Tell your parent what you did, found or need. A tree's HEAD reports to the driver that " +
      "launched its tree, or to the user when there is none. Your parent reads it after its " +
      "current turn, or at once when it is idle. Use it when you finish a piece of work or hit " +
      "something your parent must decide; do not report every step.",
    args: ReportArgsSchema,
    replay: "safe",
    execute: async (args, call, { store }) =>
      store.transact(async (tx): Promise<CanopyToolResult> => {
        const me = await tx.node(call.nodeId);
        if (me === undefined) return toolError("This node has no row.");
        const entryId = `report:${callKey(call)}`;
        const parent = me.parentId === undefined ? undefined : await tx.node(me.parentId);
        const driverId = parent === undefined ? await driverOfHead(tx, me) : undefined;
        const sentTo =
          parent !== undefined ? who(parent) : driverId !== undefined ? "the driver" : "the user";
        if ((await replayed(tx, me.treeId, entryId)) !== undefined) {
          return toolText(`Reported to ${sentTo}.`);
        }
        if (driverId !== undefined) {
          await postToDriver(tx, {
            entry: {
              id: entryId,
              rootId: me.treeId,
              nodeId: me.id,
              at: call.now(),
              type: "send",
              to: { kind: "node", nodeId: driverId },
              text: clip(args.text),
              delivered: true,
            },
            me,
            driverId,
            text: args.text,
          });
          return toolText(`Reported to ${sentTo}.`);
        }
        const to: AskTarget = parent === undefined ? { kind: "you" } : { kind: "parent" };
        const entry: JournalEntry = {
          id: entryId,
          rootId: me.treeId,
          nodeId: me.id,
          at: call.now(),
          type: "send",
          to,
          text: clip(args.text),
          ...(parent === undefined ? {} : { delivered: true as const }),
        };
        if (parent === undefined) {
          // The HEAD's report is for the user: the journal shows it on the tree.
          await tx.put(JournalDocs, treeDoc(me.treeId, entryId), entry);
        } else {
          await post(tx, {
            entry,
            to: parent.id,
            text: `[report from ${who(me)}]\n\n${args.text}`,
            whenBusy: "followUp",
            call,
          });
        }
        return toolText(`Reported to ${sentTo}.`);
      }),
  });

  const messageNode = defineCanopyTool({
    name: MESSAGE_NODE_TOOL_NAME,
    label: "Message a tree",
    description:
      "Send a message to the HEAD of another tree in this project, by its id or title, or to " +
      '"driver", the driver that launched your tree. It reads the message after its current ' +
      "turn, or at once when it is idle. Inside your own tree, use report and ask instead.",
    args: MessageNodeArgsSchema,
    replay: "safe",
    execute: async (args, call, { store }) =>
      store.transact(async (tx): Promise<CanopyToolResult> => {
        const me = await tx.node(call.nodeId);
        if (me === undefined) return toolError("This node has no row.");
        if (args.to.toLowerCase() === "driver") {
          const driverId = await driverOfHead(tx, me);
          if (driverId === undefined) {
            return toolError(
              me.parentId === undefined
                ? "No driver launched this tree."
                : "Only the HEAD reaches the driver. Use report to tell your parent.",
            );
          }
          const entryId = `message:${callKey(call)}`;
          const done = toolText("Sent to the driver.");
          if ((await replayed(tx, me.treeId, entryId)) !== undefined) return done;
          await postToDriver(tx, {
            entry: {
              id: entryId,
              rootId: me.treeId,
              nodeId: me.id,
              at: call.now(),
              type: "send",
              to: { kind: "node", nodeId: driverId },
              text: clip(args.text),
              delivered: true,
            },
            me,
            driverId,
            text: args.text,
          });
          return done;
        }
        if (me.projectId === undefined) return toolError("This node belongs to no project.");
        const heads = (await tx.heads(me.projectId)).filter((head) => head.treeId !== me.treeId);
        if (heads.length === 0) return toolError("No other tree in this project is open.");
        const target = named(heads, args.to);
        if (!target.ok)
          return toolError(`${target.message} message_node reaches other trees' HEADs only.`);
        const entryId = `message:${callKey(call)}`;
        const done = toolText(`Sent to ${who(target.node)}.`);
        if ((await replayed(tx, me.treeId, entryId)) !== undefined) return done;
        await post(tx, {
          entry: {
            id: entryId,
            rootId: me.treeId,
            nodeId: me.id,
            at: call.now(),
            type: "send",
            to: { kind: "node", nodeId: target.node.id },
            text: clip(args.text),
            delivered: true,
          },
          to: target.node.id,
          text: `[message from ${who(me)}, in another tree]\n\n${args.text}`,
          whenBusy: "followUp",
          call,
        });
        return done;
      }),
  });

  const ask = defineCanopyTool({
    name: ASK_TOOL_NAME,
    label: "Ask",
    description:
      'Ask your parent ("parent") or another node of your tree (id or title) a question. You get ' +
      "an ask id at once; the answer arrives later as a message, so keep working or end your " +
      "turn. Questions for the user go through ask_user.",
    args: AskArgsSchema,
    replay: "safe",
    execute: async (args, call, { store }) =>
      store.transact(async (tx): Promise<CanopyToolResult> => {
        const me = await tx.node(call.nodeId);
        if (me === undefined) return toolError("This node has no row.");
        if (args.to === "you" || USER_KINDS.has(args.kind)) {
          return toolError("Questions for the user go through ask_user, which shows them a card.");
        }
        if (typeof args.to !== "string" || args.to === "driver") {
          return toolError(
            'Ask "parent" or a node of your tree by id or title; ownerOf and driver are not available on this tree.',
          );
        }
        let target: NodeRecord | undefined;
        if (args.to === "parent") {
          target = me.parentId === undefined ? undefined : await tx.node(me.parentId);
          if (target === undefined) {
            return toolError("You are the tree's HEAD: ask the user with ask_user.");
          }
        } else {
          const others = (await tx.members(me.treeId)).filter((node) => node.id !== me.id);
          const found = named(others, args.to);
          if (!found.ok) return toolError(found.message);
          target = found.node;
        }
        if (await isDropped(tx, target)) {
          return toolError(`${who(target)} was removed from the tree and takes no questions.`);
        }
        const askId = askIdOf(me.id, call.toolCallId);
        const asked = toolText(
          `Asked ${who(target)} (ask id ${askId}). The answer arrives as a message.`,
        );
        const entryId = `question:${callKey(call)}`;
        if ((await replayed(tx, me.treeId, entryId)) !== undefined) return asked;
        await tx.put(AskDocs, treeDoc(me.treeId, askId), {
          askId,
          from: me.id,
          to: target.id,
          question: args.question,
          at: call.now(),
        });
        await post(tx, {
          entry: {
            id: entryId,
            rootId: me.treeId,
            nodeId: me.id,
            at: call.now(),
            type: "question",
            askId,
            kind: args.kind,
            to: args.to === "parent" ? { kind: "parent" } : { kind: "node", nodeId: target.id },
            text: clip(args.question),
          },
          to: target.id,
          text:
            `[question ${askId} from ${who(me)}, kind ${args.kind}]\n\n${args.question}\n\n` +
            `Answer with reply({ askId: "${askId}", answer }).`,
          whenBusy: "steer",
          call,
        });
        return asked;
      }),
  });

  const reply = defineCanopyTool({
    name: REPLY_TOOL_NAME,
    label: "Reply",
    description: "Answer a question another node asked you, by its ask id.",
    args: ReplyArgsSchema,
    replay: "safe",
    execute: async (args, call, { store }) =>
      store.transact(async (tx): Promise<CanopyToolResult> => {
        const me = await tx.node(call.nodeId);
        if (me === undefined) return toolError("This node has no row.");
        const key = treeDoc(me.treeId, args.askId);
        const open = await tx.read(AskDocs, key);
        if (open === undefined) return toolError(`No ask ${args.askId} in this tree.`);
        const asker = await tx.node(open.from);
        const answered = toolText(
          `Answer sent to ${asker === undefined ? open.from : who(asker)}.`,
        );
        const entryId = `answer:${callKey(call)}`;
        if ((await replayed(tx, me.treeId, entryId)) !== undefined) return answered;
        if (open.to !== me.id) return toolError(`Ask ${args.askId} was not asked of you.`);
        if (open.answer !== undefined) return toolError(`Ask ${args.askId} is already answered.`);
        if (asker === undefined) return toolError("The node that asked is gone.");
        await tx.put(AskDocs, key, {
          ...open,
          answer: { text: args.answer, by: me.id, at: call.now() },
        });
        await post(tx, {
          entry: {
            id: entryId,
            rootId: me.treeId,
            nodeId: me.id,
            at: call.now(),
            type: "answer",
            askId: args.askId,
            text: clip(args.answer),
          },
          to: asker.id,
          text: `[answer to ${args.askId} from ${who(me)}]\n\n${args.answer}`,
          whenBusy: "steer",
          call,
        });
        return answered;
      }),
  });

  return [report, messageNode, ask, reply];
}
