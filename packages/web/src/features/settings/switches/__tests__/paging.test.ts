import { describe, expect, it } from "vitest";
import { pageOf } from "../paging";

const items = Array.from({ length: 45 }, (_, i) => i + 1);

describe("pageOf", () => {
  it("cuts one page and says where it sits", () => {
    expect(pageOf({ items, page: 0, size: 20 })).toEqual({
      items: items.slice(0, 20),
      page: 0,
      pageCount: 3,
      first: 1,
      last: 20,
      total: 45,
    });
    const end = pageOf({ items, page: 2, size: 20 });
    expect(end.items).toEqual([41, 42, 43, 44, 45]);
    expect([end.first, end.last]).toEqual([41, 45]);
  });

  it("clamps a page past the end, as after an uninstall or a narrower filter", () => {
    const clamped = pageOf({ items: items.slice(0, 21), page: 5, size: 20 });
    expect(clamped.page).toBe(1);
    expect(clamped.items).toEqual([21]);
  });

  it("has one empty page for no items", () => {
    expect(pageOf({ items: [], page: 3, size: 20 })).toEqual({
      items: [],
      page: 0,
      pageCount: 1,
      first: 0,
      last: 0,
      total: 0,
    });
  });
});
