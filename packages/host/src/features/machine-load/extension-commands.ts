/**
 * Lets other extensions of the session queue the commands they run themselves, which are no tool
 * calls. The user's `check` extension does: it type checks at the end of a run.
 *
 * The extension emits {@link COMMAND_CHANNEL} on `pi.events` before it starts a command. When the
 * command is heavy, `answer` is called before `emit` returns, with a promise that resolves once the
 * command may start, to a function to call when it has ended. No answer: start at once. `service`
 * names a command that goes on in the background after the tool call that started it.
 */
import type { EventBus } from "@earendil-works/pi-coding-agent";
import { z } from "zod";
import { loadOf } from "./heavy-commands";
import type { NodeLoad } from "./node-load";

export const COMMAND_CHANNEL = "machine:command";

type Answer = (turn: Promise<() => void>) => void;
const CommandSchema = z.object({
  command: z.string(),
  service: z.string().optional(),
  signal: z.instanceof(AbortSignal).optional(),
  answer: z.custom<Answer>((value) => typeof value === "function"),
});

export function answerCommands(events: EventBus, load: NodeLoad): void {
  events.on(COMMAND_CHANNEL, (data) => {
    const asked = CommandSchema.safeParse(data);
    if (!asked.success) return;
    const { command, signal, service, answer } = asked.data;
    const heavy = loadOf(command);
    if (heavy !== undefined) answer(load.borrow(heavy, signal, service));
  });
}
