import { describe, expect, it } from "vitest";
import { apiRoutes } from "../../api/endpoints";
import { CreatePairLinkRequestSchema, CreatePairLinkResponseSchema } from "../pair-link";

describe("createPairLink", () => {
  it("routes POST /pair-links with only a requestId in the body", () => {
    const route = apiRoutes.createPairLink;
    expect(`${route.method} ${route.path}`).toBe("POST /pair-links");
    expect(CreatePairLinkRequestSchema.parse({ requestId: "r1" })).toEqual({ requestId: "r1" });
  });

  it("answers with the link, its ISO expiry, and whether another device can reach it", () => {
    const link = {
      url: "https://box.tail.ts.net/pair#ott=abc",
      expiresAt: "2026-12-01T10:05:00.000Z",
      reachable: true,
      localOrigin: "http://127.0.0.1:7420",
    };
    expect(CreatePairLinkResponseSchema.parse(link)).toEqual(link);
    expect(CreatePairLinkResponseSchema.safeParse({ ...link, expiresAt: "soon" }).success).toBe(
      false,
    );
    expect(CreatePairLinkResponseSchema.safeParse({ ...link, url: "not a url" }).success).toBe(
      false,
    );
  });

  it("requires the server's own origin as a URL", () => {
    const link = {
      url: "https://box.tail.ts.net/pair#ott=abc",
      expiresAt: "2026-12-01T10:05:00.000Z",
      reachable: true,
      localOrigin: "http://127.0.0.1:7555",
    };
    expect(CreatePairLinkResponseSchema.parse(link).localOrigin).toBe("http://127.0.0.1:7555");
    const { localOrigin: _, ...withoutLocalOrigin } = link;
    expect(CreatePairLinkResponseSchema.safeParse(withoutLocalOrigin).success).toBe(false);
    expect(
      CreatePairLinkResponseSchema.safeParse({ ...link, localOrigin: "127.0.0.1:7555" }).success,
    ).toBe(false);
  });
});
