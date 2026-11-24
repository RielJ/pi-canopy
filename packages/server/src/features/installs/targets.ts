/** Request targets (`InstallTarget`) to the folders installers act on, and back. */
import type { InstallTarget } from "@pi-canopy/shared/installs/install";
import type { ResolvedTarget } from "./installer";
import { scopeDirs } from "./records";

export function resolveGlobalTarget(homeDir: string | undefined): ResolvedTarget {
  return { scope: "global", ...scopeDirs({ scope: "global", homeDir }) };
}

export function resolveProjectTarget({
  projectId,
  projectPath,
}: {
  projectId: string;
  projectPath: string;
}): ResolvedTarget {
  return {
    scope: "project",
    projectId,
    projectPath,
    ...scopeDirs({ scope: "project", projectPath }),
  };
}

/** The request-level target of a resolved one: what switch writers take. */
export function installTargetOf(target: ResolvedTarget): InstallTarget {
  if (target.scope === "global") return { scope: "global" };
  if (target.projectId === undefined) throw new Error("project target without projectId");
  return { scope: "project", projectId: target.projectId };
}
