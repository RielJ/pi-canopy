import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  appOrigin,
  loadNetworkConfig,
  localOrigin,
  networkConfigFor,
  ServerConfigError,
} from "../config";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-config-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function loadWith(config: unknown) {
  const configJson = join(dir, "config.json");
  await writeFile(configJson, JSON.stringify(config));
  return loadNetworkConfig({ paths: { configJson }, env: {} });
}

describe("network config without publicUrl", () => {
  it("serves the loopback names and bind on http, and opens the app at http://<bind>:<port>", async () => {
    const network = await loadWith({ port: 7420 });
    expect(network).toEqual({
      bind: "127.0.0.1",
      port: 7420,
      allowedHosts: ["127.0.0.1", "localhost"],
      trustedOrigins: ["http://127.0.0.1:7420", "http://localhost:7420"],
      publicOrigin: null,
      tailscaleSignIn: { kind: "off" },
      devCookies: false,
    });
    expect(appOrigin({ network })).toBe("http://127.0.0.1:7420");
    expect(appOrigin({ network, port: 50_123 })).toBe("http://127.0.0.1:50123");
  });

  it("reads previewPorts, and refuses a range that ends before it starts", async () => {
    const network = await loadWith({ previewPorts: { from: 7500, to: 7504 } });
    expect(network.previewPorts).toEqual({ from: 7500, to: 7504 });
    await expect(loadWith({ previewPorts: { from: 7504, to: 7500 } })).rejects.toBeInstanceOf(
      ServerConfigError,
    );
  });

  it("keeps extra hosts and origins as before", () => {
    const network = networkConfigFor({
      bind: "100.64.0.1",
      port: 7420,
      allowedHosts: ["box.tail.ts.net"],
      trustedOrigins: ["http://127.0.0.1:5173"],
    });
    expect(network.allowedHosts).toEqual([
      "127.0.0.1",
      "localhost",
      "100.64.0.1",
      "box.tail.ts.net",
    ]);
    expect(network.trustedOrigins).toEqual([
      "http://127.0.0.1:7420",
      "http://localhost:7420",
      "http://100.64.0.1:7420",
      "http://box.tail.ts.net:7420",
      "http://127.0.0.1:5173",
    ]);
    expect(network.publicOrigin).toBeNull();
  });
});

describe("network config with publicUrl", () => {
  it("adds the https origin and its host, keeps binding loopback, and opens the app there", async () => {
    const network = await loadWith({ port: 7420, publicUrl: "https://box.tail.ts.net/" });
    expect(network).toEqual({
      bind: "127.0.0.1",
      port: 7420,
      allowedHosts: ["127.0.0.1", "localhost", "box.tail.ts.net"],
      trustedOrigins: ["http://127.0.0.1:7420", "http://localhost:7420", "https://box.tail.ts.net"],
      publicOrigin: "https://box.tail.ts.net",
      tailscaleSignIn: { kind: "off" },
      devCookies: false,
    });
    // The listening port does not move the public origin: the proxy owns it.
    expect(appOrigin({ network, port: 50_123 })).toBe("https://box.tail.ts.net");
  });

  it("keeps a non-default port in the origin", () => {
    const network = networkConfigFor({ port: 7420, publicUrl: "https://box.tail.ts.net:8443" });
    expect(network.publicOrigin).toBe("https://box.tail.ts.net:8443");
    expect(network.trustedOrigins).toContain("https://box.tail.ts.net:8443");
    expect(network.allowedHosts).toContain("box.tail.ts.net");
  });

  it.each([
    ["a path", "https://box.tail.ts.net/canopy"],
    ["a query", "https://box.tail.ts.net/?a=1"],
    ["a fragment", "https://box.tail.ts.net/#x"],
    ["credentials", "https://me:pw@box.tail.ts.net"],
    ["another scheme", "ftp://box.tail.ts.net"],
    ["no scheme", "box.tail.ts.net"],
  ])("rejects a URL with %s", async (_what, publicUrl) => {
    await expect(loadWith({ publicUrl })).rejects.toBeInstanceOf(ServerConfigError);
    expect(() => networkConfigFor({ publicUrl })).toThrow(ServerConfigError);
  });

  it("names the file and the key in the error", async () => {
    await expect(loadWith({ publicUrl: "https://box.tail.ts.net/canopy" })).rejects.toThrow(
      /config\.json has an invalid publicUrl/,
    );
  });
});

describe("tailscaleSignIn", () => {
  it("true allows this machine's Tailscale login at publicUrl's host", async () => {
    const network = await loadWith({ publicUrl: "https://Box.tail.ts.net", tailscaleSignIn: true });
    expect(network.tailscaleSignIn).toEqual({
      kind: "on",
      host: "box.tail.ts.net",
      allowed: { kind: "this-machine-login" },
    });
  });

  it("keeps a non-default port in the host and lowercases the logins", async () => {
    const network = await loadWith({
      publicUrl: "https://box.tail.ts.net:8443",
      tailscaleSignIn: { logins: ["Me@Example.com"] },
    });
    expect(network.tailscaleSignIn).toEqual({
      kind: "on",
      host: "box.tail.ts.net:8443",
      allowed: { kind: "logins", logins: ["me@example.com"] },
    });
  });

  it("is refused without publicUrl", async () => {
    await expect(loadWith({ tailscaleSignIn: true })).rejects.toThrow(/needs publicUrl/);
  });

  it("is refused when the server binds beyond loopback, where anyone could forge the login", async () => {
    await expect(
      loadWith({ bind: "0.0.0.0", publicUrl: "https://box.tail.ts.net", tailscaleSignIn: true }),
    ).rejects.toThrow(/needs bind 127\.0\.0\.1/);
  });

  it.each([[{ logins: [] }], [{ logins: ["a@b.c"], extra: 1 }], ["yes"]])(
    "rejects %j",
    async (tailscaleSignIn) => {
      await expect(
        loadWith({ publicUrl: "https://box.tail.ts.net", tailscaleSignIn }),
      ).rejects.toThrow(/tailscaleSignIn/);
    },
  );
});

describe("localOrigin", () => {
  it("is http://<bind>:<port>, even behind a publicUrl", () => {
    const network = networkConfigFor({ port: 7555, publicUrl: "https://box.tail.ts.net" });
    expect(localOrigin({ network })).toBe("http://127.0.0.1:7555");
    expect(localOrigin({ network, port: 50_123 })).toBe("http://127.0.0.1:50123");
  });

  it("keeps a specific bind and maps the 0.0.0.0 wildcard to loopback", () => {
    expect(localOrigin({ network: networkConfigFor({ bind: "100.64.0.1", port: 7555 }) })).toBe(
      "http://100.64.0.1:7555",
    );
    expect(localOrigin({ network: networkConfigFor({ bind: "0.0.0.0", port: 7555 }) })).toBe(
      "http://127.0.0.1:7555",
    );
  });
});
