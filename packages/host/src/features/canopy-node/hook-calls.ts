/**
 * One `canopy.hook` call to the server. A hook without a reply is skipped after a while, so a stuck
 * server cannot hold a run. An approval has no such limit: the user may answer hours later, and a
 * node that waits for one takes no build slot. It ends with the user's answer or with the run.
 *
 * A server restart ends the request. An approval, and the hook that adds the node's instructions to
 * a run, are then sent again to the next server.
 */
import { setTimeout as sleep } from "node:timers/promises";
import { isLostConnection } from "@/features/protocol/connection";
import type { HostToServer, ParamsOut, ResultOut } from "@/features/protocol/messages";

type HookParams = ParamsOut<typeof HostToServer, "canopy.hook">;
export type HookCall = HookParams extends infer P
  ? P extends unknown
    ? Omit<P, "sessionKey">
    : never
  : never;
export type HookReply = ResultOut<typeof HostToServer, "canopy.hook">;

/** Sends one `canopy.hook` request; `undefined` when no server is connected. */
export type SendHook = (call: HookCall, signal: AbortSignal) => Promise<HookReply> | undefined;

export interface HookTimes {
  /** How long a hook that is not an approval waits for its reply. Default 30 s. */
  readonly timeoutMs?: number;
  /** How long an approval waits for a server to come back. Default 30 minutes. */
  readonly awayMs?: number;
  /** Wait between attempts while no server is connected. Default 1 s. */
  readonly intervalMs?: number;
}

const SENT_AGAIN: ReadonlySet<HookCall["hook"]> = new Set(["approval", "before_agent_start"]);

/** The server's reply, or undefined when none came. `signal` is the run's. */
export async function callHook(
  send: SendHook,
  call: HookCall,
  { signal, times = {} }: { signal: AbortSignal | undefined; times?: HookTimes },
): Promise<HookReply | undefined> {
  const { timeoutMs = 30_000, awayMs = 30 * 60_000, intervalMs = 1_000 } = times;
  const ends = signal === undefined ? [] : [signal];
  if (call.hook !== "approval") ends.push(AbortSignal.timeout(timeoutMs));
  const ended = AbortSignal.any(ends);
  let awaySince: number | undefined;
  while (!ended.aborted) {
    try {
      const pending = send(call, ended);
      if (pending !== undefined) {
        awaySince = undefined;
        return await pending;
      }
    } catch (error) {
      if (!isLostConnection(error)) return undefined;
    }
    if (!SENT_AGAIN.has(call.hook)) return undefined;
    awaySince ??= Date.now();
    if (Date.now() - awaySince >= awayMs) return undefined;
    // An abort ends the sleep, and then the loop.
    await sleep(intervalMs, undefined, { signal: ended }).catch(() => undefined);
  }
  return undefined;
}
