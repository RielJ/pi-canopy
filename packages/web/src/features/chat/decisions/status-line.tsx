/**
 * Decision mode's non-blocking half (option1-rewrite.md, "Decision mode"): proposed threads and
 * the queued message stay inline at the turn that made them, and this one line above the
 * composer counts them ("3 proposals · 1 queued"). Each segment scrolls to its card and flashes
 * it. Background runs join the line with their card (slice 44).
 */
import { drawsAtBottom } from "@/features/plans/plans-context";
import type { ThreadSync } from "@/features/sync/thread-store";
import { ClockIcon, GitForkIcon, type LucideIcon } from "lucide-react";
import { useStore } from "zustand";
import { useTranscriptNav } from "../transcript/scroll/transcript-nav";

/** What a segment jumps to: the element under the last row with this `data-decision-target`. */
export type DecisionTarget = "proposals" | "queued";

type Segment = { target: DecisionTarget; icon: LucideIcon; label: string };

/** The segments for `proposals` pending plans and a queued message; empty when neither. */
export function statusSegments({
  proposals,
  queued,
}: {
  proposals: number;
  queued: boolean;
}): Segment[] {
  return [
    ...(proposals === 0
      ? []
      : [
          {
            target: "proposals" as const,
            icon: GitForkIcon,
            label: `${proposals} ${proposals === 1 ? "proposal" : "proposals"}`,
          },
        ]),
    ...(queued ? [{ target: "queued" as const, icon: ClockIcon, label: "1 queued" }] : []),
  ];
}

const FLASH: Keyframe[] = [
  { boxShadow: "0 0 0 2px var(--color-primary)" },
  { boxShadow: "0 0 0 2px transparent" },
];

/** Brings `target`'s card into view and flashes it. The card draws under the last row. */
function jumpTo(target: DecisionTarget, scrollToLatest: (() => void) | undefined) {
  const find = () => document.querySelector<HTMLElement>(`[data-decision-target="${target}"]`);
  const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
  const show = (element: HTMLElement) => {
    element.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" });
    if (!still) element.animate?.(FLASH, { duration: 1200, easing: "ease-out" });
  };
  const element = find();
  if (element !== null) return show(element);
  // The list draws its footer only near the end: go there, then look again.
  scrollToLatest?.();
  requestAnimationFrame(() => {
    const later = find();
    if (later !== null) show(later);
  });
}

export function StatusLine({ store, queued }: { store: ThreadSync["store"]; queued: boolean }) {
  const nav = useTranscriptNav();
  const proposals = useStore(store, (state) => state.plans.filter(drawsAtBottom).length);
  const segments = statusSegments({ proposals, queued });
  if (segments.length === 0) return null;
  return (
    <nav
      aria-label="Waiting in the chat"
      className="mx-auto mb-1.5 flex w-full max-w-3xl min-w-0 items-center gap-1 px-4 text-xs text-muted-foreground"
    >
      {segments.map(({ target, icon: Icon, label }, index) => (
        <span key={target} className="flex items-center gap-1">
          {index === 0 ? null : <span aria-hidden>·</span>}
          <button
            type="button"
            className="flex items-center gap-1 rounded-md px-1 py-0.5 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            onClick={() => jumpTo(target, nav?.scrollToLatest)}
          >
            <Icon aria-hidden className="size-3.5 shrink-0" />
            {label}
          </button>
        </span>
      ))}
    </nav>
  );
}
