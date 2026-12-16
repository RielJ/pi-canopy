import { Badge } from "@/components/ui/badge";
import type { ClosedTreeView } from "@pi-canopy/shared/contract/threads/thread-summary";
import { CircleCheckIcon, CircleSlashIcon } from "lucide-react";
import { OUTCOME_LABEL } from "./close-tree";

/**
 * A closed root's outcome (`POST /threads/:id/close-tree`): Done or Abandoned, on its Chats row and
 * in its header. The reason, when given, is the tooltip.
 */
export function OutcomeChip({
  closed,
  className,
}: {
  closed: Pick<ClosedTreeView, "outcome" | "reason">;
  className?: string;
}) {
  const Icon = closed.outcome === "done" ? CircleCheckIcon : CircleSlashIcon;
  return (
    <Badge
      variant="outline"
      className={className}
      title={closed.reason ?? undefined}
      aria-label={`Closed: ${OUTCOME_LABEL[closed.outcome]}`}
    >
      <Icon
        data-icon="inline-start"
        className={closed.outcome === "done" ? "text-status-done" : "text-muted-foreground"}
      />
      {OUTCOME_LABEL[closed.outcome]}
    </Badge>
  );
}
