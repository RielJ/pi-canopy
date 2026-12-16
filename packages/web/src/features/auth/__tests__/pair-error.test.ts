import { ApiRequestError } from "@/lib/api/errors";
import { describe, expect, it } from "vitest";
import { pairErrorText, REJECTED_PAIR_LINK_TEXT } from "../pair-error";

describe("pairErrorText", () => {
  // better-auth 1.7.27 sends 400 `{ "message": "Invalid token" }` for a used and a garbage token
  // (server acceptance test `pairing.test.ts`); that body is not an ApiError, so it arrives as `http`.
  it("names a rejected link for better-auth's 400", () => {
    const error = new ApiRequestError({ kind: "http", status: 400, message: "Bad Request" });
    expect(pairErrorText(error)).toBe(REJECTED_PAIR_LINK_TEXT);
  });

  it("names a rejected link for a 401", () => {
    const error = new ApiRequestError({
      kind: "api",
      status: 401,
      code: "unauthorized",
      message: "No session",
    });
    expect(pairErrorText(error)).toBe(REJECTED_PAIR_LINK_TEXT);
  });

  it("says the server is unreachable on a network failure", () => {
    const error = new ApiRequestError({ kind: "network", message: "Failed to fetch" });
    expect(pairErrorText(error)).toMatch(/^Can't reach the pi-canopy server\./);
  });

  it("keeps the status for other HTTP failures", () => {
    const error = new ApiRequestError({ kind: "http", status: 500, message: "Internal" });
    expect(pairErrorText(error)).toMatch(/^Request failed \(500\)\./);
  });
});
