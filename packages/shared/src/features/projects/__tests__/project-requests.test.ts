import { describe, expect, it } from "vitest";
import { StartProjectImproveRequestSchema } from "../../grow/grow";
import { PairLinkViewSchema } from "../../devices/pairing";
import { StatusViewSchema, UpdateProjectRequestSchema } from "../project-requests";

describe("UpdateProjectRequestSchema", () => {
  it("accepts a touch", () => {
    expect(UpdateProjectRequestSchema.safeParse({ requestId: "r", touch: true }).success).toBe(
      true,
    );
  });

  it("rejects a request that changes nothing", () => {
    expect(UpdateProjectRequestSchema.safeParse({ requestId: "r" }).success).toBe(false);
  });
});

describe("StatusViewSchema", () => {
  const status = { commit: "abc1234", env: "dev", running: 0, queued: 0, buildsRunning: 0 };

  it("parses a status without a release", () => {
    expect(StatusViewSchema.parse(status).env).toBe("dev");
  });

  it("rejects an unknown env", () => {
    expect(StatusViewSchema.safeParse({ ...status, env: "staging" }).success).toBe(false);
  });
});

describe("StartProjectImproveRequestSchema", () => {
  it("rejects an empty description", () => {
    expect(StartProjectImproveRequestSchema.safeParse({ requestId: "r", text: "  " }).success).toBe(
      false,
    );
    expect(
      StartProjectImproveRequestSchema.safeParse({ requestId: "r", text: "add x" }).success,
    ).toBe(true);
  });
});

describe("PairLinkViewSchema", () => {
  it("rejects a link that is not a URL", () => {
    const link = {
      url: "https://a.test/pair#ott=x",
      expiresAt: "2026-12-17T10:00:00.000Z",
      reachable: true,
      localOrigin: "http://127.0.0.1:3000",
    };
    expect(PairLinkViewSchema.safeParse(link).success).toBe(true);
    expect(PairLinkViewSchema.safeParse({ ...link, url: "nope" }).success).toBe(false);
  });
});
