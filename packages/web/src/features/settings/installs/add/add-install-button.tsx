import { Button } from "@/components/ui/button";
import type { InstallKind, InstallTarget } from "@pi-canopy/shared/installs/install";

/**
 * The "Add" button in the Skills and Extensions sections (install spec W1–W4). It opens the
 * search → preview → confirm → install dialog for `kind` into `target` (the tab's scope).
 *
 * Contract for the sections (owned by the manage builder): render it in the section header with
 * these props. The add builder owns this file and replaces the stub body.
 */
export function AddInstallButton({ kind, target }: { kind: InstallKind; target: InstallTarget }) {
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      disabled
      data-kind={kind}
      data-scope={target.scope}
    >
      Add
    </Button>
  );
}
