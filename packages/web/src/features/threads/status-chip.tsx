import { Badge } from "@/components/ui/badge";
import {
  assertNever,
  formatThreadStatus,
  type ThreadStatus,
} from "@pi-canopy/shared/threads/thread-status";
import { cva } from "class-variance-authority";
import { cn } from "@/lib/utils";
import type { ReactNode } from "react";

/**
 * Status colour groups (spec §6.7, AC-11): running blue, needs-you orange, done green, failed red,
 * the rest neutral. Text always carries the status too (§8 accessibility).
 */
export type StatusTone = "running" | "attention" | "done" | "failed" | "neutral";

export function statusTone(status: ThreadStatus): StatusTone {
  switch (status.kind) {
    case "building":
    case "discussing":
    case "splitting":
    case "completing":
    case "checking":
      return "running";
    case "needs_you":
      return "attention";
    case "done":
    case "merged":
      return "done";
    case "failed":
      return "failed";
    case "archived":
    case "dropped":
    case "queued":
    case "checks_queued":
    case "waiting":
    case "waiting_on_node":
    case "waiting_on_parent":
    case "waiting_on_sibling":
    case "behind_dep":
    case "ready":
    case "idle":
      return "neutral";
    default:
      return assertNever(status);
  }
}

const chipVariants = cva("", {
  variants: {
    tone: {
      running: "bg-status-running/15 text-status-running",
      attention: "bg-status-attention/15 text-status-attention",
      done: "bg-status-done/15 text-status-done",
      failed: "bg-status-failed/15 text-status-failed",
      neutral: "border-border bg-transparent text-status-neutral",
    },
  },
});

const dotVariants = cva("size-1.5 rounded-full", {
  variants: {
    tone: {
      running: "bg-status-running motion-safe:animate-pulse",
      attention: "bg-status-attention",
      done: "bg-status-done",
      failed: "bg-status-failed",
      neutral: "bg-status-neutral",
    },
  },
});

/**
 * The status chip used by the chat list, and later the chat header and graph cards. `label`
 * replaces the status text where the caller knows more (a fork row's "Summary failed").
 */
export function ThreadStatusChip({
  status,
  label,
  className,
  labelClassName,
  children,
}: {
  status: ThreadStatus;
  label?: string;
  className?: string;
  /** On the text alone, e.g. the chat header hides it on phones and keeps the dot. */
  labelClassName?: string;
  /** After the text, e.g. the header's jump arrow. */
  children?: ReactNode;
}) {
  const tone = statusTone(status);
  return (
    <Badge
      variant="outline"
      data-tone={tone}
      data-status={status.kind}
      title={status.kind === "failed" ? status.reason : undefined}
      className={cn(chipVariants({ tone }), className)}
    >
      <span aria-hidden className={dotVariants({ tone })} />
      {labelClassName === undefined ? (
        (label ?? formatThreadStatus(status))
      ) : (
        <span className={labelClassName}>{label ?? formatThreadStatus(status)}</span>
      )}
      {children}
    </Badge>
  );
}

/** FR-33 `Branch` chip for every thread that is not a HEAD. */
export function BranchChip({ className }: { className?: string }) {
  return (
    <Badge variant="secondary" className={className}>
      Branch
    </Badge>
  );
}
