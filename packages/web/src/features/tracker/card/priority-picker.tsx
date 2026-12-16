import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { TASK_PRIORITIES, type TaskPriority } from "@pi-canopy/shared/contract/tasks/task";
import { PRIORITY_LABELS } from "../tracker-list";
import { PriorityDot } from "./priority-icon";

const NONE = "none";

/**
 * Picks a priority or None (SP-27, SP-29). Used by the sheet's Edit form and the New task dialog.
 * `undefined` is None.
 */
export function PriorityPicker({
  value,
  onChange,
  labelledBy,
}: {
  value: TaskPriority | undefined;
  onChange(next: TaskPriority | undefined): void;
  labelledBy: string;
}) {
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      spacing={1}
      aria-labelledby={labelledBy}
      className="flex-wrap"
      value={value ?? NONE}
      onValueChange={(next) => {
        // Clicking the pressed item sends "": keep the current value.
        if (next === "") return;
        onChange(TASK_PRIORITIES.find((p) => p === next));
      }}
    >
      {TASK_PRIORITIES.map((priority) => (
        <ToggleGroupItem key={priority} value={priority}>
          <PriorityDot priority={priority} />
          {PRIORITY_LABELS[priority]}
        </ToggleGroupItem>
      ))}
      <ToggleGroupItem value={NONE}>None</ToggleGroupItem>
    </ToggleGroup>
  );
}
