import { describe, expect, it } from "vitest";
import { isReachableOrigin } from "../reachable";

describe("isReachableOrigin", () => {
  it.each([
    "http://127.0.0.1:7420",
    "http://127.0.1.2:7420",
    "http://127.1:7420",
    "http://localhost:7420",
    "http://LOCALHOST:7420",
    "http://app.localhost:7420",
    "http://[::1]:7420",
    "http://[0:0:0:0:0:0:0:1]:7420",
    "http://[::ffff:127.0.0.1]:7420",
    "http://0.0.0.0:7420",
    "http://[::]:7420",
  ])("is false for %s", (origin) => {
    expect(isReachableOrigin(origin)).toBe(false);
  });

  it.each([
    "https://box.tail.ts.net",
    "http://192.168.1.20:7420",
    "http://100.101.102.103:7420",
    "http://box:7420",
    "http://128.0.0.1:7420",
    "http://localhost.example.com:7420",
    "http://[fd7a:115c:a1e0::1]:7420",
    "http://[::ffff:192.168.1.20]:7420",
  ])("is true for %s", (origin) => {
    expect(isReachableOrigin(origin)).toBe(true);
  });
});
