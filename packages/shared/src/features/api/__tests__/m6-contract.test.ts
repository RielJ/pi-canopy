import { describe, expect, it } from "vitest";
import { ThreadDocSchema } from "../../threads/thread-doc";
import { SendMessageRequestSchema, apiRoutes } from "../endpoints";

const requestId = "req-0001";

describe("SendMessageRequestSchema whenBusy (FR-22a)", () => {
  it("is optional and not defaulted (the server reads absent as steer)", () => {
    expect(SendMessageRequestSchema.parse({ requestId, text: "hi" })).not.toHaveProperty(
      "whenBusy",
    );
  });

  it.each(["steer", "followUp", "interrupt"] as const)("accepts %s", (whenBusy) => {
    expect(SendMessageRequestSchema.parse({ requestId, text: "hi", whenBusy }).whenBusy).toBe(
      whenBusy,
    );
  });

  it("rejects pi-durable's reject", () => {
    expect(
      SendMessageRequestSchema.safeParse({ requestId, text: "hi", whenBusy: "reject" }).success,
    ).toBe(false);
  });
});

describe("Improve contract (W13)", () => {
  it("has no W13 /improve routes: the project route replaced them (F6)", () => {
    const paths = Object.values(apiRoutes).map((route) => route.path);
    expect(paths).not.toContain("/improve");
    expect(paths).not.toContain("/improve/config");
  });

  it("a thread doc may carry system: improve", () => {
    const doc = ThreadDocSchema.shape.system;
    expect(doc.parse("improve")).toBe("improve");
    expect(doc.parse(undefined)).toBeUndefined();
    expect(doc.safeParse("other").success).toBe(false);
  });
});
