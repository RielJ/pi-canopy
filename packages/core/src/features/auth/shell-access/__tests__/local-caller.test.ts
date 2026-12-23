import { describe, expect, it } from "vitest";
import { isLocalCaller } from "../local-caller";

const HOST = { host: "127.0.0.1:7420" };

function local(remoteAddress: string | undefined, headers: Record<string, string>): boolean {
  return isLocalCaller({ remoteAddress, headers: new Headers(headers) });
}

describe("isLocalCaller", () => {
  it.each([
    ["127.0.0.1", HOST],
    ["::1", { host: "[::1]:7420" }],
    ["::ffff:127.0.0.1", { host: "localhost:7420", origin: "http://localhost:7420" }],
  ])("accepts this machine at %s", (address, headers) => {
    expect(local(address, headers)).toBe(true);
  });

  it.each<[string, string | undefined, Record<string, string>]>([
    ["another machine", "192.168.1.20", HOST],
    ["an unknown peer", undefined, HOST],
    ["Tailscale Serve", "127.0.0.1", { host: "box.tail.ts.net", "x-forwarded-for": "100.64.0.2" }],
    ["a forged Host through a proxy", "127.0.0.1", { ...HOST, "x-forwarded-for": "100.64.0.2" }],
    ["a public Host with no proxy header", "127.0.0.1", { host: "canopy.example.com" }],
    ["a proxy that rewrites Host", "127.0.0.1", { ...HOST, origin: "https://canopy.example.com" }],
    ["an opaque origin", "127.0.0.1", { ...HOST, origin: "null" }],
    ["no Host", "127.0.0.1", {}],
  ])("refuses %s", (_name, address, headers) => {
    expect(local(address, headers)).toBe(false);
  });
});
