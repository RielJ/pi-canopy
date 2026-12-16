import { describe, expect, it } from "vitest";
import { CAPABILITIES, type Capabilities } from "../../harness";
import { ChatRowSchema } from "../chat-list";
import { ThreadHeaderSchema } from "../thread-header";

const capabilities = Object.fromEntries(CAPABILITIES.map((c) => [c, { on: true }])) as Capabilities;

const summary = {
  id: "t1",
  shortId: "t1",
  rootId: "t1",
  parentId: null,
  kind: "head",
  title: "Hello",
  mode: "discuss",
  lifecycle: "active",
  status: { kind: "done" },
  archived: false,
  lastActivityAt: 1,
  tags: ["ui"],
};

const header = {
  ...summary,
  tree: { harness: "pi", archived: false, capabilities },
  suggestedTags: [],
  pulledFrom: [],
  dependsOn: [],
};

describe("ThreadSummary family", () => {
  it("ThreadHeader extends the shared summary with the tree's harness", () => {
    const tree = ThreadHeaderSchema.parse(header).tree;
    expect(tree.archived ? undefined : tree.harness).toBe("pi");
  });

  it("ThreadHeader accepts an archived tree with no harness", () => {
    const archived = { ...header, archived: true, tree: { archived: true } };
    expect(ThreadHeaderSchema.safeParse(archived).success).toBe(true);
  });

  it("ThreadHeader rejects a durable harness on a live tree", () => {
    const bad = { ...header, tree: { harness: "durable", archived: false, capabilities } };
    expect(ThreadHeaderSchema.safeParse(bad).success).toBe(false);
  });

  it("ChatRow parses with the same base plus a harness", () => {
    const row = ChatRowSchema.parse({ ...summary, harness: "pi", messageCount: 3 });
    expect(row.messageCount).toBe(3);
  });

  it("rejects a summary with a bad status or tag", () => {
    expect(
      ChatRowSchema.safeParse({ ...summary, harness: "pi", messageCount: 0, status: { kind: "x" } })
        .success,
    ).toBe(false);
    expect(
      ChatRowSchema.safeParse({ ...summary, harness: "pi", messageCount: 0, tags: ["Bad Tag"] })
        .success,
    ).toBe(false);
  });
});
