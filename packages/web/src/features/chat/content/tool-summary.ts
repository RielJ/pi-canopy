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
import type { ToolCallView } from "@pi-canopy/shared/contract/transcript/transcript-parts";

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

/**
 * Lines a successful file change added and removed, as the server counted them (Q3). Undefined for
 * other tools, failed calls, and calls still running.
 */
export function diffStat(call: ToolCallView): DiffStat | undefined {
  return call.status === "done" ? call.diffStat : undefined;
}
