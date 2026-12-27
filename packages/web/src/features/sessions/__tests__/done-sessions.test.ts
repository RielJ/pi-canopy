import type { ChatRow } from "@pi-canopy/shared/threads/chat-list";
import { type Shell, ShellSchema } from "@pi-canopy/shared/shells/shell";
import { describe, expect, it } from "vitest";
import { doneSessionIds } from "../done-sessions";

const agent = (overrides: Partial<ChatRow> = {}): ChatRow => ({
  id: "agent",
  shortId: "1",
  rootId: "web",
  harness: "pi",
  title: "agent",
  parentId: "web",
  kind: "fork",
  mode: "build",
  lifecycle: "completed",
  archived: false,
  messageCount: 0,
  status: { kind: "done" },
  tags: [],
  lastActivityAt: 0,
  ...overrides,
});

const shell = (state: Shell["state"]): Shell =>
  ShellSchema.parse({
    id: "shell",
    projectId: "p",
    threadId: "agent",
    title: null,
    program: "zsh",
    folder: "/repo",
    state,
    endsWith: [],
    attachCommand: "tmux",
  });

const isDone = ({
  mergeState = "merged",
  thread = agent(),
  shells = [],
}: {
  mergeState?: "none" | "merged" | "conflict";
  thread?: ChatRow;
  shells?: readonly Shell[];
}) =>
  doneSessionIds({
    trees: [{ id: "web", feature: { mergeState } }],
    threads: [thread],
    shells,
  }).has("web");

describe("doneSessionIds", () => {
  it("counts a merged session whose agents are quiet", () => {
    expect(isDone({})).toBe(true);
    expect(isDone({ shells: [shell({ kind: "idle" })] })).toBe(true);
  });

  it("leaves out a session that is not merged, or that has none of its own work", () => {
    expect(isDone({ mergeState: "none" })).toBe(false);
    expect(isDone({ mergeState: "conflict" })).toBe(false);
    expect(doneSessionIds({ trees: [{ id: "web" }], threads: [], shells: [] }).size).toBe(0);
  });

  it("keeps a merged session active while something in it runs or waits for the user", () => {
    expect(isDone({ thread: agent({ status: { kind: "building" } }) })).toBe(false);
    expect(isDone({ thread: agent({ sleep: "waking" }) })).toBe(false);
    expect(isDone({ thread: agent({ status: { kind: "needs_you", cause: "ask_user" } }) })).toBe(
      false,
    );
    expect(isDone({ shells: [shell({ kind: "running", command: "just ci" })] })).toBe(false);
  });
});
