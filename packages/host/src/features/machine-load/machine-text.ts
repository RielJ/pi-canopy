/** What a node is told about sharing the machine. */
import { QUIET_MARK, waitsForSession } from "./heavy-commands";
import type { Load } from "./machine-slots";
import type { Waited } from "./node-load";

/** A wait shorter than this is not worth telling the model about. */
const TOLD_WAIT_MS = 5_000;

/** Appended to every node's system prompt. */
export const MACHINE_TEXT =
  "\n\nOther nodes work on this machine too, and canopy queues everyone's heavy commands: a few " +
  "type checks, linters, builds and single test files at a time, and one full test run at a time. " +
  "So run what you need when you need it; a call can take minutes to start. Never ask the user or " +
  "another node for a quiet machine, never wait for a low load, and never ask others to hold back. " +
  `For a timing or a benchmark, put \`${QUIET_MARK}\` in front of the command and make it the only ` +
  "call in your message: canopy then runs it while no other node runs a heavy command. Programs " +
  "outside canopy can still run, so compare two versions by alternating their runs in one command.";

/** Why a timing may not start; undefined when it may. */
export function refusal({ services }: Waited): string | undefined {
  if (services === undefined) return undefined;
  return `This timing did not start: your own background service still runs (${services.join(", ")}) and would disturb it. Stop it with the service tool, or wait until it has ended, then run the timing again.`;
}

/** Why a heavy `command` may not start, whatever else runs; undefined when it may. */
export function commandRefusal(command: string): string | undefined {
  if (!waitsForSession(command)) return undefined;
  return "This command did not start: it runs heavy work and also waits for another session, which may need the machine for its own heavy work, so both could wait for each other. Run the heavy work first, then wait for the other session in a call of its own.";
}

/** What the result of a call says about its wait; undefined when there is nothing to say. */
export function waitNote(load: Load, { ms, got }: Waited): string | undefined {
  const seconds = Math.round(ms / 1000);
  if (load === "quiet" && !got) {
    return `Canopy could not keep the other nodes quiet within ${seconds} s, so other heavy commands may have run at the same time. Do not trust these timings.`;
  }
  if (ms < TOLD_WAIT_MS) return undefined;
  return `Canopy held this call for ${seconds} s before it started: other nodes were running heavy commands.`;
}
