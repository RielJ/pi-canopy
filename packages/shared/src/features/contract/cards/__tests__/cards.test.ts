import { describe, expect, it } from "vitest";
import { DecisionCardSchema } from "../cards";

describe("DecisionCardSchema", () => {
  it("discriminates approval and outsideRead cards on kind", () => {
    const approval = DecisionCardSchema.parse({
      kind: "approval",
      key: "card:1",
      id: "ap1",
      callId: "c1",
      tool: "bash",
      reason: "writes outside",
      detail: "rm -rf x",
      grants: ["15m"],
    });
    const outside = DecisionCardSchema.parse({
      kind: "outsideRead",
      key: "card:2",
      callId: "c2",
      path: "/etc/hosts",
      dir: "/etc",
    });
    expect([approval.kind, outside.kind]).toEqual(["approval", "outsideRead"]);
  });

  it("rejects an unknown card kind", () => {
    expect(DecisionCardSchema.safeParse({ kind: "owner", key: "k" }).success).toBe(false);
  });

  it("rejects an outsideRead card without a path", () => {
    expect(
      DecisionCardSchema.safeParse({ kind: "outsideRead", key: "k", callId: "c", dir: "/etc" })
        .success,
    ).toBe(false);
  });
});
