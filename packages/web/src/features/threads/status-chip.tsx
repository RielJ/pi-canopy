import { Badge } from "@/components/ui/badge";
import { assertNever, formatThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-fields";
import type { SessionSleepState } from "@pi-canopy/shared/threads/thread-summary";
import { cva } from "class-variance-authority";
import { cn } from "@/lib/utils";
import type { ReactNode } from "react";

/**
 * Status colour groups (spec §6.7, AC-11): running blue, your-turn amber, done green, failed red,
 * the rest neutral. Text always carries the status too (§8 accessibility).
 */
export type StatusTone = "running" | "attention" | "done" | "failed" | "neutral";

/** The glyph's colour where it stands without its chip. */
export const TONE_TEXT: Record<StatusTone, string> = {
  running: "text-status-running",
  attention: "text-status-attention",
  done: "text-status-done",
  failed: "text-status-failed",
  neutral: "text-status-neutral",
};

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

/**
 * Each tone has its own shape so a chip reads without colour: a turning arc while running, a solid
 * dot for your turn, a leaf when done, a cross on failure, an open ring while it waits.
 */
const GLYPH = {
  running: {
    name: "arc",
    className: "motion-safe:animate-spin motion-safe:[animation-duration:1.6s]",
    body: (
      <path
        d="M6 1.5a4.5 4.5 0 1 1-4.5 4.5"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
      />
    ),
  },
  attention: {
    name: "dot",
    className: "",
    body: <circle cx="6" cy="6" r="3.25" fill="currentColor" />,
  },
  done: {
    name: "leaf",
    className: "",
    body: (
      <path
        d="M2 10c0-5 3-8 8-8 0 5-3 8-8 8Zm0 0 4-4"
        fill="currentColor"
        fillOpacity={0.35}
        stroke="currentColor"
        strokeWidth={1.4}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    ),
  },
  failed: {
    name: "cross",
    className: "",
    body: (
      <path
        d="M3 3l6 6M9 3 3 9"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.8}
        strokeLinecap="round"
      />
    ),
  },
  neutral: {
    name: "ring",
    className: "",
    body: <circle cx="6" cy="6" r="3.5" fill="none" stroke="currentColor" strokeWidth={1.5} />,
  },
} satisfies Record<StatusTone, { name: string; className: string; body: ReactNode }>;

/** The tone's shape, so status reads without colour. Inherits the text colour. */
export function StatusGlyph({ tone }: { tone: StatusTone }) {
  const glyph = GLYPH[tone];
  return (
    <svg
      viewBox="0 0 12 12"
      aria-hidden="true"
      data-glyph={glyph.name}
      className={cn("size-2.5 shrink-0", glyph.className)}
    >
      {glyph.body}
    </svg>
  );
}

/** A moon: no process holds the session. Quiet, because nothing is wrong and nothing is lost. */
export function SleepGlyph() {
  return (
    <svg viewBox="0 0 12 12" aria-hidden="true" data-glyph="moon" className="size-2.5 shrink-0">
      <path
        d="M10.4 6.3a4.5 4.5 0 1 1-4.7-4.7 3.4 3.4 0 0 0 4.7 4.7z"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.3}
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * The status chip used by the chat list, and later the chat header and graph cards. `label`
 * replaces the status text where the caller knows more (a fork row's "Summary failed"). `sleep`
 * takes the place of Idle; beside any other status it is a moon, and Waking replaces them all.
 */
export function ThreadStatusChip({
  status,
  sleep,
  label,
  className,
  labelClassName,
  children,
}: {
  status: ThreadStatus;
  sleep?: SessionSleepState | undefined;
  label?: string;
  className?: string;
  /** On the text alone, e.g. the chat header hides it on phones and keeps the dot. */
  labelClassName?: string;
  /** After the text, e.g. the header's jump arrow. */
  children?: ReactNode;
}) {
  const waking = sleep === "waking";
  const asleep = sleep === "asleep";
  const resting = asleep && status.kind === "idle";
  const tone = waking ? "running" : statusTone(status);
  const text = waking ? "Waking" : resting ? "Asleep" : (label ?? formatThreadStatus(status));
  return (
    <Badge
      variant="outline"
      data-tone={tone}
      data-status={status.kind}
      data-sleep={sleep}
      title={status.kind === "failed" ? status.reason : undefined}
      className={cn(chipVariants({ tone }), className)}
    >
      {resting ? <SleepGlyph /> : <StatusGlyph tone={tone} />}
      {labelClassName === undefined ? text : <span className={labelClassName}>{text}</span>}
      {asleep && !resting ? (
        <span className="inline-flex text-muted-foreground" title="Asleep. A message wakes it.">
          <SleepGlyph />
          <span className="sr-only">, asleep</span>
        </span>
      ) : null}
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

/** On a tree that runs on pi rather than Pi Durable (option1-rewrite.md S41). */
export function PiEngineChip({ className }: { className?: string }) {
  return (
    <Badge variant="outline" className={className} title="Runs on pi">
      pi
    </Badge>
  );
}
