import { describe, expect, it } from "vitest";
import { sampleData } from "./fixtures";
import { mockNextRows, mockNextRowsMessage, mockTrackerRows } from "./tracker-mock";

const { threads, roots } = sampleData(Date.UTC(2026, 0, 1));

describe("tracker mock", () => {
  it("lists every unarchived thread with a short id and its root title", () => {
    const rows = mockTrackerRows({ threads, roots });
    expect(rows.length).toBe(threads.filter((t) => !t.archived).length);
    for (const row of rows) {
      expect(row.shortId.length).toBeGreaterThanOrEqual(4);
      expect(row.rootTitle).toBe(roots.find((r) => r.id === row.rootId)?.title);
    }
  });

  it("sorts next rows by group order and scopes them to a root", () => {
    const rows = mockNextRows({ threads });
    const order = ["needs-you", "failed", "behind-dep", "plan", "ready"];
    const ranks = rows.map((r) => order.indexOf(r.group));
    expect(ranks).toEqual(ranks.toSorted((a, b) => a - b));
    const rootId = roots[0]?.id ?? "";
    const scoped = mockNextRowsMessage({ threads, rootId });
    expect(scoped.rootId).toBe(rootId);
    expect(scoped.rows.every((r) => r.rootId === rootId)).toBe(true);
  });
});
