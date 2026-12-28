/**
 * Queues the heavy commands of a pi session outside canopy with those of canopy's nodes. The user's
 * `subagents` extension starts one helper process per session (`app/terminal-queue.ts`), which
 * counts as one more node. It asks and answers in lines of JSON:
 *
 *   → { op: "start", id, command }   a `bash` call; `load` in place of `command` when it is known
 *   → { op: "borrow", id, command, service? }  a command that an extension runs itself
 *   ← { id, command?, note? }        it may start now, as `command` when that is given
 *   ← { id, refused }                it must not start, and why
 *   → { op: "end", id }              it ended, or its caller stopped waiting
 *
 * The end of the input is the end of the session.
 */
import { z } from "zod";
import { type Load, loadOf } from "./heavy-commands";
import type { MachineSlots } from "./machine-slots";
import { commandRefusal, refusal, waitNote } from "./machine-text";
import { NodeLoad } from "./node-load";

const Asked = z.discriminatedUnion("op", [
  z.object({
    op: z.literal("start"),
    id: z.string(),
    command: z.string().optional(),
    load: z.enum(["part", "full", "quiet"]).optional(),
  }),
  z.object({
    op: z.literal("borrow"),
    id: z.string(),
    command: z.string(),
    service: z.string().optional(),
  }),
  z.object({ op: z.literal("end"), id: z.string() }),
]);
type Start = Extract<z.infer<typeof Asked>, { op: "start" }>;
type Borrow = Extract<z.infer<typeof Asked>, { op: "borrow" }>;

export interface MayStart {
  id: string;
  command?: string;
  note?: string;
  refused?: string;
}

export async function serveTerminalQueue({
  lines,
  answer,
  slots,
}: {
  lines: AsyncIterable<string>;
  answer: (reply: MayStart) => void;
  slots: MachineSlots;
}): Promise<void> {
  const node = new NodeLoad({ slots });
  /** Stops a wait. */
  const waits = new Map<string, AbortController>();
  const borrowed = new Map<string, () => void>();

  const start = async ({ id, command, load }: Start, signal: AbortSignal) => {
    const heavy: Load | undefined = load ?? (command === undefined ? undefined : loadOf(command));
    if (heavy === undefined) return answer({ id });
    const never = command === undefined ? undefined : commandRefusal(command);
    if (never !== undefined) return answer({ id, refused: never });
    const waited = await node.start(id, heavy, signal);
    if (signal.aborted) return;
    const refused = refusal(waited);
    if (refused !== undefined) return answer({ id, refused });
    const note = waitNote(heavy, waited);
    const tracked = command === undefined ? undefined : await node.tracked(id, command);
    answer({
      id,
      ...(tracked === undefined ? {} : { command: tracked }),
      ...(note === undefined ? {} : { note }),
    });
  };
  const borrow = async ({ id, command, service }: Borrow, signal: AbortSignal) => {
    const heavy = loadOf(command);
    if (heavy === undefined) return answer({ id });
    const end = await node.borrow(heavy, signal, service);
    if (signal.aborted) return end();
    borrowed.set(id, end);
    answer({ id });
  };

  for await (const line of lines) {
    const asked = parseLine(line);
    if (asked === undefined) continue;
    const { id } = asked;
    if (asked.op === "end") {
      waits.get(id)?.abort();
      waits.delete(id);
      borrowed.get(id)?.();
      borrowed.delete(id);
      void node.end(id);
      continue;
    }
    const wait = new AbortController();
    waits.set(id, wait);
    void (asked.op === "start" ? start(asked, wait.signal) : borrow(asked, wait.signal));
  }
  await node.close();
}

function parseLine(line: string): z.infer<typeof Asked> | undefined {
  try {
    return Asked.safeParse(JSON.parse(line)).data;
  } catch {
    return undefined;
  }
}
