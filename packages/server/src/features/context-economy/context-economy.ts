/**
 * M1 context economy (spec §6.9): command-output filters with raw text in the blob store,
 * constant prompt sections, and the `recall` tool. Masking and pi-vcc compaction are M3.
 */
import {
  defineExtension,
  type Extension,
  hook,
  type HookRegistration,
  type PromptSection,
  type ToolRegistration,
  ToolTask,
} from "@earendil-works/pi-durable";
import { filterToolResult } from "./after-tool";
import { type BlobStore, createBlobStore } from "./blob-store";
import { type CommandTools, DEFAULT_COMMAND_TOOLS } from "./command";
import { createRecallTool } from "./recall-tool";
import { createToolTelemetry, type ToolTelemetry, type ToolTelemetryLog } from "./telemetry";
import { createVccRecallTool } from "./vcc-recall-tool";
import { buildSections, type CavemanMode } from "./sections";

export const CONTEXT_ECONOMY_EXTENSION = "context-economy";

export type ContextEconomyOptions = {
  /** Server data directory; blobs go to `<dataDir>/blobs`. */
  readonly dataDir: string;
  /** caveman-milk mode; "off" adds no caveman section. */
  readonly mode: CavemanMode;
  /** Tools whose output is filtered, by name. Default: `run` (argv) and `bash` (command). */
  readonly commandTools?: CommandTools;
  /** Recall and repeated-call counters for the server log; none when omitted. */
  readonly telemetry?: ToolTelemetryLog;
};

export type ContextEconomy = {
  /** The `afterTool` filter, as a `ToolTask` hook. */
  readonly hooks: readonly HookRegistration[];
  /** Constant sections: caveman (unless "off"), then the condensed-milk explainer. */
  readonly sections: readonly PromptSection[];
  /** `recall` (condensed-milk's `cm_recall`) and `vcc_recall` (pi-vcc's session recall). */
  readonly tools: readonly ToolRegistration[];
  readonly blobs: BlobStore;
  /** Present when `telemetry` was given; its hook is in `hooks`. */
  readonly telemetry: ToolTelemetry | undefined;
  /** The three above as one extension, for `registry.install()`. */
  readonly extension: Extension;
};

export function createContextEconomy(options: ContextEconomyOptions): ContextEconomy {
  const commandTools = options.commandTools ?? DEFAULT_COMMAND_TOOLS;
  const blobs = createBlobStore({ dataDir: options.dataDir });
  const telemetry =
    options.telemetry === undefined
      ? undefined
      : createToolTelemetry({ commandTools, log: options.telemetry });
  const hooks = [
    hook(ToolTask, {
      afterTool: (call, result) => filterToolResult({ call, result, blobs, commandTools }),
    }),
    ...(telemetry === undefined ? [] : [telemetry.hook]),
  ];
  const sections = buildSections(options.mode);
  const tools = [createRecallTool({ blobs, commandTools }), createVccRecallTool()];
  const extension = defineExtension({ name: CONTEXT_ECONOMY_EXTENSION, hooks, sections, tools });
  return { hooks, sections, tools, blobs, telemetry, extension };
}
