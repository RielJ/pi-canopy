import { describe, expect, it } from "vitest";
import { callerOf, SUBAGENT_FILE_LIMIT, scopeVerdict } from "./vitest-scope-guard";

describe("callerOf", () => {
  it("is the coordinator when PI_TEST_RUNNER is set, even inside a subagent", () => {
    expect(callerOf({ PI_TEST_RUNNER: "1", PI_SUBAGENT_DEPTH: "1" })).toBe("coordinator");
  });

  it("is a subagent when PI_SUBAGENT_DEPTH is above 0", () => {
    expect(callerOf({ PI_SUBAGENT_DEPTH: "1" })).toBe("subagent");
    expect(callerOf({ PI_SUBAGENT_DEPTH: "2" })).toBe("subagent");
  });

  it("is a build thread when pi-canopy sets PI_CANOPY_BUILD, even inside a subagent", () => {
    expect(callerOf({ PI_CANOPY_BUILD: "1" })).toBe("build");
    expect(callerOf({ PI_CANOPY_BUILD: "1", PI_SUBAGENT_DEPTH: "1" })).toBe("build");
    expect(callerOf({ PI_CANOPY_BUILD: "1", PI_TEST_RUNNER: "1" })).toBe("coordinator");
  });

  it("is a person when neither is set, or the depth is 0 or garbage", () => {
    expect(callerOf({})).toBe("person");
    expect(callerOf({ PI_SUBAGENT_DEPTH: "0" })).toBe("person");
    expect(callerOf({ PI_SUBAGENT_DEPTH: "x" })).toBe("person");
  });
});

describe("scopeVerdict", () => {
  const over = SUBAGENT_FILE_LIMIT + 1;

  it("lets a subagent run up to the limit", () => {
    expect(scopeVerdict({ caller: "subagent", files: 1 })).toEqual({ kind: "run" });
    expect(scopeVerdict({ caller: "subagent", files: SUBAGENT_FILE_LIMIT })).toEqual({
      kind: "run",
    });
  });

  it("blocks a subagent above the limit and names the scoped commands and request_test", () => {
    const verdict = scopeVerdict({ caller: "subagent", files: over });
    expect(verdict.kind).toBe("block");
    if (verdict.kind !== "block") return;
    expect(verdict.message).toContain(`${over} test files`);
    expect(verdict.message).toContain("pnpm exec vitest run <");
    expect(verdict.message).toContain("vitest related --run");
    expect(verdict.message).toContain('request_test({"test": "just ci"})');
  });

  it("blocks a build thread above the limit, without request_test, which it doesn't have", () => {
    expect(scopeVerdict({ caller: "build", files: SUBAGENT_FILE_LIMIT })).toEqual({ kind: "run" });
    const verdict = scopeVerdict({ caller: "build", files: over });
    expect(verdict.kind).toBe("block");
    if (verdict.kind !== "block") return;
    expect(verdict.message).toContain("a pi-canopy build thread may run at most");
    expect(verdict.message).toContain("vitest related --run");
    expect(verdict.message).not.toContain("request_test");
  });

  it("never blocks the coordinator, and says nothing", () => {
    expect(scopeVerdict({ caller: "coordinator", files: 2_000 })).toEqual({ kind: "run" });
  });

  it("lets a person run the full suite, with a one-line note", () => {
    const verdict = scopeVerdict({ caller: "person", files: over });
    expect(verdict.kind).toBe("note");
    if (verdict.kind !== "note") return;
    expect(verdict.message.split("\n")).toHaveLength(1);
    expect(scopeVerdict({ caller: "person", files: 3 })).toEqual({ kind: "run" });
  });
});
