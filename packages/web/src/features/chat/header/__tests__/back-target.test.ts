import { graphNode } from "@/mocks/graph-mock";
import { describe, expect, it } from "vitest";
import { backTarget, SESSIONS_BACK } from "../back-target";

const root = graphNode("root", { rootId: "root", title: "HTML as typed Std data" });
const mid = graphNode("mid", { rootId: "root", parentId: "root", title: "Elements" });
const leaf = graphNode("leaf", { rootId: "root", parentId: "mid", title: "Composing class" });

describe("backTarget", () => {
  it("goes to the parent thread of a side quest", () => {
    expect(backTarget([root, mid, leaf])).toEqual({
      kind: "thread",
      rootId: "root",
      threadId: "mid",
      label: "Back to Elements",
    });
  });

  it("goes to Chats from a root chat", () => {
    expect(backTarget([root])).toEqual({ kind: "list", ...SESSIONS_BACK });
    expect(backTarget([])).toEqual({ kind: "list", ...SESSIONS_BACK });
  });
});
