import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { SkillModeSchema, type SkillMode } from "@pi-canopy/shared/settings/project-settings";
import type { SkillView } from "@pi-canopy/shared/installs/skills-extensions";
import { useId, type ReactNode } from "react";
import type { SkillState } from "./switches";

/** What each mode does, as the control's tooltips say it. */
export const MODE_HINTS: Readonly<Record<SkillMode, string>> = {
  off: "Never loads.",
  manual: "Loads only when you pick it with / or type /skill:name.",
  auto: "Listed for the agent, which loads it when a task matches.",
};

const MODES: readonly { readonly mode: SkillMode; readonly label: string }[] = [
  { mode: "off", label: "Off" },
  { mode: "manual", label: "Manual" },
  { mode: "auto", label: "Auto" },
];

/** A skill's scope as the user names it: a global skill, or one local to this project. */
export function scopeLabel(scope: SkillView["scope"]): string {
  return scope === "global" ? "Global" : "Local";
}

/**
 * One skill: its name, scope, Preview, and Off | Manual | Auto. On the Project tab a mode the
 * project sets has Reset, which hands the choice back to the global setting.
 */
export function SkillRow({
  skill,
  state,
  update,
  note,
  onPreview,
  onChange,
  onReset,
}: {
  skill: SkillView;
  state: SkillState;
  /** The Update button, once Check for updates found a newer version. */
  update?: ReactNode;
  /** A line of its own under the row. */
  note?: ReactNode;
  onPreview: (opener: HTMLElement) => void;
  onChange: (mode: SkillMode) => void;
  /** Set on the Project tab: removes the project's mode. */
  onReset?: () => void;
}) {
  const nameId = useId();
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5">
      <div className="flex min-w-0 flex-1 basis-full items-center gap-2 md:basis-0">
        <span id={nameId} data-row-name className="min-w-0 font-mono text-sm break-all">
          {skill.name}
        </span>
        <Badge variant="outline">{scopeLabel(skill.scope)}</Badge>
        {skill.missing ? <Badge variant="destructive">Missing</Badge> : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {update}
        {onReset && state.source === "project" ? (
          <Button
            type="button"
            variant="link"
            size="xs"
            onClick={onReset}
            aria-label={`Use the global setting for ${skill.name}`}
            className="h-11 px-1 text-xs md:h-auto"
          >
            Reset
          </Button>
        ) : null}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-11 md:h-8"
          aria-label={`Preview ${skill.name}`}
          onClick={(event) => onPreview(event.currentTarget)}
        >
          Preview
        </Button>
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          spacing={0}
          value={state.mode}
          aria-labelledby={nameId}
          onValueChange={(value) => {
            // Radix clears the value when the picked item is pressed again; keep the mode.
            const mode = SkillModeSchema.safeParse(value);
            if (mode.success && mode.data !== state.mode) onChange(mode.data);
          }}
        >
          {MODES.map(({ mode, label }) => (
            <ToggleGroupItem
              key={mode}
              value={mode}
              title={MODE_HINTS[mode]}
              className="h-11 px-3 md:h-8"
            >
              {label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      {note ? <div className="basis-full empty:hidden">{note}</div> : null}
    </li>
  );
}
