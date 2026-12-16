import { AddInstallButton } from "@/features/settings/installs/add/add-install-button";
import type { InstallKind, InstallTarget } from "@pi-canopy/shared/contract/installs/install";
import type { ReactNode } from "react";

/**
 * The buttons under a Skills or Extensions heading: Add installs into the tab's scope (W1–W4);
 * `children` holds Check for updates (FR-25).
 */
export function SectionToolbar({
  kind,
  target,
  children,
}: {
  kind: InstallKind;
  target: InstallTarget;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <AddInstallButton kind={kind} target={target} />
      {children}
    </div>
  );
}

/** The scope the tab installs into: the Global tab has no project switches. */
export function tabTarget(projectId: string, project: unknown): InstallTarget {
  return project === undefined ? { scope: "global" } : { scope: "project", projectId };
}
