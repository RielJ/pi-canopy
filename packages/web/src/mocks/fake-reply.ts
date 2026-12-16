import type { SendMessageRequest } from "@pi-canopy/shared/contract/threads/message-requests";
import type { JsonObject } from "@pi-canopy/shared/contract/json";
import type { ServerMessage } from "@pi-canopy/shared/contract/sync/sync";
import type { AssistantPart } from "@pi-canopy/shared/contract/transcript/transcript-parts";
import { delay } from "msw";
import {
  assistantRow,
  finishedCall,
  liveRow,
  MOCK_USAGE,
  textPart,
  toolCall,
  userRow,
} from "./row-builder";
import type { ThreadView } from "./thread-fixtures";

const DEFAULT_REPLY =
  "Mock mode has no model, so this is a canned reply. It streams a few words at a time over the mock socket, the way a real run does.";

/** A tool the fake reply runs before its text: the call, then its output, then its result. */
export type FakeReplyTool = {
  readonly name: string;
  readonly args: JsonObject;
  readonly output: string;
};

/**
 * Dev mock only: answer a sent message the way the server does, over the contract's sync messages
 * (the stream protocol above `ThreadStreamMessageSchema`, rules (a) to (d)):
 *
 * 1. `thread.rows` upserts the user row and the `live` row, and `thread.composer` says it runs.
 * 2. Each part is in the live row before its `thread.stream` deltas; the text goes out a word at a time.
 * 3. A tool's output goes out as `thread.toolOutput` with `replace`.
 * 4. One `thread.rows` removes the `live` key and upserts the assistant row.
 *
 * `views[threadId]` follows along (its live row carries the text so far), so a later subscribe sees
 * the same thing a snapshot would. An interrupt (the live row is gone) stops the reply. Two sends in
 * a row overlap their live rows; good enough for a mock.
 */
export async function streamFakeReply({
  views,
  threadId,
  message,
  broadcast,
  stepMs,
  replyText = DEFAULT_REPLY,
  tool,
}: {
  views: Record<string, ThreadView>;
  threadId: string;
  message: Pick<SendMessageRequest, "text" | "images">;
  broadcast: (frame: ServerMessage) => void;
  stepMs: number;
  /** Deterministic scenario text. Defaults to the ordinary dev-mode explanation. */
  replyText?: string;
  tool?: FakeReplyTool;
}): Promise<void> {
  const start = views[threadId];
  if (start === undefined) return;
  const seq = Math.max(0, ...start.rows.map((row) => row.seq)) + 1;
  const user = userRow({ seq, text: message.text, images: message.images ?? [] });
  const replySeq = seq + 1;

  /** Show `parts` as the live row, in the view and to every subscriber (`send`: as a row upsert). */
  const setLive = (parts: readonly AssistantPart[], send: boolean) => {
    const current = views[threadId];
    if (current === undefined) return;
    const live = liveRow({ seq: replySeq, parts });
    views[threadId] = { ...current, rows: [...current.rows.filter((r) => r.key !== "live"), live] };
    if (send) broadcast({ type: "thread.rows", id: threadId, upsert: [live], remove: [] });
  };
  const isLive = () => views[threadId]?.rows.some((row) => row.key === "live") === true;

  const running = { ...start.composer, running: true };
  views[threadId] = { ...start, rows: [...start.rows, user], composer: running };
  broadcast({ type: "thread.rows", id: threadId, upsert: [user], remove: [] });
  broadcast({ type: "thread.composer", id: threadId, composer: running });

  const parts: AssistantPart[] = [];
  if (tool !== undefined) {
    const call = toolCall({ id: `mock-call-${seq}`, name: tool.name, args: tool.args });
    parts.push(call);
    setLive(parts, true);
    await delay(stepMs);
    if (!isLive()) return;
    const current = views[threadId];
    if (current !== undefined) {
      const tail = { callId: call.id, text: tool.output, droppedLines: 0 };
      views[threadId] = { ...current, toolOutput: [...current.toolOutput, tail] };
    }
    broadcast({
      type: "thread.toolOutput",
      id: threadId,
      callId: call.id,
      append: tool.output,
      replace: true,
      droppedLines: 0,
    });
    await delay(stepMs);
    if (!isLive()) return;
    parts[0] = finishedCall(call, { text: tool.output });
    const after = views[threadId];
    if (after !== undefined) views[threadId] = { ...after, toolOutput: [] };
  }

  const textIndex = parts.length;
  let soFar = "";
  parts.push(textPart(soFar));
  setLive(parts, true);
  for (const word of replyText.split(/(?<= )/)) {
    await delay(stepMs);
    if (!isLive()) return;
    soFar += word;
    parts[textIndex] = textPart(soFar);
    setLive(parts, false);
    broadcast({ type: "thread.stream", id: threadId, key: "live", part: textIndex, append: word });
  }

  const reply = assistantRow({ seq: replySeq, parts, turnEnd: true, usage: MOCK_USAGE });
  const current = views[threadId];
  if (current === undefined) return;
  const idle = { ...current.composer, running: false };
  views[threadId] = {
    ...current,
    rows: [...current.rows.filter((row) => row.key !== "live"), reply],
    composer: idle,
    toolOutput: [],
  };
  broadcast({ type: "thread.rows", id: threadId, upsert: [reply], remove: ["live"] });
  broadcast({ type: "thread.composer", id: threadId, composer: idle });
}
