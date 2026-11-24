/** Chat-list rows: short ids, tags and auto-start (W11.1, FR-11a, FR-12a). */
import { defaultRunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import { describe, expect, it } from "vitest";
import { fakeProjection, fakeThread } from "./testing";
import { chatListItem, listThreads } from "./views";

const global = () => defaultRunSettingsView();

describe("chat-list rows", () => {
  // Two roots whose ids share long prefixes across the root boundary.
  const projection = fakeProjection([
    fakeThread("100001", { kind: "head", rootId: "100001", parentId: null }),
    fakeThread("100002", { rootId: "100001", parentId: "100001", tags: ["api"] }),
    fakeThread("200001", { kind: "head", rootId: "200001", parentId: null }),
    fakeThread("100003", {
      rootId: "200001",
      parentId: "200001",
      suggestedTags: ["db"],
      autoStart: true,
    }),
    fakeThread("100004", { rootId: "200001", parentId: "200001", deletedAt: 1 }),
  ]);
  const rows = listThreads(projection, {}, global);
  const byId = new Map(rows.map((row) => [row.id, row]));

  it("gives every live thread a short id unique across all roots", () => {
    const short = Object.fromEntries(rows.map((row) => [row.id, row.shortId]));
    expect(short).toEqual({
      "100001": "100001",
      "100002": "100002",
      "100003": "100003",
      "200001": "2000",
    });
    expect(new Set(Object.values(short)).size).toBe(rows.length);
  });

  it("leaves deleted threads out of the short-id prefixes", () => {
    // 12346 is deleted, so 12345 needs only the minimum 4 characters.
    const only = fakeProjection([
      fakeThread("12345", { kind: "head", rootId: "12345", parentId: null }),
      fakeThread("12346", { rootId: "12345", deletedAt: 1 }),
    ]);
    expect(listThreads(only, {}, global).map((row) => row.shortId)).toEqual(["1234"]);
  });

  it("fills tags, suggested tags and auto-start with defaults for old rows", () => {
    expect(byId.get("100002")).toMatchObject({
      tags: ["api"],
      suggestedTags: [],
      autoStart: false,
    });
    expect(byId.get("100003")).toMatchObject({ tags: [], suggestedTags: ["db"], autoStart: true });
  });

  it("matches one row built alone", () => {
    const thread = projection.thread("100003");
    if (thread === undefined) throw new Error("missing thread");
    expect(chatListItem(projection, thread, global)).toEqual(byId.get("100003"));
  });
});
