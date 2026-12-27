import { afterEach, describe, expect, it, vi } from "vitest";
import { createRowGrowth } from "../row-growth";

/** A chat card whose view starts at 100, and what its own `scrollBy` was called with. */
function card() {
  const scroller = document.createElement("div");
  const real = vi.fn<(options?: ScrollToOptions | number) => void>();
  scroller.scrollBy = real;
  scroller.getBoundingClientRect = () => DOMRect.fromRect({ y: 100, height: 800 });
  document.body.append(scroller);
  const row = document.createElement("div");
  scroller.append(row);
  const place = (top: number, bottom: number) => {
    row.getBoundingClientRect = () => DOMRect.fromRect({ y: top, height: bottom - top });
  };
  return { scroller, real, row, place };
}

afterEach(() => document.body.replaceChildren());

describe("createRowGrowth", () => {
  it("drops the list's scroll for a row that grew below the view's top", () => {
    const { scroller, real, row, place } = card();
    const growth = createRowGrowth(scroller);
    growth.attach(() => {});
    place(-500, 700);
    expect(growth.itemSize(row)).toBe(1200);
    place(-500, 729);
    expect(growth.itemSize(row)).toBe(1229);
    scroller.scrollBy({ top: 29, behavior: "auto" });
    expect(real).not.toHaveBeenCalled();
  });

  it("keeps the part that is for rows above the view", () => {
    const { scroller, real, row, place } = card();
    const growth = createRowGrowth(scroller);
    const moved = vi.fn<() => void>();
    growth.attach(moved);
    place(-500, 700);
    growth.itemSize(row);
    place(-500, 729);
    growth.itemSize(row);
    scroller.scrollBy({ top: 69, behavior: "auto" });
    expect(real).toHaveBeenCalledExactlyOnceWith({ top: 40, behavior: "auto" });
    expect(moved).toHaveBeenCalledOnce();
  });

  it("leaves the scroll for a first measurement, and for a row above the view, alone", () => {
    const { scroller, real, row, place } = card();
    const growth = createRowGrowth(scroller);
    growth.attach(() => {});
    place(-500, -300);
    growth.itemSize(row);
    scroller.scrollBy({ top: 80 });
    place(-500, -250);
    growth.itemSize(row);
    scroller.scrollBy({ top: 50 });
    expect(real.mock.calls).toEqual([[{ top: 80 }], [{ top: 50 }]]);
  });

  it("does not hold a growth the list never scrolled for against a later scroll", async () => {
    const { scroller, real, row, place } = card();
    const growth = createRowGrowth(scroller);
    const detach = growth.attach(() => {});
    place(-500, 700);
    growth.itemSize(row);
    place(-500, 729);
    growth.itemSize(row);
    await Promise.resolve();
    scroller.scrollBy({ top: 29 });
    expect(real).toHaveBeenCalledExactlyOnceWith({ top: 29 });
    detach();
    expect(scroller.scrollBy).toBe(real);
  });
});
