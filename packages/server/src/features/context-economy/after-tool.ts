/**
 * The `afterTool` hook (Durable `ToolHooks.afterTool`, dist/harness/types.d.ts:1124): filters a
 * command tool's text output, stores the pre-filter text in the blob store, and records what it
 * did in `details.contextEconomy`. Hooks cannot commit (pi-durable skill); this one only returns
 * the replacement result, which Durable stores (dist/harness/tool.js:787-789).
 */
import type { ToolExecutionResult, ToolHookCall } from "@earendil-works/pi-durable";
import type { BlobSha, BlobStore } from "./blob-store";
import { type CommandTools, commandOf } from "./command";
import { type FilterRecord, withFilterRecord } from "./details";
import { filterOutput } from "./filter-output";

/** The marker that names a stored raw output in the filtered text. */
export function rawMarker(sha: BlobSha): string {
  return `[raw: ${sha}]`;
}

/**
 * Replace `result` with its filtered form, or return undefined to leave it as is. Untouched:
 * nested calls (programs read their output), tools that run no command, results with any
 * non-text item (FR-34: images pass through, never filtered or stored), and output no filter
 * shortens.
 */
export async function filterToolResult(input: {
  readonly call: ToolHookCall;
  readonly result: ToolExecutionResult;
  readonly blobs: BlobStore;
  readonly commandTools: CommandTools;
}): Promise<ToolExecutionResult | undefined> {
  const { call, result } = input;
  if (call.parent !== undefined) return undefined;
  const command = commandOf({
    tools: input.commandTools,
    toolName: call.name,
    args: call.arguments,
  });
  if (command === undefined) return undefined;
  const items = result.output ?? [];
  const texts: string[] = [];
  for (const item of items) {
    if (item.type !== "text") return undefined;
    texts.push(item.text);
  }
  const text = texts.join("\n");
  const filtered = filterOutput({ command, text, isError: result.isError === true });
  if (filtered.kind === "unchanged") return undefined;

  const rawBytes = Buffer.byteLength(text, "utf8");
  // A sensitive filter's raw text is never stored; an ANSI-only change loses nothing worth keeping.
  const store = !filtered.sensitive && filtered.raw !== filtered.output;
  const rawSha = store ? await input.blobs.put(filtered.raw) : undefined;
  const output =
    rawSha === undefined ? filtered.output : `${filtered.output}\n${rawMarker(rawSha)}`;
  if (output.length >= text.length) return undefined;

  const record: FilterRecord = {
    filter: filtered.filter,
    rawBytes,
    ...(rawSha === undefined ? {} : { rawSha }),
    ...(filtered.sensitive ? { sensitive: true } : {}),
  };
  return {
    ...result,
    output: [{ type: "text", text: output }],
    details: withFilterRecord(result.details, record),
  };
}
