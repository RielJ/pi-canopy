import type { Shell } from "@pi-canopy/shared/shells/shell";

/** The owner's name for it, else the command it runs, else its program: `zsh`. */
export function shellName(shell: Pick<Shell, "title" | "state" | "program">): string {
  if (shell.title !== null) return shell.title;
  return shell.state.kind === "running" ? shell.state.command : shell.program;
}
