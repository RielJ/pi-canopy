import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  ClientMessageSchema,
  GraphPatchMessageSchema,
  NextRowsMessageSchema,
  ServerErrorMessageSchema,
  ServerMessageSchema,
  SubscribeMessageSchema,
  SyncTopicSchema,
  ThreadForksMessageSchema,
  ThreadOpsMessageSchema,
  ThreadPlansMessageSchema,
  ThreadValueMessageSchema,
  UnsubscribeMessageSchema,
} from "../messages";

const node = {
  id: "t1",
  rootId: "r1",
  parentId: null,
  forkGroupId: null,
  kind: "head",
  label: "HEAD",
  title: "Root",
  mode: "discuss",
  lifecycle: "active",
  archived: false,
  archivedInTree: false,
  status: { kind: "idle" },
  modelShortName: "opus",
  unblocks: 0,
  lastActivityAt: 1,
};

const cases: { name: string; schema: z.ZodType; valid: unknown; invalid: unknown }[] = [
  {
    name: "topic",
    schema: SyncTopicSchema,
    valid: { topic: "thread", id: "t1", from: "e1" },
    invalid: { topic: "thread" },
  },
  {
    name: "subscribe",
    schema: SubscribeMessageSchema,
    valid: { type: "subscribe", subscription: { topic: "graph" } },
    invalid: { type: "subscribe", subscription: { topic: "chat" } },
  },
  {
    name: "unsubscribe",
    schema: UnsubscribeMessageSchema,
    valid: { type: "unsubscribe", subscription: { topic: "graph", rootId: "r1" } },
    invalid: { type: "unsubscribe" },
  },
  {
    name: "graph.patch",
    schema: GraphPatchMessageSchema,
    valid: {
      type: "graph.patch",
      reset: true,
      upsertNodes: [node],
      removeNodeIds: [],
      upsertEdges: [{ id: "e", kind: "parent", source: "r1", target: "t1" }],
      removeEdgeIds: [],
    },
    invalid: {
      type: "graph.patch",
      reset: false,
      upsertNodes: [{ ...node, status: { kind: "bogus" } }],
      removeNodeIds: [],
      upsertEdges: [],
      removeEdgeIds: [],
    },
  },
  {
    name: "thread.value",
    schema: ThreadValueMessageSchema,
    valid: { type: "thread.value", id: "t1", value: { entries: [] } },
    invalid: { type: "thread.value", value: {} },
  },
  {
    name: "thread.ops",
    schema: ThreadOpsMessageSchema,
    valid: { type: "thread.ops", id: "t1", ops: [{ op: "splice" }] },
    invalid: { type: "thread.ops", id: "" },
  },
  {
    name: "thread.forks",
    schema: ThreadForksMessageSchema,
    valid: {
      type: "thread.forks",
      id: "t1",
      groups: [
        {
          id: "g1",
          anchorEntryId: "e1",
          state: "open",
          settled: 1,
          total: 2,
          branches: [
            {
              id: "b1",
              title: "A",
              kind: "fork",
              status: { kind: "done" },
              canComplete: false,
              canReopen: true,
              pulled: false,
              waitsOn: [],
            },
            {
              id: "b2",
              title: "B",
              kind: "side_quest",
              status: { kind: "discussing" },
              canComplete: true,
              canReopen: false,
              pulled: false,
              waitsOn: [],
            },
          ],
        },
      ],
    },
    invalid: { type: "thread.forks", id: "t1" },
  },
  {
    name: "thread.plans",
    schema: ThreadPlansMessageSchema,
    valid: {
      type: "thread.plans",
      id: "t1",
      plans: [
        {
          id: "p1",
          threadId: "t1",
          toolCallId: "call-1",
          createdAt: 1,
          updatedAt: 1,
          state: "discarded",
          branches: [
            { key: "b1", title: "A", brief: "Do A", mode: "build", dependsOn: [], tags: [] },
          ],
        },
      ],
    },
    invalid: { type: "thread.plans", id: "t1" },
  },
  {
    name: "next.rows",
    schema: NextRowsMessageSchema,
    valid: {
      type: "next.rows",
      rows: [
        {
          group: "failed",
          threadId: "t1",
          shortId: "t1ab",
          rootId: "r1",
          title: "Root",
          lastActivityAt: 1,
          meta: "provider error",
        },
      ],
    },
    invalid: { type: "next.rows", rows: [{ group: "blocked" }] },
  },
  {
    name: "error",
    schema: ServerErrorMessageSchema,
    valid: { type: "error", code: "not_found", message: "no thread t9" },
    invalid: { type: "error", code: "teapot", message: "x" },
  },
];

describe("sync schemas", () => {
  it.each(cases)("$name accepts a valid sample", ({ schema, valid }) => {
    expect(schema.safeParse(valid).success).toBe(true);
  });

  it.each(cases)("$name rejects an invalid sample", ({ schema, invalid }) => {
    expect(schema.safeParse(invalid).success).toBe(false);
  });

  it("routes client and server unions by type", () => {
    expect(ClientMessageSchema.safeParse({ type: "auth", token: "t" }).success).toBe(false);
    expect(ClientMessageSchema.safeParse({ type: "thread.ops", id: "t1", ops: [] }).success).toBe(
      false,
    );
    expect(ServerMessageSchema.parse({ type: "thread.ops", id: "t1", ops: [] }).type).toBe(
      "thread.ops",
    );
    expect(ServerMessageSchema.safeParse({ type: "auth", token: "t" }).success).toBe(false);
  });

  it("routes thread.plans and next.rows through ServerMessageSchema", () => {
    for (const name of ["thread.plans", "next.rows"]) {
      const sample = cases.find((c) => c.name === name);
      expect(ServerMessageSchema.parse(sample?.valid).type).toBe(name);
    }
    expect(ServerMessageSchema.parse({ type: "next.rows", rows: [] })).toEqual({
      type: "next.rows",
      rows: [],
    });
  });

  it("routes thread.forks through ServerMessageSchema and requires groups", () => {
    const forks = cases.find((c) => c.name === "thread.forks");
    expect(ServerMessageSchema.parse(forks?.valid).type).toBe("thread.forks");
    expect(ServerMessageSchema.parse({ type: "thread.forks", id: "t1", groups: [] })).toEqual({
      type: "thread.forks",
      id: "t1",
      groups: [],
    });
    expect(ServerMessageSchema.safeParse({ type: "thread.forks", id: "t1" }).success).toBe(false);
  });
});
