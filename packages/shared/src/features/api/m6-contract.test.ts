import { describe, expect, it } from "vitest";
import { ThreadDocSchema } from "../threads/thread-doc";
import {
  ImproveConfigRequestSchema,
  ImproveStateResponseSchema,
  SendMessageRequestSchema,
  StartImproveRequestSchema,
  apiRoutes,
} from "./endpoints";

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
  it("GET /improve allows both nulls", () => {
    expect(ImproveStateResponseSchema.parse({ repoPath: null, rootId: null })).toEqual({
      repoPath: null,
      rootId: null,
    });
  });

  it("PUT /improve/config needs an absolute path", () => {
    expect(ImproveConfigRequestSchema.safeParse({ requestId, repoPath: "code/pi" }).success).toBe(
      false,
    );
    expect(ImproveConfigRequestSchema.safeParse({ requestId, repoPath: "/code/pi" }).success).toBe(
      true,
    );
  });

  it("POST /improve defaults to build and needs text", () => {
    expect(StartImproveRequestSchema.parse({ requestId, text: " Fix it " })).toEqual({
      requestId,
      text: "Fix it",
      mode: "build",
    });
    expect(StartImproveRequestSchema.safeParse({ requestId, text: "  " }).success).toBe(false);
  });

  it("registers the three routes", () => {
    expect(apiRoutes.improveState.path).toBe("/improve");
    expect(apiRoutes.improveConfig.method).toBe("PUT");
    expect(apiRoutes.startImprove.method).toBe("POST");
  });

  it("a thread doc may carry system: improve", () => {
    const doc = ThreadDocSchema.shape.system;
    expect(doc.parse("improve")).toBe("improve");
    expect(doc.parse(undefined)).toBeUndefined();
    expect(doc.safeParse("other").success).toBe(false);
  });
});
