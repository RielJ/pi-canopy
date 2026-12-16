import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { apiErrorOutputTail } from "../errors";
import { requestJson } from "../request-json";

afterEach(() => {
  vi.unstubAllGlobals();
});

function respond(status: number, body: unknown): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(body), { status })),
  );
}

async function failure(): Promise<unknown> {
  try {
    await requestJson({ url: "/api/installs", method: "POST", body: {}, schema: z.object({}) });
  } catch (error) {
    return error;
  }
  throw new Error("expected the request to fail");
}

describe("requestJson install failures (install spec FR-31)", () => {
  it("keeps the output tail of install_failed", async () => {
    respond(502, {
      error: {
        code: "install_failed",
        message: "npm failed",
        outputTail: ["npm ERR! 404", "done"],
      },
    });
    expect(apiErrorOutputTail(await failure())).toEqual(["npm ERR! 404", "done"]);
  });

  it("gives an empty tail for other failures", async () => {
    respond(404, { error: { code: "not_found", message: "gone" } });
    expect(apiErrorOutputTail(await failure())).toEqual([]);
    expect(apiErrorOutputTail(new Error("x"))).toEqual([]);
  });
});
