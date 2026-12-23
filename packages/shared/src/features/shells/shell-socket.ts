/**
 * The socket of one open shell, `/ws/shells/<id>`. Binary frames are terminal bytes: keys from the
 * client, output from the server. Text frames are the JSON messages below.
 */
import { z } from "zod";
import type { ShellId } from "./shell";

const SHELL_SOCKET_PREFIX = "/ws/shells/";

export function shellSocketPath(id: ShellId): string {
  return `${SHELL_SOCKET_PREFIX}${id}`;
}

/** The unchecked shell id in a socket path, or undefined for any other path. */
export function shellIdInPath(path: string): string | undefined {
  return path.startsWith(SHELL_SOCKET_PREFIX) ? path.slice(SHELL_SOCKET_PREFIX.length) : undefined;
}

export const SHELL_CLOSE = {
  /** The shell ended (`exit`) or was closed. It is gone. */
  ended: 4404,
  /** This device may not open shells, or no longer. */
  notAllowed: 4405,
} as const;

const cells = z.number().int().min(1).max(1000);

export const ShellClientMessageSchema = z.discriminatedUnion("type", [
  /** The client's first message, and after every resize. A shell that runs is attached on the first. */
  z.object({ type: z.literal("size"), cols: cells, rows: cells }),
  /** Starts the shell when it does not run (SH-2). */
  z.object({ type: z.literal("start") }),
]);
export type ShellClientMessage = z.infer<typeof ShellClientMessageSchema>;

export const ShellServerMessageSchema = z.discriminatedUnion("type", [
  /** Nothing runs; send `start`. */
  z.object({ type: z.literal("not_started") }),
  /** Nothing runs; what it left follows, on a cleared screen. Send `start` to wake it. */
  z.object({ type: z.literal("asleep") }),
  /** Output follows. The client clears its screen. */
  z.object({ type: z.literal("attached") }),
  /** SH-8. `start` tries again. */
  z.object({ type: z.literal("no_tmux") }),
  /** It could not start; `start` tries again. */
  z.object({ type: z.literal("failed"), message: z.string().min(1) }),
]);
export type ShellServerMessage = z.infer<typeof ShellServerMessageSchema>;
