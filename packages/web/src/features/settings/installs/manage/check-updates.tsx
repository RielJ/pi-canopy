import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { errorMessage } from "@/lib/api/errors";
import type {
  InstallKind,
  InstallRef,
  InstallTarget,
} from "@pi-canopy/shared/contract/installs/install";
import type { ReactNode } from "react";
import { refKey, refLabel } from "./install-ref";
import { useCheckUpdates } from "./manage-queries";
import { UpdateButton } from "./update-dialog";

/** One row's ref and scope, or no ref for a row without actions. */
export interface ManagedRow {
  item: InstallRef | undefined;
  target: InstallTarget;
}

/** Every scope the section's canopy rows live in, each once. */
function targetsOf(rows: readonly ManagedRow[]): InstallTarget[] {
  const targets = new Map<string, InstallTarget>();
  for (const { item, target } of rows) {
    if (item !== undefined) targets.set(target.scope, target);
  }
  return [...targets.values()];
}

/**
 * FR-25: Check for updates for one section. Nothing is checked until the button is pressed.
 * `button` goes in the section toolbar, `summary` under it, and `updateFor` gives a row its
 * Update button once the check found a newer version.
 */
export function useSectionUpdates(kind: InstallKind, rows: readonly ManagedRow[]) {
  const check = useCheckUpdates(kind);
  const targets = targetsOf(rows);
  const button: ReactNode =
    targets.length === 0 ? null : (
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="h-11 md:h-7"
        disabled={check.isPending}
        onClick={() => check.mutate(targets)}
      >
        {check.isPending ? <Spinner data-icon="inline-start" /> : null}
        Check for updates
      </Button>
    );
  const summary = <CheckSummary check={check} />;
  function updateFor({ item, target }: ManagedRow): ReactNode {
    if (item === undefined) return null;
    const update = check.data?.updates.get(refKey(item, target));
    return update === undefined ? null : <UpdateButton update={update} target={target} />;
  }
  return { button, summary, updateFor };
}

function CheckSummary({ check }: { check: ReturnType<typeof useCheckUpdates> }) {
  return (
    <div aria-live="polite" className="text-xs text-muted-foreground empty:hidden">
      {check.isError ? (
        <p role="alert" className="text-destructive">
          {errorMessage(check.error)}
        </p>
      ) : check.data !== undefined ? (
        <>
          <p>
            {check.data.updates.size === 0
              ? "Everything is up to date."
              : `${check.data.updates.size} ${check.data.updates.size === 1 ? "update" : "updates"} available.`}
          </p>
          {check.data.failed.length > 0 ? (
            <ul aria-label="Checks that failed" className="flex flex-col gap-0.5 text-destructive">
              {check.data.failed.map(({ ref, message }) => (
                <li key={refLabel(ref)} className="wrap-break-word">
                  <span className="font-mono">{refLabel(ref)}</span>: {message}
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
