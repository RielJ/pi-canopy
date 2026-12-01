import { describe, expect, it } from "vitest";
import { createApprovalGrants, GRANT_15M_MS } from "./approval-grants";

type Thread = { rootId: string; lifecycle?: string; archived?: boolean; deletedAt?: number };

function setup(threads: Record<string, Thread>) {
  let now = 1_000;
  const grants = createApprovalGrants({
    thread: (id) => threads[id],
    now: () => now,
  });
  return { grants, advance: (ms: number) => (now += ms) };
}

describe("approval grants", () => {
  const tree = { a: { rootId: "r" }, b: { rootId: "r" }, r: { rootId: "r" }, x: { rootId: "q" } };

  it("covers the same tool in every thread of the tree, and nothing else", () => {
    const { grants } = setup(tree);
    grants.grant({ threadId: "a", tool: "edit", grant: "untilDone" });
    expect(grants.covers({ threadId: "b", tool: "edit" })).toBe(true);
    expect(grants.covers({ threadId: "r", tool: "edit" })).toBe(true);
    expect(grants.covers({ threadId: "a", tool: "bash" })).toBe(false);
    expect(grants.covers({ threadId: "x", tool: "edit" })).toBe(false);
  });

  it("ends a 15 minute grant after 15 minutes", () => {
    const { grants, advance } = setup(tree);
    grants.grant({ threadId: "a", tool: "bash", grant: "15m" });
    advance(GRANT_15M_MS - 1);
    expect(grants.covers({ threadId: "b", tool: "bash" })).toBe(true);
    advance(1);
    expect(grants.covers({ threadId: "b", tool: "bash" })).toBe(false);
  });

  it("keeps the longer grant when a shorter one follows", () => {
    const { grants, advance } = setup(tree);
    grants.grant({ threadId: "a", tool: "edit", grant: "untilDone" });
    grants.grant({ threadId: "a", tool: "edit", grant: "15m" });
    advance(GRANT_15M_MS);
    expect(grants.covers({ threadId: "a", tool: "edit" })).toBe(true);
  });

  it.each([{ lifecycle: "completed" }, { lifecycle: "dropped" }, { deletedAt: 5 }])(
    "ends an until-done grant once the root is done: %o",
    (done) => {
      const threads: Record<string, Thread> = { ...tree };
      const { grants } = setup(threads);
      grants.grant({ threadId: "a", tool: "edit", grant: "untilDone" });
      threads.r = { rootId: "r", ...done };
      expect(grants.covers({ threadId: "b", tool: "edit" })).toBe(false);
    },
  );

  it("ends an until-done grant once the root is archived, for good", () => {
    const threads: Record<string, Thread> = { ...tree, r: { rootId: "r" } };
    const { grants } = setup(threads);
    grants.grant({ threadId: "a", tool: "edit", grant: "untilDone" });
    threads.r = { rootId: "r", archived: true };
    expect(grants.covers({ threadId: "a", tool: "edit" })).toBe(false);
    threads.r = { rootId: "r" };
    expect(grants.covers({ threadId: "a", tool: "edit" })).toBe(false);
  });

  it("never covers a one-off tool or an unknown thread", () => {
    const { grants } = setup(tree);
    grants.grant({ threadId: "a", tool: "merge_feature", grant: "untilDone" });
    grants.grant({ threadId: "nope", tool: "edit", grant: "untilDone" });
    expect(grants.covers({ threadId: "a", tool: "merge_feature" })).toBe(false);
    expect(grants.covers({ threadId: "nope", tool: "edit" })).toBe(false);
  });
});
