import { Button } from "@/components/ui/button";
import { ResponsivePanel, usePanelState } from "@/components/ui/responsive-panel";
import type { InstallKind, InstallTarget } from "@pi-canopy/shared/contract/installs/install";
import { PlusIcon } from "lucide-react";
import { AddInstallFlow } from "./add-install-flow";

/**
 * The "Add" button in the Skills and Extensions sections (install spec W1–W4). It opens the
 * search → preview → confirm → install dialog for `kind` into `target` (the tab's scope): a
 * dialog on wide screens, a bottom sheet on phones. Closing returns focus to this button.
 */
export function AddInstallButton({ kind, target }: { kind: InstallKind; target: InstallTarget }) {
  const panel = usePanelState();
  const noun = kind === "skill" ? "skill" : "package";
  const where = target.scope === "global" ? "globally" : "to this project";
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="h-11 md:h-7"
        data-kind={kind}
        data-scope={target.scope}
        aria-haspopup="dialog"
        onClick={(event) => panel.openFrom(event.currentTarget)}
      >
        <PlusIcon data-icon="inline-start" />
        Add
      </Button>
      <ResponsivePanel
        panel={panel}
        title={target.scope === "global" ? `Add a global ${noun}` : `Add a ${noun}`}
        description={`Search for a ${noun} or paste its source, check what it contains, then install it ${where}.`}
        className="min-w-0 md:max-h-[min(40rem,calc(100dvh-10rem))] md:overflow-y-auto md:overscroll-contain"
      >
        {/* Mounted only while open, so every open starts at search. */}
        {panel.open ? (
          <AddInstallFlow kind={kind} target={target} onClose={() => panel.setOpen(false)} />
        ) : null}
      </ResponsivePanel>
    </>
  );
}
