import { createServer, type RequestListener, type Server } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { BOOT_HEADER, BOOT_ID } from "@/app/web-app";
import { checkAddress } from "../check-address";

const open: Server[] = [];
afterEach(async () => {
  for (const server of open.splice(0)) {
    server.closeAllConnections();
    await new Promise((closed) => server.close(closed));
  }
});

async function listen(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  open.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return `http://127.0.0.1:${address.port}`;
}

describe("checkAddress", () => {
  it("knows this server, and sends nothing secret to ask", async () => {
    const seen: { url: string | undefined; headers: string[] }[] = [];
    const origin = await listen((req, res) => {
      seen.push({ url: req.url, headers: Object.keys(req.headers) });
      res.setHeader(BOOT_HEADER, BOOT_ID).end("{}");
    });
    expect(await checkAddress({ origin })).toBe("this_server");
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe("/healthz");
    expect(seen[0]?.headers).not.toContain("cookie");
    expect(seen[0]?.headers).not.toContain("authorization");
  });

  it("does not take another canopy, or anything else that answers, for this server", async () => {
    const canopy = await listen((_, res) => res.setHeader(BOOT_HEADER, "another-boot").end("{}"));
    const website = await listen((_, res) => res.end("<!doctype html>"));
    expect(await checkAddress({ origin: canopy })).toBe("other_server");
    expect(await checkAddress({ origin: website })).toBe("other_server");
  });

  it("is no answer when nothing listens there", async () => {
    const origin = await listen(() => {});
    const server = open.pop();
    await new Promise((closed) => server?.close(closed));
    expect(await checkAddress({ origin })).toBe("no_answer");
  });

  it("gives up on an address that never answers", async () => {
    const origin = await listen(() => {});
    const startedAt = Date.now();
    expect(await checkAddress({ origin, timeoutMs: 100 })).toBe("no_answer");
    expect(Date.now() - startedAt).toBeLessThan(2_000);
  });
});
