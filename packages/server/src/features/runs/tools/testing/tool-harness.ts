/**
 * Drive the discuss tools through a real pi-durable harness on SQLite with the scripted provider:
 * each `call` makes the model call one tool, then returns the stored tool-result message.
 */
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import {
  type Conversation,
  createRegistry,
  defineExtension,
  type Harness,
  type HookRegistration,
  type Storage,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { openSqliteHarness } from "@/lib/durable/open-harness";
import {
  answer,
  callTools,
  createScriptedProvider,
  type ScriptedProvider,
  toolCall,
} from "@/lib/durable/testing/scripted-provider";

const ctx = BACKGROUND_CONTEXT;

type ToolArgs = Parameters<typeof toolCall>[1];

export type ToolHarness = {
  readonly harness: Harness;
  /** The Storage under `harness`, for scans `Tx` lacks. */
  readonly storage: Storage;
  readonly provider: ScriptedProvider;
  readonly conversation: Conversation;
  /** The model calls `name` with `args`; resolves to the stored tool result. */
  readonly call: (
    name: string,
    args: ToolArgs,
    options?: { readonly terminates?: boolean },
  ) => Promise<ToolResultMessage>;
  /** Like `call`, in two steps: `start` submits, and the returned `result` waits for the run. */
  readonly start: (
    name: string,
    args: ToolArgs,
  ) => Promise<{ readonly result: () => Promise<ToolResultMessage> }>;
  readonly close: () => Promise<void>;
};

export function resultText(message: ToolResultMessage): string {
  return message.content.flatMap((item) => (item.type === "text" ? [item.text] : [])).join("");
}

export async function openToolHarness(input: {
  readonly dir: string;
  readonly tools: readonly ToolRegistration[];
  readonly hooks?: readonly HookRegistration[];
}): Promise<ToolHarness> {
  const provider = createScriptedProvider();
  const registry = createRegistry();
  registry.install(
    defineExtension({
      name: "discuss-test",
      tools: [...input.tools],
      ...(input.hooks === undefined ? {} : { hooks: [...input.hooks] }),
    }),
  );
  const { harness, storage } = await openSqliteHarness({
    path: join(input.dir, "harness.sqlite"),
    options: { models: provider.models, registry },
    context: ctx,
  });
  harness.resume();
  const conversation = await harness.root(ctx, { agent: { model: provider.model } });
  let calls = 0;

  async function start(
    name: string,
    args: ToolArgs,
    options?: { readonly terminates?: boolean },
  ): Promise<{ readonly result: () => Promise<ToolResultMessage> }> {
    calls += 1;
    const callId = `call-${calls}`;
    // A result with `control.terminate` ends the run without another request.
    if (options?.terminates === true) provider.enqueue(callTools(toolCall(name, args, callId)));
    else provider.enqueue(callTools(toolCall(name, args, callId)), answer("ok"));
    const submission = await conversation.submit({ type: "input", content: `call ${name}` }, ctx);
    return {
      result: async () => {
        const settled = await submission.wait(ctx);
        if (settled.status !== "done")
          throw new Error(`run did not finish: ${JSON.stringify(settled)}`);
        return toolResult(callId);
      },
    };
  }

  async function call(
    name: string,
    args: ToolArgs,
    options?: { readonly terminates?: boolean },
  ): Promise<ToolResultMessage> {
    return (await start(name, args, options)).result();
  }

  async function toolResult(callId: string): Promise<ToolResultMessage> {
    const page = await conversation.entries({ order: "descending" }, 20, undefined, ctx);
    for (const entry of page.items) {
      const message = entry.model?.[0];
      if (message?.role === "toolResult" && message.toolCallId === callId) return message;
    }
    throw new Error(`no tool result for ${callId}`);
  }

  return {
    harness,
    storage,
    provider,
    conversation,
    call,
    start: (name, args) => start(name, args),
    close: () => harness.close(ctx),
  };
}
