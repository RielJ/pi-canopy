import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { WhenBusySchema, type WhenBusy } from "@pi-canopy/shared/contract/threads/message-requests";
import { CornerDownRightIcon, ListEndIcon, ZapIcon, type LucideIcon } from "lucide-react";

const OPTIONS: readonly {
  readonly value: WhenBusy;
  readonly label: string;
  readonly hint: string;
  readonly icon: LucideIcon;
}[] = [
  { value: "interrupt", label: "Interrupt", hint: "Stop the run, then send", icon: ZapIcon },
  { value: "followUp", label: "Queue", hint: "Send after the run ends", icon: ListEndIcon },
  {
    value: "steer",
    label: "Steer",
    hint: "Send at the run's next turn",
    icon: CornerDownRightIcon,
  },
];

/**
 * FR-22a: how a message typed during a run goes out. A narrow composer shows the icons only; each
 * segment keeps its name for screen readers and a 44 px target on touch.
 */
export function WhenBusyToggle({
  value,
  onChange,
}: {
  value: WhenBusy;
  onChange: (value: WhenBusy) => void;
}) {
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="lg"
      spacing={0}
      aria-label="Send mode while the run is busy"
      value={value}
      // Clicking the selected segment again yields "": keep the current mode.
      onValueChange={(next) => {
        const parsed = WhenBusySchema.safeParse(next);
        if (parsed.success) onChange(parsed.data);
      }}
    >
      {OPTIONS.map(({ value: option, label, hint, icon: Icon }) => (
        <ToggleGroupItem
          key={option}
          value={option}
          title={hint}
          className="select-none pointer-coarse:h-11 pointer-coarse:min-w-11"
        >
          <Icon aria-hidden />
          <span className="sr-only @xl:not-sr-only">{label}</span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}
