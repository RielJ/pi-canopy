import type { ApprovalCard, PromptCard } from "@pi-canopy/shared/contract/cards/cards";
import type { PendingApproval } from "@pi-canopy/shared/threads/approval";
import { describe, expect, it } from "vitest";
import { decisionItems, markerParts, pendingItems, receiptOf } from "../decision-items";

const card = (id: string, prompt: PromptCard["prompt"]): PromptCard => ({
  kind: "prompt",
  key: `card:${id}`,
  id,
  origin: "harness",
  prompt,
  createdAt: 1,
});
const approvalCard: ApprovalCard = {
  kind: "approval",
  key: "card:3",
  id: "3",
  callId: "c3",
  tool: "run",
  reason: "",
  detail: "pnpm build",
  argv: ["pnpm", "build"],
  grants: [],
};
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
      cards: [card("9", { kind: "confirm", title: "Push?", message: "" })],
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

  it("names a prompt by its title and quotes an approval card's command", () => {
    const items = decisionItems({
      ask: undefined,
      approvals: undefined,
      cards: [card("1", { kind: "select", title: "Which tree?", options: ["a"] }), approvalCard],
    });
    expect(items.map(markerParts)).toEqual([
      { text: "Asked: Which tree?" },
      { text: "Wants to run", quote: "pnpm build" },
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
