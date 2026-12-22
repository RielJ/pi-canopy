import { Button } from "@/components/ui/button";
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { useId, type ReactNode } from "react";
import { sourceLabel, type SwitchState } from "./switches";

/**
 * One extension with its switch. The line under it names the level that decides the
 * switch; on the Project tab a project override has "Use global" to drop it. A `blocked` one has
 * no switch, and the line says why it never loads.
 */
export function SwitchRow({
  name,
  badges,
  description,
  path,
  details,
  actions,
  blocked,
  state,
  onChange,
  onReset,
}: {
  name: string;
  badges?: ReactNode;
  description?: string;
  path: string;
  details?: ReactNode;
  /** Update and Uninstall for a canopy-installed item (install spec FR-24). */
  actions?: ReactNode;
  /** Why it never loads, whatever its switch says. */
  blocked?: string | undefined;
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
            {blocked === undefined ? (
              <FieldLabel htmlFor={id} className="min-w-0 font-mono break-all">
                {name}
              </FieldLabel>
            ) : (
              <span className="min-w-0 font-mono text-sm font-medium break-all">{name}</span>
            )}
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
            <span>{blocked ?? sourceLabel(state)}</span>
            {blocked === undefined && onReset && state.source === "project" ? (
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
        {blocked === undefined ? (
          <Switch
            id={id}
            checked={state.enabled}
            onCheckedChange={onChange}
            aria-describedby={`${id}-source`}
            className="mt-0.5"
          />
        ) : null}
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
