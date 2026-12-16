import { describe, expect, it } from "vitest";
import { BuildQueueDocSchema, type BuildQueueDoc } from "../build-queue";
import { ForkGroupSchema, ForksDocSchema, isSettledLifecycle, type ForkGroup } from "../fork-group";

const group = {
  id: "g1",
  anchorEntryId: "e1",
  branchIds: ["t1", "t2"],
  state: "open",
  createdAt: 1,
} satisfies ForkGroup;

describe("ForkGroupSchema", () => {
  it("parses an open group and a settled one", () => {
    expect(ForkGroupSchema.parse(group)).toEqual(group);
    const settled = { ...group, state: "settled", settledAt: 2 } satisfies ForkGroup;
    expect(ForkGroupSchema.parse(settled)).toEqual(settled);
  });

  it("rejects an unknown state", () => {
    expect(ForkGroupSchema.safeParse({ ...group, state: "closed" }).success).toBe(false);
  });

  it("rejects a missing anchor", () => {
    const { anchorEntryId: _anchor, ...rest } = group;
    expect(ForkGroupSchema.safeParse(rest).success).toBe(false);
  });
});

describe("ForksDocSchema", () => {
  it("parses no groups and one open group among closed ones", () => {
    expect(ForksDocSchema.parse({ groups: [] })).toEqual({ groups: [] });
    const doc = {
      groups: [
        { ...group, id: "g0", state: "cancelled" },
        { ...group, id: "g1", state: "settled", settledAt: 3 },
        group,
      ],
    };
    expect(ForksDocSchema.parse(doc)).toEqual(doc);
  });

  it("rejects two open groups (FR-7)", () => {
    const doc = { groups: [group, { ...group, id: "g2" }] };
    expect(ForksDocSchema.safeParse(doc).success).toBe(false);
  });
});

describe("isSettledLifecycle", () => {
  it("counts completed and dropped only (FR-9)", () => {
    expect(isSettledLifecycle("completed")).toBe(true);
    expect(isSettledLifecycle("dropped")).toBe(true);
    expect(isSettledLifecycle("active")).toBe(false);
    expect(isSettledLifecycle("draft")).toBe(false);
  });
});

describe("BuildQueueDocSchema", () => {
  const queue = {
    items: [
      { threadId: "t1", enqueuedAt: 1, requestId: "r1" },
      { threadId: "t2", enqueuedAt: 2, requestId: "r2" },
    ],
  } satisfies BuildQueueDoc;

  it("parses a queue", () => {
    expect(BuildQueueDocSchema.parse(queue)).toEqual(queue);
    expect(BuildQueueDocSchema.parse({ items: [] })).toEqual({ items: [] });
  });

  it("rejects a thread queued twice", () => {
    const twice = { items: [...queue.items, { threadId: "t1", enqueuedAt: 3, requestId: "r3" }] };
    expect(BuildQueueDocSchema.safeParse(twice).success).toBe(false);
  });

  it("rejects an item without requestId", () => {
    expect(
      BuildQueueDocSchema.safeParse({ items: [{ threadId: "t1", enqueuedAt: 1 }] }).success,
    ).toBe(false);
  });
});
