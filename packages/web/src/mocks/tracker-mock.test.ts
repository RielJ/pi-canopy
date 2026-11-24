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

  it("shows every short id in one form, never a cut slug", () => {
    // Real thread ids are conversation numbers, so a short id is never a slug like "improve-ru".
    // The mock's ids are slugs; it shows them as 4-hex hashes like the fixtures' "c18f".
    const rows = mockTrackerRows({ threads, roots });
    const bad = rows.filter((row) => !/^[0-9a-f]{4}$/.test(row.shortId)).map((row) => row.shortId);
    expect(bad).toEqual([]);
    expect(new Set(rows.map((row) => row.shortId)).size).toBe(rows.length);
    const waits = rows.flatMap((row) => row.waitsOn);
    expect(waits.length).toBeGreaterThan(0);
    for (const shortId of waits) expect(rows.some((row) => row.shortId === shortId)).toBe(true);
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
