/**
 * Canopy's tools, each defined once (CT-1, CT-3). A tool's argument type stays inside
 * {@link defineNodeTool}: the erased {@link NodeTool} parses the model's input with the tool's own
 * schema before `execute` sees it.
 */
import { type JsonObject, JsonObjectSchema } from "@pi-canopy/shared/json";
import type { ThreadId } from "@pi-canopy/shared/keys";
import { z } from "zod";
import type { CanopyToolResult } from "@/features/harness/port/harness";

export type NodeToolCall = {
  /** The node that calls. */
  readonly threadId: ThreadId;
  /** Unique across nodes and the same on a replay: keys the messages the call sends. */
  readonly key: string;
};

export type ToolOutcome = {
  readonly result: CanopyToolResult;
  /** Effects outside the store, run once after the call's writes committed. */
  readonly afterCommit?: () => Promise<void>;
};

export type PreparedCall =
  | { readonly kind: "invalid"; readonly message: string }
  | { readonly kind: "ready"; readonly run: (call: NodeToolCall) => ToolOutcome };

export interface NodeTool {
  readonly name: string;
  readonly description: string;
  /** JSON Schema of the input, without `$schema`. */
  readonly parameters: JsonObject;
  /** Parses the input and reads what the tool needs from outside the store. */
  prepare(input: JsonObject, threadId: ThreadId): PreparedCall | Promise<PreparedCall>;
}

/** A {@link NodeTool} that waits for nothing. */
export interface SyncNodeTool extends NodeTool {
  prepare(input: JsonObject): PreparedCall;
}

export const toolText = (text: string): ToolOutcome => ({ result: { kind: "ok", text } });
export const toolError = (text: string): ToolOutcome => ({ result: { kind: "error", text } });

/** JSON Schema of `args`, without `$schema`. */
function parametersOf(args: z.ZodType): JsonObject {
  const { $schema: _dropped, ...parameters } = z.toJSONSchema(args, { io: "input" });
  return JsonObjectSchema.parse(parameters);
}

export function defineNodeTool<S extends z.ZodType>(spec: {
  readonly name: string;
  readonly description: string;
  readonly args: S;
  /**
   * Runs inside the transaction that also stores the call's result, so it is synchronous. Records
   * are written through the trees feature's `ThreadRecords`.
   */
  readonly execute: (args: z.output<S>, call: NodeToolCall) => ToolOutcome;
}): SyncNodeTool {
  return {
    name: spec.name,
    description: spec.description,
    parameters: parametersOf(spec.args),
    prepare(input) {
      const args = spec.args.safeParse(input);
      if (!args.success) return { kind: "invalid", message: z.prettifyError(args.error) };
      return { kind: "ready", run: (call) => spec.execute(args.data, call) };
    },
  };
}

/** A tool that reads something asynchronous (files, the harness) before its writes. */
export function defineLoadingTool<S extends z.ZodType, L>(spec: {
  readonly name: string;
  readonly description: string;
  readonly args: S;
  /** Runs before the call is marked started, so it writes nothing. An error is the tool's answer. */
  readonly load: (
    args: z.output<S>,
    threadId: ThreadId,
  ) => Promise<
    { readonly ok: true; readonly value: L } | { readonly ok: false; readonly error: string }
  >;
  /** As in {@link defineNodeTool}. */
  readonly execute: (args: z.output<S>, call: NodeToolCall, loaded: L) => ToolOutcome;
}): NodeTool {
  return {
    name: spec.name,
    description: spec.description,
    parameters: parametersOf(spec.args),
    async prepare(input, threadId) {
      const args = spec.args.safeParse(input);
      if (!args.success) return { kind: "invalid", message: z.prettifyError(args.error) };
      const loaded = await spec.load(args.data, threadId);
      if (!loaded.ok) return { kind: "invalid", message: loaded.error };
      return { kind: "ready", run: (call) => spec.execute(args.data, call, loaded.value) };
    },
  };
}
