import { Badge } from "@/components/ui/badge";
import type { InstallRef, InstallTarget } from "@pi-canopy/shared/contract/installs/install";
import type { ReactNode } from "react";
import { UninstallButton } from "./uninstall-dialog";

/** FR-24: a row pi-canopy did not install is marked "Local" and has no actions. */
export function InstalledByBadge({ installedBy }: { installedBy: "canopy" | "local" }) {
  return installedBy === "local" ? <Badge variant="secondary">Local</Badge> : null;
}

/** FR-16, FR-33: a skill bundled in a package names the package; it goes with the package. */
export function FromPackage({ source }: { source: string | undefined }) {
  if (source === undefined) return null;
  return (
    <p className="min-w-0 text-xs text-muted-foreground">
      from <code className="font-mono break-all text-foreground">{source}</code>
    </p>
  );
}

/**
 * Update and Uninstall for a canopy-installed row (FR-24). `item` undefined: no actions.
 * `update` is the Update button, shown once Check for updates found a newer version.
 */
export function RowActions({
  item,
  target,
  update,
}: {
  item: InstallRef | undefined;
  target: InstallTarget;
  update?: ReactNode;
}) {
  if (item === undefined) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 pt-1">
      {update}
      <UninstallButton item={item} target={target} />
    </div>
  );
}
