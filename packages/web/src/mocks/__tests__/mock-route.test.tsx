import { ApiErrorSchema } from "@pi-canopy/shared/contract/errors";
import { type AnyHandler } from "msw";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { mockContractRoute, mockError } from "../mock-route";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

function listen(...handlers: AnyHandler[]) {
  server = setupServer(...handlers);
  server.listen({ onUnhandledFrame: "error" });
}

async function post(path: string, body: unknown) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

describe("mockContractRoute", () => {
  it("takes the method and path from the route", () => {
    const handler = mockContractRoute("abort", () => ({ ok: true }));
    expect(handler.info.method).toBe("POST");
    expect(handler.info.path).toBe("/api/threads/:id/abort");
    const patch = mockContractRoute("patchThread", () =>
      mockError({ status: 404, code: "not_found", message: "No such thread" }),
    );
    expect(patch.info.method).toBe("PATCH");
  });

  it("passes the parsed params and body to the resolver and sends the parsed reply", async () => {
    const seen: unknown[] = [];
    listen(
      mockContractRoute("abort", ({ params, body }) => {
        seen.push(params, body);
        return { ok: true };
      }),
    );
    const { status, body } = await post("/api/threads/t-1/abort", { requestId: "r-1" });
    expect(status).toBe(200);
    expect(body).toEqual({ ok: true });
    expect(seen).toEqual([{ id: "t-1" }, { requestId: "r-1" }]);
  });

  it("answers a body the route rejects with a 400 bad_request, without calling the resolver", async () => {
    let called = false;
    listen(
      mockContractRoute("abort", () => {
        called = true;
        return { ok: true };
      }),
    );
    const { status, body } = await post("/api/threads/t-1/abort", { nope: 1 });
    expect(status).toBe(400);
    expect(ApiErrorSchema.parse(body).error.code).toBe("bad_request");
    expect(called).toBe(false);
  });

  it("parses the query of a GET route", async () => {
    let archived: unknown;
    listen(
      mockContractRoute("listChats", ({ query }) => {
        archived = query.archived;
        return { chats: [] };
      }),
    );
    expect((await fetch("/api/chats?archived=true")).status).toBe(200);
    expect(archived).toBe(true);
  });

  it("throws when the resolver's reply does not match the response schema", async () => {
    // @ts-expect-error -- the reply is wrong on purpose.
    const handler = mockContractRoute("abort", () => ({ ok: "yes" }));
    // The error is not `instanceof Error` in this realm, so `toThrow` can't see it: match the message.
    await expect(
      handler.run({
        request: new Request(new URL("/api/threads/t-1/abort", window.location.origin), {
          method: "POST",
          body: JSON.stringify({ requestId: "r-1" }),
        }),
        requestId: "1",
      }),
    ).rejects.toHaveProperty(
      "message",
      expect.stringContaining("mock abort: the reply does not match its response schema"),
    );
  });

  it("sends a mockError reply as is", async () => {
    listen(
      mockContractRoute("abort", () =>
        mockError({ status: 404, code: "not_found", message: "No such" }),
      ),
    );
    const { status, body } = await post("/api/threads/t-1/abort", { requestId: "r-1" });
    expect(status).toBe(404);
    expect(body).toEqual({ error: { code: "not_found", message: "No such" } });
  });
});

describe("mockError", () => {
  it("builds a body that parses with ApiErrorSchema", async () => {
    const response = mockError({
      status: 409,
      code: "conflict",
      message: "Main checkout has uncommitted changes.",
      details: { files: ["a.ts"] },
    });
    expect(response.status).toBe(409);
    expect(ApiErrorSchema.parse(await response.json())).toEqual({
      error: {
        code: "conflict",
        message: "Main checkout has uncommitted changes.",
        details: { files: ["a.ts"] },
      },
    });
  });

  it("throws on an extra the shared schema does not allow", () => {
    expect(() =>
      mockError({
        status: 409,
        code: "ambiguous",
        message: "Too many",
        candidates: Array.from({ length: 21 }, (_, i) => `f${i}.ts`),
      }),
    ).toThrow(/candidates/);
  });
});
