/**
 * Canopy's tools inside a node session: one pi `ToolDefinition` per server-supplied
 * {@link ToolDescriptor}. `execute` forwards the call to the server (`canopy.tool`), where the
 * logic lives; the host holds none of it.
 *
 * A server restart must not fail the model's call: while no server is connected, or the request
 * dies with the connection, the proxy retries until `retryForMs` (120 s) passes, then returns a
 * soft error that asks the model to call again. The server dedupes by `toolCallId` (its tool-call
 * log), so a retry after a lost reply never runs the tool twice.
 */
import type { AgentToolResult, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { isLostConnection } from "@/features/protocol/connection";
import type {
  HostToServer,
  ParamsOut,
  ResultOut,
  ToolDescriptor,
} from "@/features/protocol/messages";

type ToolCall = Omit<ParamsOut<typeof HostToServer, "canopy.tool">, "sessionKey">;
type ToolReply = ResultOut<typeof HostToServer, "canopy.tool">;

/** Sends one `canopy.tool` request; `undefined` when no server is connected. */
export type SendTool = (call: ToolCall, signal: AbortSignal) => Promise<ToolReply> | undefined;

export interface ProxyRetry {
  /** Give up after this long without a reply. Default 120 s. */
  retryForMs?: number;
  /** Wait between attempts. Default 1 s. */
  intervalMs?: number;
}

export const RESTARTING_TEXT = "canopy is restarting; call the tool again.";

export function createProxyTools(
  descriptors: readonly ToolDescriptor[],
  send: SendTool,
  retry: ProxyRetry = {},
): ToolDefinition[] {
  return descriptors.map((descriptor) => ({
    name: descriptor.name,
    label: descriptor.label,
    description: descriptor.description,
    ...(descriptor.promptSnippet === undefined ? {} : { promptSnippet: descriptor.promptSnippet }),
    parameters: descriptor.parameters,
    execute: (toolCallId, args, signal) =>
      callWithRetry(send, { toolCallId, name: descriptor.name, args }, signal, retry),
  }));
}

async function callWithRetry(
  send: SendTool,
  call: ToolCall,
  outer: AbortSignal | undefined,
  { retryForMs = 120_000, intervalMs = 1_000 }: ProxyRetry,
): Promise<AgentToolResult<unknown>> {
  const signal = outer ?? new AbortController().signal;
  const deadline = Date.now() + retryForMs;
  for (;;) {
    signal.throwIfAborted();
    const pending = send(call, signal);
    const reply = pending === undefined ? undefined : await settle(pending, signal);
    if (reply !== undefined) {
      // pi turns a thrown error into an error result with this text.
      if (reply.isError) throw new Error(textOf(reply) || `${call.name} failed`);
      return { content: reply.content, details: reply.details };
    }
    const left = deadline - Date.now();
    if (left <= 0) throw new Error(RESTARTING_TEXT);
    await sleep(Math.min(intervalMs, left), signal);
  }
}

/** The reply, or `undefined` when the connection went away before it came. */
async function settle(
  pending: Promise<ToolReply>,
  signal: AbortSignal,
): Promise<ToolReply | undefined> {
  try {
    return await pending;
  } catch (error) {
    if (signal.aborted || !isLostConnection(error)) throw error;
    return undefined;
  }
}

function textOf(reply: ToolReply): string {
  return reply.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, ms);
    function done() {
      signal.removeEventListener("abort", abort);
      resolve();
    }
    function abort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", abort, { once: true });
  });
}
