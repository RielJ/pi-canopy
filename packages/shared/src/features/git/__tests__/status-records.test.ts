import { describe, expect, it } from "vitest";
import { changedPaths, parseStatus } from "../status-records";

describe("parseStatus", () => {
  it("reads v2 records, skipping a rename's original path", () => {
    const stdout = [
      "1 .M N... 100644 100644 100644 aaa aaa src/a b.ts",
      "2 R. N... 100644 100644 100644 aaa aaa R100 new.ts",
      "old.ts",
      "? other/x",
    ].join("\0");
    expect([...parseStatus(stdout).keys()]).toEqual(["src/a b.ts", "new.ts", "other/x"]);
  });
});

describe("changedPaths", () => {
  it("lists new records and changed ones, not unchanged or gone ones", () => {
    const before = new Map([
      ["a.ts", "1 .M a.ts"],
      ["b.ts", "1 .M b.ts"],
      ["gone.ts", "? gone.ts"],
    ]);
    const after = new Map([
      ["a.ts", "1 .M a.ts"],
      ["b.ts", "1 MM b.ts"],
      ["new.ts", "? new.ts"],
    ]);
    expect(changedPaths(before, after)).toEqual(["b.ts", "new.ts"]);
  });
});
