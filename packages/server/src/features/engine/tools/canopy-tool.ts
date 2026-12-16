/**
 * Engine-neutral canopy tools (option1-rewrite.md R5). A tool is written once against
 * {@link CanopyPorts}; adapters run it on each engine: `toDurableTool` registers it with Pi Durable,
 * and `toToolDescriptor` plus `runCanopyToolCall` expose it to a pi host as a proxy `customTool`
 * whose calls come back over `canopy.tool`.
 *
 * A tool's argument type stays inside `defineCanopyTool`: the erased {@link CanopyTool} parses raw
 * arguments with the tool's own schema before `execute` sees them.
 */
import type { JsonValue } from "@earendil-works/chord/json";
import type { ToolDescriptor } from "@pi-canopy/host/protocol/messages";
import type { ApprovalRequest } from "@pi-canopy/shared/threads/approval";
import { z } from "zod";
import type { NodeEngine } from "@/features/engine/ports/node-engine";
import type { TreeStore } from "@/features/engine/ports/tree-store";

export interface CanopyPorts {
  readonly store: TreeStore;
  readonly engine: NodeEngine;
}

export interface CanopyToolCall {
  /** The calling node: a thread id on Durable, a pi node id on the pi engine. */
  readonly nodeId: string;
  /** The model's id for this call: unique within the node, the same when the call is replayed. */
  readonly toolCallId: string;
  /** The engine's clock, for times a replay compares against. */
  readonly now: () => number;
  /** True when the user approved the tool's {@link CanopyTool.approval} request for this call. */
  readonly approved?: boolean;
}

/** A key unique across nodes for writes the call makes: `<nodeId>:<toolCallId>`. */
export function callKey(call: CanopyToolCall): string {
  return `${call.nodeId}:${call.toolCallId}`;
}

export type CanopyContent =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "image"; readonly mimeType: string; readonly data: string };

export interface CanopyToolResult {
  /** For the model. */
  readonly content: readonly CanopyContent[];
  readonly isError: boolean;
  /** For the UI; stored with the result. */
  readonly details?: JsonValue;
}

export function toolText(text: string, details?: JsonValue): CanopyToolResult {
  return {
    content: [{ type: "text", text }],
    isError: false,
    ...(details === undefined ? {} : { details }),
  };
}

export function toolError(text: string): CanopyToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

/**
 * - `safe`: running the call again after a crash is harmless: it only reads, or every write is
 *   keyed on {@link callKey}.
 * - `unsafe`: a rerun could repeat an effect; the engine returns an error instead of rerunning.
 */
export type ToolReplay = "safe" | "unsafe";

export interface CanopyTool {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  /** JSON Schema of the arguments, without `$schema`. */
  readonly parameters: Record<string, unknown>;
  readonly replay: ToolReplay;
  /**
   * What the user must approve before this call runs, or undefined when it needs nothing. Read
   * before the call's transaction, so `run` checks again with {@link CanopyToolCall.approved}.
   * Only the pi engine's router asks; the Durable adapter refuses a tool that has it.
   */
  readonly approval?: (
    rawArgs: unknown,
    call: CanopyToolCall,
    ports: CanopyPorts,
  ) => Promise<ApprovalRequest | undefined>;
  /** Invalid arguments return an error result and run nothing. Errors `execute` throws propagate. */
  run(rawArgs: unknown, call: CanopyToolCall, ports: CanopyPorts): Promise<CanopyToolResult>;
}

export function defineCanopyTool<S extends z.ZodType>(spec: {
  readonly name: string;
  readonly label: string;
  readonly description: string;
  readonly args: S;
  readonly replay: ToolReplay;
  readonly execute: (
    args: z.output<S>,
    call: CanopyToolCall,
    ports: CanopyPorts,
  ) => Promise<CanopyToolResult>;
  readonly approval?: (
    args: z.output<S>,
    call: CanopyToolCall,
    ports: CanopyPorts,
  ) => Promise<ApprovalRequest | undefined>;
}): CanopyTool {
  const { $schema: _dropped, ...parameters } = z.toJSONSchema(spec.args, { io: "input" });
  const { approval } = spec;
  return {
    name: spec.name,
    label: spec.label,
    description: spec.description,
    parameters,
    replay: spec.replay,
    ...(approval === undefined
      ? {}
      : {
          approval: async (rawArgs: unknown, call: CanopyToolCall, ports: CanopyPorts) => {
            // Invalid arguments need no approval: `run` turns them into an error.
            const args = spec.args.safeParse(rawArgs);
            return args.success ? approval(args.data, call, ports) : undefined;
          },
        }),
    run: async (rawArgs, call, ports) => {
      const args = spec.args.safeParse(rawArgs);
      if (!args.success) return toolError(z.prettifyError(args.error));
      return spec.execute(args.data, call, ports);
    },
  };
}

/** What a pi host needs to offer the tool as a proxy `customTool`. */
export function toToolDescriptor(tool: CanopyTool): ToolDescriptor {
  return {
    name: tool.name,
    label: tool.label,
    description: tool.description,
    parameters: tool.parameters,
  };
}

/**
 * Runs one `canopy.tool` request from a pi host against the tools the node was given. A name the
 * node does not have is an error result, so a stale host cannot call a tool it lost.
 */
export async function runCanopyToolCall({
  tools,
  name,
  rawArgs,
  call,
  ports,
}: {
  readonly tools: readonly CanopyTool[];
  readonly name: string;
  readonly rawArgs: unknown;
  readonly call: CanopyToolCall;
  readonly ports: CanopyPorts;
}): Promise<CanopyToolResult> {
  const tool = tools.find((candidate) => candidate.name === name);
  if (tool === undefined) return toolError(`Tool ${name} is not available to this node.`);
  return tool.run(rawArgs, call, ports);
}
