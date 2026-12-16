import { describe, expect, it } from "vitest";
import { contractRoutes, ListRowsQuerySchema, ListRowsResponseSchema } from "../endpoints";

describe("contractRoutes", () => {
  const entries = Object.entries(contractRoutes);

  it("has unique method + path pairs", () => {
    const seen = entries.map(([, r]) => `${r.method} ${r.path}`);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("gives every mutating route a body", () => {
    const missing = entries.filter(([, r]) => r.method !== "GET" && !("body" in r)).map(([n]) => n);
    expect(missing).toEqual([]);
  });

  it("declares GET /threads/:id/rows with a `before` key", () => {
    expect(contractRoutes.listRows.method).toBe("GET");
    expect(contractRoutes.listRows.path).toBe("/threads/:id/rows");
    expect(ListRowsQuerySchema.parse({ before: "a:1" }).before).toBe("a:1");
    expect(ListRowsQuerySchema.parse({}).limit).toBe(50);
    expect(ListRowsQuerySchema.safeParse({ limit: 0 }).success).toBe(false);
    expect(ListRowsResponseSchema.safeParse({ rows: [] }).success).toBe(false);
  });

  it("marks deferred routes and leaves built ones unmarked", () => {
    const deferredNames = entries.filter(([, r]) => "deferred" in r).map(([n]) => n);
    expect(deferredNames.length).toBeGreaterThan(0);
    expect(deferredNames).toContain("split");
    expect(contractRoutes.listRows).not.toHaveProperty("deferred");
  });

  it("drops the routes Q13 removes", () => {
    const names = Object.keys(contractRoutes);
    for (const dropped of ["graph", "next", "listPlans", "listEntries", "threadStats"]) {
      expect(names).not.toContain(dropped);
    }
  });
});
