/** What a node's system prompt says about the project and the folder it works in (PS-4, PS-5). */
import type { CheckCommands } from "@pi-canopy/shared/project-setup/project-setup";

export function folderNotes({
  checks = {},
  setupProblem,
}: {
  readonly checks?: CheckCommands | undefined;
  /** What went wrong when the folder was made ready; null when nothing did. */
  readonly setupProblem: string | null;
}): string[] {
  const commands = [
    checks.test === undefined ? [] : [`test with \`${checks.test}\``],
    checks.lint === undefined ? [] : [`lint with \`${checks.lint}\``],
    checks.typecheck === undefined ? [] : [`typecheck with \`${checks.typecheck}\``],
  ].flat();
  return [
    ...(commands.length === 0 ? [] : [`This project's checks: ${commands.join(", ")}.`]),
    ...(setupProblem === null
      ? []
      : [
          "Canopy could not get your folder fully ready. Put it right first if your work needs " +
            `it.\n\n${setupProblem}`,
        ]),
  ];
}
