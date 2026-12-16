import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  CreateTerminalTabRequestSchema,
  TerminalCommandsResponseSchema,
  TerminalHistoryResponseSchema,
  TerminalSendRequestSchema,
  TerminalTabIdSchema,
  TerminalTabSchema,
  TERMINAL_TEXT_MAX,
  tabIdOfThread,
  terminalThreadId,
} from "../terminal-api";

const tabId = `tt_${randomUUID()}`;

describe("TerminalTabIdSchema", () => {
  it("accepts tt_ plus a randomUUID and nothing else", () => {
    expect(TerminalTabIdSchema.safeParse(tabId).success).toBe(true);
    expect(TerminalTabIdSchema.safeParse(randomUUID()).success).toBe(false);
    expect(TerminalTabIdSchema.safeParse("tt_../../etc").success).toBe(false);
  });

  it("round-trips through the terminal: thread id and rejects other ids", () => {
    expect(tabIdOfThread(terminalThreadId(tabId))).toBe(tabId);
    expect(tabIdOfThread(tabId)).toBeUndefined();
    expect(tabIdOfThread("terminal:tt_nope")).toBeUndefined();
    expect(tabIdOfThread("0190a1b2-0000-7000-8000-000000000000")).toBeUndefined();
  });
});

describe("TerminalTabSchema", () => {
  const tab = {
    id: tabId,
    projectId: "p1",
    cwd: "/repo",
    title: "New tab",
    status: "idle",
    model: { provider: "anthropic", id: "claude-opus-5-5" },
    thinking: "high",
    createdAt: 1,
    lastActiveAt: 2,
  };

  it("accepts a fresh tab and a read-only one", () => {
    expect(TerminalTabSchema.parse(tab)).toEqual(tab);
    const locked = {
      ...tab,
      sessionFile: "/s/a.jsonl",
      readOnly: { holder: { by: "pi", pid: 99 } },
    };
    expect(TerminalTabSchema.safeParse(locked).success).toBe(true);
  });

  it("refuses an unknown status", () => {
    expect(TerminalTabSchema.safeParse({ ...tab, status: "parked" }).success).toBe(false);
  });
});

describe("CreateTerminalTabRequestSchema", () => {
  it("defaults to a new session that is not a fork", () => {
    expect(CreateTerminalTabRequestSchema.parse({ requestId: "r1" })).toEqual({
      requestId: "r1",
      fork: false,
    });
  });
});

describe("TerminalSendRequestSchema", () => {
  it("defaults to a prompt with no images", () => {
    expect(TerminalSendRequestSchema.parse({ requestId: "r1", text: "/skill:tdd go" })).toEqual({
      requestId: "r1",
      mode: "prompt",
      text: "/skill:tdd go",
      images: [],
    });
  });

  it("refuses a blank message, a missing requestId and an oversized text", () => {
    const bad = [
      { requestId: "r1", text: "   " },
      { text: "hi" },
      { requestId: "r1", text: "x".repeat(TERMINAL_TEXT_MAX + 1) },
      { requestId: "r1", text: "hi", mode: "interrupt" },
    ];
    for (const send of bad) expect(TerminalSendRequestSchema.safeParse(send).success).toBe(false);
  });
});

describe("TerminalCommandsResponseSchema", () => {
  it("requires a control on built-ins only", () => {
    const ok = {
      commands: [
        { source: "skill", name: "skill:tdd", description: "Fix a bug test-first" },
        { source: "builtin", name: "model", control: "model" },
      ],
    };
    expect(TerminalCommandsResponseSchema.safeParse(ok).success).toBe(true);
    const noControl = { commands: [{ source: "builtin", name: "compact" }] };
    expect(TerminalCommandsResponseSchema.safeParse(noControl).success).toBe(false);
  });
});

describe("TerminalHistoryResponseSchema", () => {
  it("accepts a locked entry that is open in a tab", () => {
    const history = {
      entries: [
        {
          file: "/s/a.jsonl",
          firstMessage: "hi",
          messageCount: 4,
          modifiedAt: "2026-12-15T10:00:00.000Z",
          busy: { by: "canopy" },
          openTabId: tabId,
        },
      ],
    };
    expect(TerminalHistoryResponseSchema.parse(history)).toEqual(history);
  });
});
