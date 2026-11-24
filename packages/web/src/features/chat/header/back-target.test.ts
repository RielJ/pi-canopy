import { graphNode } from "@/mocks/graph-mock";
import { describe, expect, it } from "vitest";
import { backTarget, CHATS_BACK } from "./back-target";

const root = graphNode("root", { rootId: "root", title: "HTML as typed Std data" });
const mid = graphNode("mid", { rootId: "root", parentId: "root", title: "Elements" });
const leaf = graphNode("leaf", { rootId: "root", parentId: "mid", title: "Composing class" });

describe("backTarget", () => {
  it("goes to the parent thread of a side quest", () => {
    expect(backTarget([root, mid, leaf], undefined)).toEqual({
      kind: "thread",
      rootId: "root",
      threadId: "mid",
      label: "Back to Elements",
    });
  });

  it("goes to Chats from a root chat", () => {
    expect(backTarget([root], undefined)).toEqual({ kind: "list", ...CHATS_BACK });
    expect(backTarget([], undefined)).toEqual({ kind: "list", ...CHATS_BACK });
  });

  it("goes to the list the chat was opened from when it has no parent", () => {
    const improve = { to: "/p/$projectId/improve", label: "Back to Improve" } as const;
    expect(backTarget([root], improve)).toEqual({ kind: "list", ...improve });
  });
});
