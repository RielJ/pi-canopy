import { createServer, type Server } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { assertPortFree, PortUnavailableError, portUnavailable } from "../port-check";

const CONFIG_JSON = "/home/me/.config/pi-canopy/config.json";

let held: Server | undefined;

afterEach(async () => {
  await new Promise<void>((resolve) =>
    held === undefined ? resolve() : held.close(() => resolve()),
  );
  held = undefined;
});

/** Listen on a free loopback port and return it, the way another program would hold it. */
async function holdPort(): Promise<number> {
  const server = createServer();
  held = server;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return address.port;
}

describe("assertPortFree", () => {
  it("rejects a port another program holds, naming the port and both ways to change it", async () => {
    const port = await holdPort();
    const check = assertPortFree({ bind: "127.0.0.1", port, configJson: CONFIG_JSON });
    await expect(check).rejects.toBeInstanceOf(PortUnavailableError);
    const message = await check.catch((error: unknown) => String(error));
    expect(message).toContain(`Port ${port} on 127.0.0.1 is already in use`);
    expect(message).toContain(`lsof -nP -iTCP:${port} -sTCP:LISTEN`);
    expect(message).toContain(`PI_CANOPY_PORT=${port + 1}`);
    expect(message).toContain(CONFIG_JSON);
  });

  it("resolves for a free port and leaves it free", async () => {
    const port = await holdPort();
    await new Promise<void>((resolve) => held?.close(() => resolve()));
    held = undefined;
    await expect(
      assertPortFree({ bind: "127.0.0.1", port, configJson: CONFIG_JSON }),
    ).resolves.toBeUndefined();
    // The probe closed its socket, so the real listen can take the port.
    held = createServer();
    await new Promise<void>((resolve) => held?.listen(port, "127.0.0.1", resolve));
    expect(held.listening).toBe(true);
  });

  it("skips port 0, which the OS picks at listen time", async () => {
    await expect(
      assertPortFree({ bind: "127.0.0.1", port: 0, configJson: CONFIG_JSON }),
    ).resolves.toBeUndefined();
  });
});

describe("portUnavailable", () => {
  const where = { bind: "0.0.0.0", port: 80, configJson: CONFIG_JSON };

  it("explains EACCES as a privileged port", () => {
    const error = Object.assign(new Error("listen EACCES"), { code: "EACCES" });
    expect(portUnavailable(error, where)?.message).toContain("needs extra permissions");
  });

  it("leaves other errors alone", () => {
    expect(portUnavailable(new Error("boom"), where)).toBeNull();
    expect(portUnavailable("EADDRINUSE", where)).toBeNull();
  });
});
