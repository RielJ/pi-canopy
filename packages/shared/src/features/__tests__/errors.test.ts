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

  it("parses a not_built error (501)", () => {
    const body = { error: { code: "not_built", message: "listSkills is not built yet" } };
    expect(ApiErrorSchema.parse(body)).toEqual(body);
  });

  it("parses an unsupported error (409) that names the missing capability", () => {
    const body = {
      error: {
        code: "unsupported",
        message: "This tree's harness cannot fork",
        details: { capability: "fork" },
      },
    };
    expect(ApiErrorSchema.parse(body)).toEqual(body);
  });

  it("rejects an unsupported error that names a capability outside the list", () => {
    const body = { error: { code: "unsupported", message: "x", details: { capability: "fly" } } };
    expect(ApiErrorSchema.safeParse(body).success).toBe(false);
  });
});
