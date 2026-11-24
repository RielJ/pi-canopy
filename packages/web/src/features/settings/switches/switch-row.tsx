import { Button } from "@/components/ui/button";
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { useId, type ReactNode } from "react";
import { sourceLabel, type SwitchKind, type SwitchState } from "./switches";

/**
 * One skill or extension with its switch. The line under it names the level that decides the
 * switch; on the Project tab a project override has "Use global" to drop it.
 */
export function SwitchRow({
  name,
  kind,
  badges,
  description,
  path,
  details,
  actions,
  state,
  onChange,
  onReset,
}: {
  name: string;
  kind: SwitchKind;
  badges?: ReactNode;
  description?: string;
  path: string;
  details?: ReactNode;
  /** Update and Uninstall for a canopy-installed item (install spec FR-24). */
  actions?: ReactNode;
  state: SwitchState;
  onChange: (enabled: boolean) => void;
  /** Set when the project overrides the switch: removes the override. */
  onReset?: () => void;
}) {
  const id = useId();
  return (
    <li className="py-3 first:pt-0 last:pb-0">
      <Field orientation="horizontal" className="gap-4">
        <FieldContent className="min-w-0 gap-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <FieldLabel htmlFor={id} className="min-w-0 font-mono break-all">
              {name}
            </FieldLabel>
            {badges}
          </div>
          {description ? <FieldDescription>{description}</FieldDescription> : null}
          <p className="truncate font-mono text-xs text-muted-foreground" title={path}>
            {path}
          </p>
          {details}
          <p
            id={`${id}-source`}
            className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground"
          >
            <span>{sourceLabel(state, kind)}</span>
            {onReset && state.source === "project" ? (
              <Button
                type="button"
                variant="link"
                size="xs"
                onClick={onReset}
                aria-label={`Use the global setting for ${name}`}
                className="h-auto px-0 py-1 text-xs"
              >
                Use global
              </Button>
            ) : null}
          </p>
          {actions}
        </FieldContent>
        <Switch
          id={id}
          checked={state.enabled}
          onCheckedChange={onChange}
          aria-describedby={`${id}-source`}
          // A 44 px tall hit area on touch; the switch itself stays 18 px.
          className="mt-0.5 after:-inset-y-3.5 md:after:-inset-y-2"
        />
      </Field>
    </li>
  );
}

/** The list around {@link SwitchRow}s: rows split by rules. */
export function SwitchList({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul aria-label={label} className="flex flex-col divide-y">
      {children}
    </ul>
  );
}
