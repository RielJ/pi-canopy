import type { TaskKind } from "@pi-canopy/shared/contract/tasks/task";
import { BugIcon, CircleHelpIcon, LightbulbIcon, type LucideIcon } from "lucide-react";

/** Each task kind's icon, on Filed cards, Tracker rows and the task sheet. */
export const KIND_ICONS = {
  bug: BugIcon,
  question: CircleHelpIcon,
  feature: LightbulbIcon,
} as const satisfies Record<TaskKind, LucideIcon>;

export const KIND_LABELS = {
  bug: "Bug",
  question: "Question",
  feature: "Feature",
} as const satisfies Record<TaskKind, string>;
