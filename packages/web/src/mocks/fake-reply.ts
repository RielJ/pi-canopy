import type { SendMessageRequest } from "@pi-canopy/shared/api/endpoints";
import { delay } from "msw";
import { z } from "zod";
import { assistantEntry, assistantMessage, userEntry } from "./thread-fixtures";

const ViewSchema = z.looseObject({ entries: z.array(z.looseObject({ id: z.number() })) });

const REPLY =
  "Mock mode has no model, so this is a canned reply. It streams a few words at a time over the mock socket, the way a real run does.";

/**
 * Dev mock only: answer a sent message the way the server does, over `thread.ops`. First the user
 * entry and a run, then a generation streamed word by word, then the finished assistant entry.
 * `views[threadId]` follows along, so a later subscribe sees both messages. Two sends in a row
 * overlap their live docs; good enough for a mock.
 */
export async function streamFakeReply({
  views,
  threadId,
  message,
  broadcast,
  stepMs,
}: {
  views: Record<string, unknown>;
  threadId: string;
  message: Pick<SendMessageRequest, "text" | "images">;
  broadcast: (frame: unknown) => void;
  stepMs: number;
}): Promise<void> {
  const view = ViewSchema.safeParse(views[threadId]);
  if (!view.success) return;
  const { entries } = view.data;
  const id = Math.max(0, ...entries.map((entry) => entry.id)) + 1;
  const user = userEntry(id, message.text, message.images);
  const send = (ops: unknown[]) => broadcast({ type: "thread.ops", id: threadId, ops });

  views[threadId] = { ...view.data, entries: [...entries, user] };
  const partial = assistantMessage({ content: [{ type: "text", text: "" }] });
  send([
    ["p", ["entries"], entries.length, 0, [user]],
    [
      "s",
      ["docs", "pi.live"],
      {
        run: { taskId: `mock-${id}`, inputs: [], turns: 1 },
        generation: { attempt: 0, message: partial },
      },
    ],
  ]);
  for (const word of REPLY.split(/(?<= )/)) {
    await delay(stepMs);
    send([["a", ["docs", "pi.live", "generation", "message", "content", 0, "text"], word]]);
  }
  const reply = assistantEntry(
    id + 1,
    assistantMessage({ content: [{ type: "text", text: REPLY }] }),
  );
  views[threadId] = { ...view.data, entries: [...entries, user, reply] };
  send([
    ["d", ["docs", "pi.live"]],
    ["p", ["entries"], entries.length + 1, 0, [reply]],
  ]);
}
