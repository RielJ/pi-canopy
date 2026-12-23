import type { ApprovalCard, PromptCard } from "@pi-canopy/shared/cards/cards";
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
const approval = (over: Partial<ApprovalCard>): ApprovalCard => ({
  kind: "approval",
  key: "card:1",
  id: "1",
  callId: "c1",
  tool: "bash",
  reason: "",
  detail: "",
  grants: [],
  ...over,
});

describe("decisionItems", () => {
  it("lists the ask, then approvals, then dialog cards, each with a stable key", () => {
    const items = decisionItems({
      ask: { askId: "a1", toTitle: "Auth", question: "Which port?" },
      cards: [
        card("9", { kind: "confirm", title: "Push?", message: "" }),
        approval({ id: "4", key: "card:4" }),
      ],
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
      cards: [
        approval({ tool: "run", argv: ["rm", "-rf", "dist"], detail: "rm -rf dist" }),
        approval({ id: "2", tool: "edit", detail: "packages/shared/src/thread.ts" }),
      ],
    });
    expect(run.map(markerParts)).toEqual([
      { text: "Wants to run", quote: "rm -rf dist" },
      { text: "Wants to edit", quote: "thread.ts" },
    ]);
  });

  it("cuts a long command and keeps only its first line", () => {
    const [item] = decisionItems({
      ask: undefined,
      cards: [approval({ detail: `${"x".repeat(80)}\nsecond line` })],
    });
    if (item === undefined) throw new Error("no item");
    expect(markerParts(item).quote).toBe(`${"x".repeat(47)}…`);
  });

  it("names a prompt by its title and quotes an approval card's command", () => {
    const items = decisionItems({
      ask: undefined,
      cards: [
        card("1", {
          kind: "select",
          title: "Which tree?",
          options: [{ label: "a" }],
          multiSelect: false,
        }),
        approvalCard,
      ],
    });
    expect(items.map(markerParts)).toEqual([
      { text: "Wants to run", quote: "pnpm build" },
      { text: "Asked: Which tree?" },
    ]);
  });
});

describe("receiptOf", () => {
  it("says what the user did, to what, and when", () => {
    const [item] = decisionItems({
      ask: undefined,
      cards: [approval({ tool: "run", argv: ["pnpm", "test"] })],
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
