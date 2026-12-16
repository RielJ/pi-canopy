import {
  FileTextIcon,
  FilePenLineIcon,
  FilePlusIcon,
  SearchIcon,
  SquareTerminalIcon,
  WrenchIcon,
  type LucideIcon,
} from "lucide-react";
import type { ToolCallView } from "@pi-canopy/shared/contract/transcript/transcript-parts";

/** How a tool call reads as a line: past-tense verb and icon. Unknown tools fall back to their name. */
export type ToolVerb = { readonly verb: string; readonly icon: LucideIcon };

/** The verb of each tool kind the adapter sets; `ask` and `other` have none and show the name. */
const VERBS: Readonly<Partial<Record<ToolCallView["kind"], ToolVerb>>> = {
  read: { verb: "Read", icon: FileTextIcon },
  edit: { verb: "Edited", icon: FilePenLineIcon },
  write: { verb: "Wrote", icon: FilePlusIcon },
  search: { verb: "Searched", icon: SearchIcon },
  shell: { verb: "Ran", icon: SquareTerminalIcon },
};

type KindedCall = Pick<ToolCallView, "kind" | "name">;

/** The call's verb and icon by its `kind`, never its harness tool name. */
export function toolVerb(call: KindedCall): ToolVerb {
  return VERBS[call.kind] ?? { verb: call.name, icon: WrenchIcon };
}

/** A call whose line says everything its arguments do, so the expanded block skips them. */
export function isKnownTool(call: KindedCall): boolean {
  return call.kind in VERBS;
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
