import type { Card } from "@pi-canopy/shared/engine/cards";
import type { PendingApproval } from "@pi-canopy/shared/threads/approval";
import { describe, expect, it } from "vitest";
import { decisionItems, markerParts, pendingItems, receiptOf } from "../decision-items";

const owner = { type: "node", treeId: "root-1", nodeId: "n" } as const;
const card = (id: number, prompt: Card["prompt"]): Card => ({
  id,
  owner,
  source: "extension",
  prompt,
  status: { state: "open" },
  createdAt: 1,
});
const approval = (over: Partial<PendingApproval>): PendingApproval => ({
  taskId: 1,
  callId: "c1",
  tool: "bash",
  reason: "",
  detail: "",
  ...over,
});

describe("decisionItems", () => {
  it("lists the ask, then approvals, then dialog cards, each with a stable key", () => {
    const items = decisionItems({
      ask: { askId: "a1", kind: "code", toId: "n2", toTitle: "Auth", question: "Which port?" },
      approvals: [approval({ taskId: 4 })],
      cards: [card(9, { kind: "confirm", title: "Push?", message: "" })],
    });
    expect(items.map((item) => item.key)).toEqual(["ask:a1", "approval:4", "card:9"]);
    expect(pendingItems(items, new Set(["approval:4"])).map((item) => item.key)).toEqual([
      "ask:a1",
      "card:9",
    ]);
  });
});

describe("markerParts", () => {
  it("quotes a run's argv and an edit's file name", () => {
    const run = decisionItems({
      ask: undefined,
      approvals: [
        approval({ tool: "run", argv: ["rm", "-rf", "dist"], detail: "rm -rf dist" }),
        approval({ taskId: 2, tool: "edit", detail: "packages/shared/src/thread.ts" }),
      ],
      cards: [],
    });
    expect(run.map(markerParts)).toEqual([
      { text: "Wants to run", quote: "rm -rf dist" },
      { text: "Wants to edit", quote: "thread.ts" },
    ]);
  });

  it("cuts a long command and keeps only its first line", () => {
    const [item] = decisionItems({
      ask: undefined,
      approvals: [approval({ detail: `${"x".repeat(80)}\nsecond line` })],
      cards: [],
    });
    if (item === undefined) throw new Error("no item");
    expect(markerParts(item).quote).toBe(`${"x".repeat(47)}…`);
  });

  it("names a dialog by its title and an ask_user card as a question", () => {
    const items = decisionItems({
      ask: undefined,
      approvals: undefined,
      cards: [
        card(1, { kind: "select", title: "Which tree?", options: ["a"] }),
        card(2, { kind: "ask_user", args: { question: "Which port?" } }),
      ],
    });
    expect(items.map(markerParts)).toEqual([
      { text: "Asked: Which tree?" },
      { text: "Asked a question" },
    ]);
  });
});

describe("receiptOf", () => {
  it("says what the user did, to what, and when", () => {
    const [item] = decisionItems({
      ask: undefined,
      approvals: [approval({ tool: "run", argv: ["pnpm", "test"] })],
      cards: [],
    });
    if (item === undefined) throw new Error("no item");
    expect(receiptOf(item, "denied", "14:03")).toEqual({
      key: "approval:1",
      text: "Denied run",
      quote: "pnpm test",
      at: "14:03",
    });
  });
});
