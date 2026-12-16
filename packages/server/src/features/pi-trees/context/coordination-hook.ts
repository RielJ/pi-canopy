/**
 * The coordination state a pi node's compaction must not lose (option1-rewrite.md slice 40).
 * pi-vcc keeps each ask and answer only as a one-line extract, and a compacted node that forgets
 * an open question asks again or never replies. At `session_compact` the host appends this block
 * after pi-vcc's summary.
 *
 * It is read from the tree's ask documents, not parsed from the conversation, so it is exact and
 * the same on every read. The user's own words need no block here: the node loads the user's pi
 * config, whose standing-rules extension puts them back after every compaction.
 */
import type { TreeReader } from "@/features/engine/ports/tree-store";
import { AskDocs, type OpenAsk } from "@/features/journal/node-messages/node-message-docs";

/** First line of the block. */
export const COORDINATION_HEADER =
  "[Coordination] Asks and answers from before this point, oldest first.";
const COORDINATION_FOOTER = "[/Coordination]";

/** The block's size limit; the oldest answered exchanges go first. */
export const COORDINATION_CHARS_MAX = 6_000;
const QUESTION_CHARS_MAX = 600;
const ANSWER_CHARS_MAX = 1_200;

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

function exchangeText(ask: OpenAsk, nodeId: string, title: (id: string) => string): string {
  const mine = ask.from === nodeId;
  const head = mine
    ? `- You asked ${title(ask.to)} (ask ${ask.askId}): ${clip(ask.question, QUESTION_CHARS_MAX)}`
    : `- ${title(ask.from)} asked you (ask ${ask.askId}): ${clip(ask.question, QUESTION_CHARS_MAX)}`;
  if (ask.answer !== undefined) {
    return `${head}\n  Answer: ${clip(ask.answer.text, ANSWER_CHARS_MAX)}`;
  }
  return mine
    ? `${head}\n  Pending: the answer arrives as a message.`
    : `${head}\n  Pending: answer with reply({ askId: "${ask.askId}", answer }).`;
}

/** Pure: the block for `nodeId`, or undefined when it asked and was asked nothing. */
export function renderCoordination(input: {
  nodeId: string;
  asks: readonly OpenAsk[];
  title: (id: string) => string;
}): string | undefined {
  const mine = input.asks
    .filter((ask) => ask.from === input.nodeId || ask.to === input.nodeId)
    .toSorted((a, b) => a.at - b.at || a.askId.localeCompare(b.askId));
  if (mine.length === 0) return undefined;
  const texts = mine.map((ask) => ({
    open: ask.answer === undefined,
    text: exchangeText(ask, input.nodeId, input.title),
  }));
  const budget = COORDINATION_CHARS_MAX - COORDINATION_HEADER.length - COORDINATION_FOOTER.length;
  let size = texts.reduce((sum, { text }) => sum + text.length + 1, 0);
  // Over the limit, drop the oldest answered exchanges first; open ones always stay.
  const kept = texts.filter(({ open, text }) => {
    if (size <= budget || open) return true;
    size -= text.length + 1;
    return false;
  });
  const dropped = texts.length - kept.length;
  return [
    COORDINATION_HEADER,
    ...(dropped > 0 ? [`(${dropped} older answered asks left out)`] : []),
    ...kept.map(({ text }) => text),
    COORDINATION_FOOTER,
  ].join("\n");
}

/** The block for a node after its compaction, read from its tree's asks. */
export async function readCoordination(
  reader: TreeReader,
  nodeId: string,
): Promise<string | undefined> {
  const me = await reader.node(nodeId);
  if (me === undefined) return undefined;
  const asks = (await reader.list(AskDocs, me.treeId)).map(({ value }) => value);
  if (!asks.some((ask) => ask.from === nodeId || ask.to === nodeId)) return undefined;
  const members = new Map((await reader.members(me.treeId)).map((node) => [node.id, node]));
  const title = (id: string) => {
    const node = members.get(id);
    return node === undefined ? id : `"${node.title}" (${id})`;
  };
  return renderCoordination({ nodeId, asks, title });
}
