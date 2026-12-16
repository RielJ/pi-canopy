import { describe, expect, it } from "vitest";
import { runsOnPi } from "../tree-engine";

describe("runsOnPi", () => {
  it("is true for a pi node id and false for a Durable thread id or a stray prefix", () => {
    expect(runsOnPi("pt_0b6f1c3e-6f1a-4c8e-9d2b-2f4a5c6d7e8f")).toBe(true);
    expect(runsOnPi("17387")).toBe(false);
    expect(runsOnPi("pt_short")).toBe(false);
    expect(runsOnPi("terminal:1")).toBe(false);
  });
});
