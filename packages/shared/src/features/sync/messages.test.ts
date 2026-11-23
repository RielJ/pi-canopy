import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  ClientMessageSchema,
  GraphPatchMessageSchema,
  ServerErrorMessageSchema,
  ServerMessageSchema,
  SubscribeMessageSchema,
  SyncTopicSchema,
  ThreadOpsMessageSchema,
  ThreadValueMessageSchema,
  UnsubscribeMessageSchema,
} from "./index";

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
});
