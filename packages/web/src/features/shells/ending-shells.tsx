import type { Shell } from "@pi-canopy/shared/shells/shell";
import { useActiveProject } from "@/features/projects/active-project";
import { useProjectShells } from "./queries";

const LIST = new Intl.ListFormat("en", { type: "conjunction" });

/** The shells that end when these nodes' worktrees are removed (SH-9). */
export function useEndingShells(threadIds: readonly string[]): readonly Shell[] {
  const { projectId } = useActiveProject();
  const { data = [] } = useProjectShells(projectId);
  return data.filter(({ endsWith }) => endsWith.some((id) => threadIds.includes(id)));
}

/** "2 open shells close, which stops pnpm dev." */
export function endingShellsText(shells: readonly Pick<Shell, "state">[]): string {
  const closing =
    shells.length === 1 ? "1 open shell closes" : `${shells.length} open shells close`;
  const commands = shells.flatMap(({ state }) => (state.kind === "running" ? [state.command] : []));
  return commands.length === 0
    ? `${closing}.`
    : `${closing}, which stops ${LIST.format(commands)}.`;
}

/** A line for a dialog's description; nothing when no shell ends. */
export function EndingShells({ threadIds }: { threadIds: readonly string[] }) {
  const shells = useEndingShells(threadIds);
  if (shells.length === 0) return null;
  return (
    <span className="mt-2 block wrap-anywhere text-foreground">{endingShellsText(shells)}</span>
  );
}
