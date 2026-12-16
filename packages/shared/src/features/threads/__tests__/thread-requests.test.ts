import { describe, expect, it } from "vitest";
import { DecideApprovalRequestSchema } from "../message-requests";
import { ForkRequestSchema, SplitRequestSchema, TagRequestSchema } from "../thread-requests";

describe("thread request bodies", () => {
  it("fork and split anchor at a row key", () => {
    expect(
      ForkRequestSchema.parse({ requestId: "r1", title: "Branch", anchorKey: "u1" }).anchorKey,
    ).toBe("u1");
    expect(SplitRequestSchema.parse({ requestId: "r1", anchorKey: "a2" }).anchorKey).toBe("a2");
    expect(
      ForkRequestSchema.safeParse({ requestId: "r1", title: "B", anchorKey: "" }).success,
    ).toBe(false);
  });

  it("approval decisions name the card by string id", () => {
    expect(
      DecideApprovalRequestSchema.parse({ requestId: "r1", cardId: "approval:7", approve: true })
        .cardId,
    ).toBe("approval:7");
    expect(
      DecideApprovalRequestSchema.safeParse({ requestId: "r1", taskId: 7, approve: true }).success,
    ).toBe(false);
  });

  it("tag requests normalise the tag", () => {
    expect(TagRequestSchema.parse({ requestId: "r1", tag: " Fix Me " }).tag).toBe("fix-me");
    expect(TagRequestSchema.safeParse({ requestId: "r1", tag: "-bad" }).success).toBe(false);
  });
});
