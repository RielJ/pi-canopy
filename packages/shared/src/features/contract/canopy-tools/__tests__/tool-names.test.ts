import { describe, expect, it } from "vitest";
import { FileTaskResultSchema, FILE_TASK_TOOL_NAME } from "../file-task";
import { FINISH_TOOL_NAME } from "../finish";
import {
  ASK_TOOL_NAME,
  AskArgsSchema,
  OpenAskViewSchema,
  REPLY_TOOL_NAME,
  ReplyArgsSchema,
  SEND_TOOL_NAME,
  SendArgsSchema,
} from "../messaging";
import {
  PROPOSE_THREADS_TOOL_NAME,
  SPLIT_REQUEST_TOOL_NAME,
  splitDetail,
  splitDetailParts,
} from "../threads-tools";
import { TODO_WRITE_TOOL_NAME, TodoWriteArgsSchema } from "../todo";

describe("tool names", () => {
  it("match the names the server registers", () => {
    expect([
      FILE_TASK_TOOL_NAME,
      FINISH_TOOL_NAME,
      ASK_TOOL_NAME,
      REPLY_TOOL_NAME,
      SEND_TOOL_NAME,
      PROPOSE_THREADS_TOOL_NAME,
      SPLIT_REQUEST_TOOL_NAME,
      TODO_WRITE_TOOL_NAME,
    ]).toEqual([
      "file_task",
      "finish",
      "ask",
      "reply",
      "send",
      "propose_threads",
      "split_request",
      "todo_write",
    ]);
  });
});

describe("FileTaskResultSchema", () => {
  const ref = {
    id: "t1",
    slug: "fix-it",
    title: "Fix it",
    kind: "bug",
    state: "ready",
    unblocks: 0,
  };

  it("parses a filed task and a duplicate, and refuses an empty duplicate", () => {
    expect(FileTaskResultSchema.safeParse({ outcome: "filed", task: ref }).success).toBe(true);
    expect(FileTaskResultSchema.safeParse({ outcome: "duplicate", matches: [ref] }).success).toBe(
      true,
    );
    expect(FileTaskResultSchema.safeParse({ outcome: "duplicate", matches: [] }).success).toBe(
      false,
    );
  });
});

describe("messaging args", () => {
  it("parses an ask to a node and to a file's owner", () => {
    const base = { kind: "code", question: "How does it work?" };
    expect(AskArgsSchema.safeParse({ ...base, to: "parent" }).success).toBe(true);
    expect(AskArgsSchema.safeParse({ ...base, to: { ownerOf: "src/a.ts" } }).success).toBe(true);
    expect(AskArgsSchema.safeParse({ ...base, to: "" }).success).toBe(false);
  });

  it("refuses unknown fields and empty text", () => {
    expect(ReplyArgsSchema.safeParse({ askId: "t:c", answer: "Yes" }).success).toBe(true);
    expect(ReplyArgsSchema.safeParse({ askId: "t:c", answer: " " }).success).toBe(false);
    expect(SendArgsSchema.safeParse({ to: "you", text: "Hi", extra: 1 }).success).toBe(false);
  });

  it("parses an open ask view", () => {
    const view = { askId: "t:c", question: "Q?", kind: "brief", toId: "t2", toTitle: "Parent" };
    expect(OpenAskViewSchema.parse(view)).toEqual(view);
  });
});

describe("splitDetail", () => {
  it("round-trips: the first part stays, the others get new drivers", () => {
    const detail = splitDetail([{ title: "A" }, { title: "B" }]);
    expect(splitDetailParts(detail)).toEqual([
      { title: "A", stays: true },
      { title: "B", stays: false },
    ]);
  });
});

describe("TodoWriteArgsSchema", () => {
  it("allows one in_progress item at most", () => {
    const item = (status: string) => ({ content: "x", status });
    expect(
      TodoWriteArgsSchema.safeParse({ items: [item("in_progress"), item("done")] }).success,
    ).toBe(true);
    expect(
      TodoWriteArgsSchema.safeParse({ items: [item("in_progress"), item("in_progress")] }).success,
    ).toBe(false);
  });
});
