import { describe, expect, it } from "vitest";
import { dropClosed, KEPT_CHATS, keepThread } from "../kept-threads";
import type { ThreadContent } from "../layout";

const thread = (threadId: string, rootId = threadId): ThreadContent => ({
  kind: "thread",
  rootId,
  threadId,
});
const idsOf = (kept: readonly ThreadContent[]) => kept.map(({ threadId }) => threadId);
const visit = (...ids: string[]) =>
  ids.reduce<readonly ThreadContent[]>((kept, id) => keepThread(kept, thread(id)), []);

describe("keepThread", () => {
  it("keeps the chats visited last, newest first, up to the cap", () => {
    expect(KEPT_CHATS).toBe(4);
    expect(idsOf(visit("a", "b", "c", "d", "e"))).toEqual(["e", "d", "c", "b"]);
  });

  it("moves a chat visited again to the front, once", () => {
    expect(idsOf(visit("a", "b", "c", "a"))).toEqual(["a", "c", "b"]);
  });

  it("returns the same list on a page that is no chat, and on the same chat", () => {
    const kept = visit("a", "b");
    expect(keepThread(kept, undefined)).toBe(kept);
    expect(keepThread(kept, { kind: "new" })).toBe(kept);
    expect(keepThread(kept, thread("b"))).toBe(kept);
  });

  it("takes the session a chat moved to", () => {
    expect(keepThread(visit("a", "b"), thread("b", "other"))).toEqual([
      thread("b", "other"),
      thread("a"),
    ]);
  });
});

describe("dropClosed", () => {
  it("lets go of a chat that is archived or removed, but not of the one on screen", () => {
    const kept = visit("a", "b", "c");
    expect(idsOf(dropClosed(kept, new Set(["a"]), "c"))).toEqual(["c", "a"]);
    expect(idsOf(dropClosed(kept, new Set(["a"]), undefined))).toEqual(["a"]);
  });

  it("returns the same list when every chat is open", () => {
    const kept = visit("a", "b");
    expect(dropClosed(kept, new Set(["a", "b"]), undefined)).toBe(kept);
  });
});
