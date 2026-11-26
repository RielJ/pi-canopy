import {
  FileTextIcon,
  FilePenLineIcon,
  FilePlusIcon,
  FolderOpenIcon,
  SearchIcon,
  SquareTerminalIcon,
  WrenchIcon,
  type LucideIcon,
} from "lucide-react";
import type { ToolCallPart, ToolResultMessage } from "../transcript/transcript-model";

/** How a tool call reads as a line: past-tense verb and icon. Unknown tools fall back to their name. */
export type ToolVerb = { readonly verb: string; readonly icon: LucideIcon };

const VERBS: Readonly<Record<string, ToolVerb>> = {
  read: { verb: "Read", icon: FileTextIcon },
  edit: { verb: "Edited", icon: FilePenLineIcon },
  write: { verb: "Wrote", icon: FilePlusIcon },
  grep: { verb: "Searched", icon: SearchIcon },
  find: { verb: "Searched", icon: SearchIcon },
  glob: { verb: "Searched", icon: SearchIcon },
  ls: { verb: "Listed", icon: FolderOpenIcon },
  bash: { verb: "Ran", icon: SquareTerminalIcon },
  run: { verb: "Ran", icon: SquareTerminalIcon },
};

export function toolVerb(name: string): ToolVerb {
  return VERBS[name] ?? { verb: name, icon: WrenchIcon };
}

/** A tool whose line says everything its arguments do, so the expanded block skips them. */
export function isKnownTool(name: string): boolean {
  return name in VERBS;
}

/** Lines added and removed by a file change. */
export type DiffStat = { readonly added: number; readonly removed: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The unified patch an edit result carries in `details.patch`, when it has one. */
export function editPatch(result: ToolResultMessage | undefined): string | undefined {
  const details: unknown = result?.details;
  if (!isRecord(details)) return undefined;
  const patch = details["patch"];
  return typeof patch === "string" && patch.trim() !== "" ? patch : undefined;
}

function countPatch(patch: string): DiffStat {
  let added = 0;
  let removed = 0;
  for (const line of patch.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) added++;
    else if (line.startsWith("-")) removed++;
  }
  return { added, removed };
}

/**
 * Lines a successful edit or write changed: an edit counts its result's patch, a write counts the
 * lines of the content it wrote. Undefined for other tools, failed calls, and calls still running.
 */
export function diffStat(
  call: ToolCallPart,
  result: ToolResultMessage | undefined,
): DiffStat | undefined {
  if (result === undefined || result.isError) return undefined;
  if (call.name === "edit") {
    const patch = editPatch(result);
    return patch === undefined ? undefined : countPatch(patch);
  }
  if (call.name === "write") {
    const content = call.arguments["content"];
    if (typeof content !== "string") return undefined;
    const lines = content === "" ? 0 : content.replace(/\n$/, "").split("\n").length;
    return { added: lines, removed: 0 };
  }
  return undefined;
}
