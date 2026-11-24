import { planAnchorId } from "@/features/plans/plan-card";
import type { PlanView } from "@pi-canopy/shared/api/views";
import { useEffect, useRef } from "react";
import type { TranscriptRow } from "./transcript-model";
import type { TranscriptNav } from "./transcript-nav";

/** Frames to wait for a row scrolled to by index to render its plan card. */
const MAX_FRAMES = 30;

/** The row whose assistant message holds tool call `toolCallId`, or -1. */
export function toolCallRow(rows: readonly TranscriptRow[], toolCallId: string): number {
  return rows.findIndex(
    (row) =>
      row.kind === "assistant" &&
      row.message.content.some((part) => part.type === "toolCall" && part.id === toolCallId),
  );
}

/** The plan id in a `plan-<planId>` hash (without `#`), or undefined. */
export function planIdFromHash(hash: string): string | undefined {
  const match = /^#?plan-(.+)$/.exec(hash);
  return match?.[1];
}

/**
 * W11.2: `#plan-<planId>` scrolls the transcript to that plan's card, once per hash. The list is
 * virtual, so it brings the row in first, then aligns the card under the sticky bars.
 */
export function usePlanAnchor({
  rows,
  plans,
  nav,
  hash,
}: {
  rows: readonly TranscriptRow[];
  plans: readonly PlanView[];
  nav: TranscriptNav | null;
  hash: string;
}) {
  const done = useRef<string | undefined>(undefined);
  useEffect(() => {
    const planId = planIdFromHash(hash);
    if (planId === undefined || done.current === hash) return;
    const plan = plans.find((candidate) => candidate.id === planId);
    if (plan === undefined) return;
    const row = toolCallRow(rows, plan.toolCallId);
    if (row < 0) return;
    done.current = hash;
    nav?.scrollToRow(row);
    let frames = 0;
    let handle = 0;
    const find = () => {
      const card = document.getElementById(planAnchorId(planId));
      if (card !== null) {
        card.scrollIntoView({ block: "start" });
        return;
      }
      frames += 1;
      if (frames < MAX_FRAMES) handle = requestAnimationFrame(find);
    };
    handle = requestAnimationFrame(find);
    return () => cancelAnimationFrame(handle);
  }, [hash, rows, plans, nav]);
}
