import { ApiErrorSchema } from "@pi-canopy/shared/errors";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { badRequest, notBuilt, unsupported } from "../errors";

function zodError(schema: z.ZodType, input: unknown): z.core.$ZodError {
  const result = schema.safeParse(input);
  if (result.success) throw new Error("expected the parse to fail");
  return result.error;
}

describe("badRequest", () => {
  it("prefixes the first issue's dotted path", async () => {
    const error = zodError(z.object({ a: z.object({ b: z.string() }) }), { a: { b: 1 } });
    const response = badRequest(error);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { code: "bad_request", message: `a.b: ${error.issues[0]?.message}` },
    });
  });

  it("has no prefix when the issue is at the root", async () => {
    const error = zodError(z.string(), 1);
    const response = badRequest(error);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { code: "bad_request", message: error.issues[0]?.message },
    });
  });

  it("says invalid request when there are no issues", async () => {
    const response = badRequest(new z.ZodError([]));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { code: "bad_request", message: "invalid request" },
    });
  });
});

describe("notBuilt", () => {
  it("answers 501 with a body the contract parses", async () => {
    const response = notBuilt({ route: "GET /grow" });
    expect(response.status).toBe(501);
    const body = ApiErrorSchema.parse(await response.json());
    expect(body.error.code).toBe("not_built");
  });
});

describe("unsupported", () => {
  it("carries the capability and a status of 409", () => {
    const error = unsupported({ capability: "fork", message: "cannot fork" });
    expect(error.status).toBe(409);
    expect(error.code).toBe("unsupported");
    expect(error.details).toEqual({ capability: "fork" });
  });
});
