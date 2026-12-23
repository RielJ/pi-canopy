import { describe, expect, it } from "vitest";
import { ServerMessageSchema } from "../../sync/sync";
import { TreeNodeSchema } from "../../tree/tree";
import { NeedsYouViewSchema } from "../needs-you";

const node = { threadId: "t5", title: "peek panel", viaTitles: ["run card"] };
const prompt = {
  kind: "prompt",
  key: "card:a5",
  id: "a5",
  origin: "harness",
  prompt: {
    kind: "select",
    title: "When only one member is still running, should peek keep the member tabs?",
    options: [{ label: "Keep the tabs" }, { label: "Drop the tabs" }],
    multiSelect: false,
  },
  createdAt: 1,
};
const approval = {
  kind: "approval",
  key: "card:h3",
  id: "h3",
  callId: "call-3",
  tool: "bash",
  reason: '"pnpm" is not on the allowlist.',
  detail: "pnpm --filter @pi-canopy/web test peek",
  grants: ["15m", "untilDone"],
};
const view = {
  open: [{ node, askedAt: 2, card: prompt }],
  answered: [
    {
      node: { threadId: "t6", title: "run badge", viaTitles: ["run card"] },
      askedAt: 1,
      card: approval,
      answer: { text: "Denied", answeredAt: 3, answeredFrom: "t1", note: "Use just test" },
    },
  ],
};

describe("NeedsYouViewSchema", () => {
  it("parses an open native ask as a prompt card and an answered denial", () => {
    const parsed = NeedsYouViewSchema.parse(view);
    expect(parsed.open[0]?.card.kind).toBe("prompt");
    expect(parsed.answered[0]?.answer.note).toBe("Use just test");
  });

  it("rejects a card type outside the decision cards and an empty deny reason", () => {
    const item = { node, askedAt: 2, card: { ...prompt, kind: "needsYou" } };
    expect(NeedsYouViewSchema.safeParse({ open: [item], answered: [] }).success).toBe(false);
    const answered = view.answered.map((a) => ({ ...a, answer: { ...a.answer, note: "" } }));
    expect(NeedsYouViewSchema.safeParse({ ...view, answered }).success).toBe(false);
  });
});

describe("thread.needsYou", () => {
  it("is a server message on the thread topic", () => {
    const parsed = ServerMessageSchema.parse({ type: "thread.needsYou", id: "t1", view });
    expect(parsed.type).toBe("thread.needsYou");
  });

  it("rejects a message without its view", () => {
    expect(ServerMessageSchema.safeParse({ type: "thread.needsYou", id: "t1" }).success).toBe(
      false,
    );
  });
});

describe("tree node badges", () => {
  const { needsYou, reviewState } = TreeNodeSchema.shape;

  it("takes a positive Needs-you count and a review state", () => {
    expect(needsYou.parse(3)).toBe(3);
    expect(needsYou.parse(undefined)).toBeUndefined();
    expect(reviewState.parse("ready_for_review")).toBe("ready_for_review");
  });

  it("rejects a zero count and an unknown review state", () => {
    expect(needsYou.safeParse(0).success).toBe(false);
    expect(reviewState.safeParse("reviewed").success).toBe(false);
  });
});
