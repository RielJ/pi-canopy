import { describe, expect, it } from "vitest";
import {
  BackgroundRunBadgeSchema,
  BackgroundRunSchema,
} from "../../background-runs/background-runs";
import {
  TERMINAL_BUILTIN_COMMANDS,
  TerminalCommandSchema,
  TerminalControlSchema,
  TerminalSendRequestSchema,
} from "../terminal-requests";
import { TerminalTabIdSchema, terminalThreadId } from "../terminal-tab";

describe("terminal contract", () => {
  it("accepts any non-empty tab id", () => {
    expect(TerminalTabIdSchema.safeParse("tab-1").success).toBe(true);
    expect(TerminalTabIdSchema.safeParse("").success).toBe(false);
  });

  it("names a harness command source `harness`, not `extension`", () => {
    expect(TerminalCommandSchema.safeParse({ source: "harness", name: "x" }).success).toBe(true);
    expect(TerminalCommandSchema.safeParse({ source: "extension", name: "x" }).success).toBe(false);
  });

  it("names a tab's sync thread `terminal:<tabId>`", () => {
    expect(terminalThreadId("tab-1")).toBe("terminal:tab-1");
  });

  it("has one built-in row per control, each a valid command", () => {
    expect(TERMINAL_BUILTIN_COMMANDS.map((row) => row.control)).toEqual(
      TerminalControlSchema.options,
    );
    for (const row of TERMINAL_BUILTIN_COMMANDS) {
      expect(TerminalCommandSchema.safeParse(row).success).toBe(true);
    }
  });

  it("rejects an empty send", () => {
    expect(TerminalSendRequestSchema.safeParse({ requestId: "r", text: "  " }).success).toBe(false);
    expect(TerminalSendRequestSchema.parse({ requestId: "r", text: "hi" }).mode).toBe("prompt");
  });
});

describe("background runs contract", () => {
  const member = {
    key: "A",
    label: "Planner A",
    model: "m",
    tools: ["read", "grep"],
    status: "running",
    followups: 0,
    tokens: null,
    cost: null,
    startedAt: 1,
    updatedAt: 2,
    hasOutput: false,
  };

  it("takes tools as a list and tokens as null", () => {
    const run = { runId: "r", kind: "plan", task: "t", createdAt: 1, members: [member] };
    expect(BackgroundRunSchema.safeParse(run).success).toBe(true);
    expect(
      BackgroundRunSchema.safeParse({ ...run, members: [{ ...member, tools: "read,grep" }] })
        .success,
    ).toBe(false);
  });

  it("limits the kind to the known values plus other", () => {
    const badge = { runId: "r", finished: 1, total: 2 };
    expect(BackgroundRunBadgeSchema.safeParse({ ...badge, kind: "other" }).success).toBe(true);
    expect(BackgroundRunBadgeSchema.safeParse({ ...badge, kind: "custom" }).success).toBe(false);
  });
});
