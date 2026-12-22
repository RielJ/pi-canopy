import { createServer } from "node:net";
import { connect } from "node:net";
import { describe, expect, it } from "vitest";
import { connectTarget, installOfflineGuard, isLoopback, LIVE_ENV } from "./vitest-offline-guard";

describe("offline guard", () => {
  it("is installed in this run, which has no PI_CANOPY_LIVE=1", () => {
    expect(process.env[LIVE_ENV]).not.toBe("1");
    expect(installOfflineGuard()).toBe(true);
  });

  it("stays off when PI_CANOPY_LIVE=1", () => {
    expect(installOfflineGuard({ [LIVE_ENV]: "1" })).toBe(false);
  });

  it("refuses fetch to a model provider before any request leaves", async () => {
    const error = await fetch("https://api.anthropic.com/v1/messages").catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(Error);
    const cause = error instanceof Error ? error.cause : undefined;
    expect(String(cause instanceof Error ? cause.message : error)).toContain(
      "offline guard: a test tried to connect to api.anthropic.com:443",
    );
  });

  it.runIf(process.versions.bun !== undefined)("refuses a WebSocket to a public address", () => {
    expect(() => new WebSocket("wss://example.com/socket")).toThrow(
      /offline guard.*example\.com:443/,
    );
  });

  it("refuses a raw socket to a public address", () => {
    expect(() => connect({ host: "1.1.1.1", port: 443 })).toThrow(/offline guard.*1\.1\.1\.1:443/);
  });

  it("lets a test reach a local server", async () => {
    const server = createServer((socket) => socket.end("hi"));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address !== null ? address.port : 0;
    const reply = await new Promise<string>((resolve, reject) => {
      const socket = connect({ host: "127.0.0.1", port }, () => undefined);
      socket.on("data", (data) => resolve(data.toString()));
      socket.on("error", reject);
    });
    await new Promise((resolve) => server.close(resolve));
    expect(reply).toBe("hi");
  });

  it("reads the host from each connect overload", () => {
    expect(connectTarget([{ host: "a.example", port: 1 }])).toMatchObject({ host: "a.example" });
    expect(connectTarget([[{ host: "b.example", port: 2 }, null]])).toMatchObject({
      host: "b.example",
    });
    expect(connectTarget([443, "c.example"])).toMatchObject({ host: "c.example", port: 443 });
    expect(connectTarget(["/tmp/sock"])).toMatchObject({ path: true });
    expect(isLoopback("localhost")).toBe(true);
    expect(isLoopback("[::1]")).toBe(true);
    expect(isLoopback("127.0.0.53")).toBe(true);
    expect(isLoopback("10.0.0.1")).toBe(false);
  });
});
