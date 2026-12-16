import { describe, expect, it } from "vitest";
import { ApiErrorSchema } from "../errors";

describe("ApiErrorSchema", () => {
  it("parses a body with every optional field", () => {
    const body = {
      error: {
        code: "install_failed",
        message: "npm failed",
        outputTail: ["npm ERR! 404"],
        details: { files: ["a.ts"] },
      },
    };
    expect(ApiErrorSchema.parse(body)).toEqual(body);
  });

  it("rejects a code outside the list", () => {
    expect(ApiErrorSchema.safeParse({ error: { code: "nope", message: "x" } }).success).toBe(false);
  });
});
