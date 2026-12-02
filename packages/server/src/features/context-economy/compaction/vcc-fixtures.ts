/** Test transcripts shaped like Durable entries, for the pi-vcc compaction tests. */
import type { AssistantMessage, JsonObject, Message, ToolCall } from "@earendil-works/pi-ai";
import type { VccEntry } from "./vcc-input";

export function usage(contextTokens: number): AssistantMessage["usage"] {
  return {
    input: 0,
    output: 0,
    cacheRead: contextTokens,
    cacheWrite: 0,
    totalTokens: contextTokens,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

export function assistantMessage(input: {
  readonly text?: string;
  readonly calls?: readonly ToolCall[];
  readonly contextTokens?: number;
}): AssistantMessage {
  return {
    role: "assistant",
    content: [
      ...(input.text === undefined ? [] : [{ type: "text" as const, text: input.text }]),
      ...(input.calls ?? []),
    ],
    api: "anthropic-messages",
    provider: "anthropic",
    model: "claude-test",
    usage: usage(input.contextTokens ?? 0),
    stopReason: input.calls === undefined ? "stop" : "toolUse",
    timestamp: 0,
  };
}

export function toolResultMessage(call: ToolCall, text: string): Message {
  return {
    role: "toolResult",
    toolCallId: call.id,
    toolName: call.name,
    content: [{ type: "text", text }],
    isError: false,
    timestamp: 0,
  };
}

/** Builds entries with increasing ids from `firstId`. */
export class TranscriptBuilder {
  readonly entries: VccEntry[] = [];
  #nextId: number;
  #calls = 0;

  constructor(firstId = 100) {
    this.#nextId = firstId;
  }

  add(kind: string, model: readonly Message[]): number {
    const id = this.#nextId++;
    this.entries.push({ id, kind, model });
    return id;
  }

  user(text: string, kind = "pi.user"): number {
    return this.add(kind, [{ role: "user", content: text, timestamp: 0 }]);
  }

  /** One assistant entry with a tool call, then its result entry. Returns the assistant's id. */
  call(input: {
    readonly name: string;
    readonly args: JsonObject;
    readonly result: string;
    readonly text?: string;
    readonly contextTokens?: number;
  }): number {
    const call: ToolCall = {
      type: "toolCall",
      id: `call-${++this.#calls}`,
      name: input.name,
      arguments: input.args,
    };
    const id = this.add("pi.assistant", [
      assistantMessage({
        calls: [call],
        ...(input.text === undefined ? {} : { text: input.text }),
        ...(input.contextTokens === undefined ? {} : { contextTokens: input.contextTokens }),
      }),
    ]);
    this.add("pi.tool-result", [toolResultMessage(call, input.result)]);
    return id;
  }
}

/** A long node transcript of about `chars` characters: reads, edits and test runs over many files. */
export function longTranscript(chars: number): TranscriptBuilder {
  const t = new TranscriptBuilder();
  t.user(
    "Build the export-to-CSV feature for the reports page in packages/web/src/features/reports",
  );
  let total = 0;
  let round = 0;
  while (total < chars) {
    round++;
    const path = `packages/web/src/features/reports/part-${round % 40}.ts`;
    const body = `export const value${round} = ${round};\n`.repeat(120);
    t.call({
      name: "read",
      args: { path },
      result: body,
      text: `Reading ${path} for round ${round}.`,
      contextTokens: 20_000 + round * 300,
    });
    t.call({
      name: "edit",
      args: { path, oldText: `value${round} = ${round}`, newText: `value${round} = ${round + 1}` },
      result: "ok",
    });
    t.call({
      name: "bash",
      args: { command: `pnpm vitest run ${path}` },
      result: `PASS ${path}\n`.repeat(20),
    });
    total += body.length + 20 * (path.length + 6) + 300;
  }
  return t;
}
