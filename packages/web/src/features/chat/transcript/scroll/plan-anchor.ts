import { planAnchorId } from "@/features/plans/plan-card";
import { drawsAtBottom } from "@/features/plans/plans-context";
import type { PlanView } from "@pi-canopy/shared/plans/plan-view";
import { useEffect, useRef } from "react";
import {
  chatRoot,
  maxScrollTop,
  scrollTopFor,
  scrollTopOf,
  scrollToTop,
  type Scroller,
} from "./scroller";
import type { TranscriptRow } from "../transcript-model";
import type { TranscriptNav } from "./transcript-nav";

/** Frames to keep aligning the card: rows above it measure, and the list may follow the bottom. */
const MAX_FRAMES = 180;
/**
 * Frames the card must stay in place before the alignment stops. Rows above it can measure a few
 * frames after a quiet spell (markdown and code blocks render late), so a short spell is not enough.
 */
const STABLE_FRAMES = 20;
/** Input that means the user scrolls on their own: the alignment stops instead of fighting them. */
const USER_SCROLL_EVENTS = ["wheel", "touchstart", "keydown", "pointerdown"] as const;
/** Re-issue the row scroll this often while the card has not rendered. */
const RETRY_ROW_EVERY = 10;
/** The card's top sits this far below the top of the view. */
const PLAN_GAP = 8;

/** The row whose assistant message holds tool call `toolCallId`, or -1. */
export function toolCallRow(rows: readonly TranscriptRow[], toolCallId: string): number {
  return rows.findIndex(
    (row) =>
      row.kind === "assistant" &&
      row.parts.some((part) => part.type === "toolCall" && part.id === toolCallId),
  );
}

/** The plan id in a `plan-<planId>` hash (without `#`), or undefined. */
export function planIdFromHash(hash: string): string | undefined {
  const match = /^#?plan-(.+)$/.exec(hash);
  return match?.[1];
}

/**
 * The scroll that puts `card`'s top just below the top of the view (under the sticky app header in
 * the window, the chat card's top edge from lg up), clamped to what the scroller can scroll.
 */
export function planScrollTop(card: Element, scroller: Scroller = null): number {
  const top = scrollTopFor(scroller, card, PLAN_GAP);
  return Math.round(Math.min(Math.max(0, top), maxScrollTop(scroller)));
}

/**
 * W11.2: `#plan-<planId>` scrolls the transcript to that plan's card, once per hash. The list is
 * virtual, so it brings the row in first, then scrolls the scroller so the card's top sits at
 * the top of the view. It re-aligns each frame until the card stays put: rows above it measure late,
 * and a transcript pinned to the bottom follows the first resizes. The first scroll away from the
 * bottom unpins it. Wheel, touch, key or pointer input stops the loop.
 */
export function usePlanAnchor({
  rows,
  plans,
  nav,
  hash,
  scroller = null,
}: {
  rows: readonly TranscriptRow[];
  plans: readonly PlanView[];
  nav: TranscriptNav | null;
  hash: string;
  /** The chat card from lg up, else the window (`null`). */
  scroller?: Scroller;
}) {
  const done = useRef<string | undefined>(undefined);
  // The loop outlives row updates (they re-run the effect); only a new jump or unmount stops it.
  const loop = useRef(0);
  useEffect(() => {
    const stop = () => cancelAnimationFrame(loop.current);
    for (const type of USER_SCROLL_EVENTS) window.addEventListener(type, stop, { passive: true });
    return () => {
      stop();
      for (const type of USER_SCROLL_EVENTS) window.removeEventListener(type, stop);
    };
  }, []);

  useEffect(() => {
    const planId = planIdFromHash(hash);
    if (planId === undefined || done.current === hash) return;
    const plan = plans.find((candidate) => candidate.id === planId);
    if (plan === undefined) return;
    // A pending plan draws under the last row; a settled one at its call.
    const row = drawsAtBottom(plan) ? rows.length - 1 : toolCallRow(rows, plan.toolCallId);
    if (row < 0) return;
    done.current = hash;
    cancelAnimationFrame(loop.current);
    nav?.scrollToRow(row);
    let frames = 0;
    let stable = 0;
    const step = () => {
      frames += 1;
      const card = chatRoot(scroller).querySelector(`#${CSS.escape(planAnchorId(planId))}`);
      if (card === null) {
        if (frames % RETRY_ROW_EVERY === 0) nav?.scrollToRow(row);
      } else {
        const top = planScrollTop(card, scroller);
        if (Math.abs(top - scrollTopOf(scroller)) <= 1) {
          stable += 1;
          if (stable >= STABLE_FRAMES) return;
        } else {
          stable = 0;
          scrollToTop(scroller, top);
        }
      }
      if (frames < MAX_FRAMES) loop.current = requestAnimationFrame(step);
    };
    loop.current = requestAnimationFrame(step);
  }, [hash, rows, plans, nav, scroller]);
}
