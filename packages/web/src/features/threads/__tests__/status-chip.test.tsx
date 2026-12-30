import {
  formatThreadStatus,
  THREAD_STATUS_PRECEDENCE,
} from "@pi-canopy/shared/threads/thread-status";
import type { ThreadStatus, ThreadStatusKind } from "@pi-canopy/shared/threads/thread-fields";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { statusTone, ThreadStatusChip, type StatusTone } from "../status-chip";

/** One sample per kind. `satisfies` fails to compile when a kind is added and not listed here. */
const SAMPLES = {
  archived: { kind: "archived" },
  dropped: { kind: "dropped" },
  done: { kind: "done" },
  completing: { kind: "completing" },
  checking: { kind: "checking" },
  checks_queued: { kind: "checks_queued", since: 0 },
  waiting_on_node: { kind: "waiting_on_node", nodeId: "n2", title: "Auth API" },
  waiting_on_parent: { kind: "waiting_on_parent", handedOverFrom: "Auth API" },
  building: { kind: "building" },
  discussing: { kind: "discussing" },
  splitting: { kind: "splitting" },
  queued: { kind: "queued", position: 3 },
  merged: { kind: "merged" },
  failed: { kind: "failed", reason: "Provider overloaded" },
  blocked: { kind: "blocked" },
  waiting: { kind: "waiting", settled: 2, total: 5 },
  waiting_on_command: { kind: "waiting_on_command" },
  waiting_on_sibling: { kind: "waiting_on_sibling" },
  behind_dep: { kind: "behind_dep" },
  ready: { kind: "ready" },
  needs_you: { kind: "needs_you", cause: "ask_user" },
  idle: { kind: "idle" },
} as const satisfies { [K in ThreadStatusKind]: Extract<ThreadStatus, { kind: K }> };

const EXPECTED_TONE: Record<ThreadStatusKind, StatusTone> = {
  archived: "neutral",
  dropped: "neutral",
  done: "done",
  completing: "running",
  checking: "running",
  checks_queued: "neutral",
  waiting_on_node: "neutral",
  waiting_on_parent: "neutral",
  building: "running",
  discussing: "running",
  splitting: "running",
  queued: "neutral",
  merged: "done",
  failed: "failed",
  blocked: "attention",
  waiting: "neutral",
  waiting_on_command: "neutral",
  waiting_on_sibling: "neutral",
  behind_dep: "neutral",
  ready: "neutral",
  needs_you: "attention",
  idle: "neutral",
};

describe("ThreadStatusChip", () => {
  it("has a sample for every kind in the shared precedence list", () => {
    expect(Object.keys(SAMPLES).toSorted()).toEqual([...THREAD_STATUS_PRECEDENCE].toSorted());
  });

  it.each(Object.values(SAMPLES))("renders $kind with its label and tone", (status) => {
    render(<ThreadStatusChip status={status} />);
    const chip = screen.getByText(formatThreadStatus(status));
    expect(chip).toHaveAttribute("data-status", status.kind);
    expect(chip).toHaveAttribute("data-tone", EXPECTED_TONE[status.kind]);
    expect(statusTone(status)).toBe(EXPECTED_TONE[status.kind]);
  });

  // Shape carries the status as well as colour, so it reads without colour vision.
  it.each([
    [SAMPLES.building, "arc"],
    [SAMPLES.needs_you, "dot"],
    [SAMPLES.done, "leaf"],
    [SAMPLES.failed, "cross"],
    [SAMPLES.waiting, "ring"],
  ] as const)("draws %o with a %s glyph", (status, glyph) => {
    render(<ThreadStatusChip status={status} />);
    const chip = screen.getByText(formatThreadStatus(status));
    const svg = chip.querySelector("svg[data-glyph]");
    expect(svg).toHaveAttribute("data-glyph", glyph);
    expect(svg).toHaveAttribute("aria-hidden", "true");
  });

  it("turns the running arc only when motion is allowed", () => {
    render(<ThreadStatusChip status={SAMPLES.building} />);
    const svg = screen.getByText(formatThreadStatus(SAMPLES.building)).querySelector("svg");
    expect(svg).toHaveClass("motion-safe:animate-spin");
  });

  it("shows the failure reason as a tooltip", () => {
    render(<ThreadStatusChip status={SAMPLES.failed} />);
    expect(screen.getByText(formatThreadStatus(SAMPLES.failed))).toHaveAttribute(
      "title",
      "Provider overloaded",
    );
  });
});

describe("a session that sleeps", () => {
  it.each([
    { status: SAMPLES.idle, sleep: "asleep", text: "Asleep", tone: "neutral" },
    { status: SAMPLES.idle, sleep: "waking", text: "Waking", tone: "running" },
    { status: SAMPLES.done, sleep: "waking", text: "Waking", tone: "running" },
    { status: SAMPLES.done, sleep: "asleep", text: "Done, asleep", tone: "done" },
  ] as const)("$status.kind and $sleep reads $text", ({ status, sleep, text, tone }) => {
    const { container } = render(<ThreadStatusChip status={status} sleep={sleep} />);
    expect(container).toHaveTextContent(text);
    expect(container.querySelector("[data-tone]")).toHaveAttribute("data-tone", tone);
  });
});
