import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { arePaneKeysOn, setPaneKeysOn } from "@/features/panes/panes-storage";
import { useId, useState } from "react";
import { SettingsSection } from "./settings-section";

/** The switch for Terminals' `Ctrl-a` keys (sessions spec PA-6). Each device keeps its own. */
export function PaneKeysSection() {
  const id = useId();
  const [isOn, setIsOn] = useState(arePaneKeysOn);
  return (
    <SettingsSection title="Keyboard" description="Saved on this device only.">
      <Field orientation="horizontal" className="gap-4">
        <FieldContent>
          <FieldLabel htmlFor={id}>Pane keys</FieldLabel>
          <FieldDescription id={`${id}-keys`}>
            In Terminals, press Ctrl-a, then h, j, k or l to move, z to zoom, x to close the pane,
            or n for the next session that needs you.
          </FieldDescription>
        </FieldContent>
        <Switch
          id={id}
          checked={isOn}
          aria-describedby={`${id}-keys`}
          onCheckedChange={(next) => {
            setPaneKeysOn(next);
            setIsOn(next);
          }}
        />
      </Field>
    </SettingsSection>
  );
}
