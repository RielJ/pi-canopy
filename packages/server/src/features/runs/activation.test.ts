import { describe, expect, it } from "vitest";
import { fakeProjection, fakeThread } from "@/features/threads/views/testing";
import { sendBlocker } from "./activation";

describe("sendBlocker in a waiting tree (multi-tree Grow FR-W4)", () => {
  const root = fakeThread("1", {
    kind: "head",
    title: "Billing",
    rootId: "1",
    lifecycle: "draft",
    waitsOn: ["5"],
  });
  const blocker = fakeThread("5", { kind: "head", title: "Auth", rootId: "5" });
  const projection = fakeProjection([root, blocker]);

  it("holds a draft and names the tree it waits for", () => {
    expect(sendBlocker(projection, root, false)).toEqual({
      kind: "waiting_on_sibling",
      message: 'The tree "Billing" waits for "Auth" to merge.',
    });
  });

  it("lets Start anyway through", () => {
    expect(sendBlocker(projection, root, true)).toBeNull();
  });
});
