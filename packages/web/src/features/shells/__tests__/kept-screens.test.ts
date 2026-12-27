import { describe, expect, it, vi } from "vitest";
import { createKeptScreens } from "../kept-screens";

const screen = () => ({ dispose: vi.fn<() => void>() });

describe("createKeptScreens", () => {
  it("gives a kept screen back once, still usable", () => {
    const kept = createKeptScreens(2);
    const a = screen();
    kept.keep("a", a);
    expect(kept.take("a")).toBe(a);
    expect(kept.take("a")).toBeUndefined();
    kept.clear();
    expect(a.dispose).not.toHaveBeenCalled();
  });

  it("disposes the one left longest ago past the limit", () => {
    const kept = createKeptScreens(2);
    const [a, b, c] = [screen(), screen(), screen()];
    kept.keep("a", a);
    kept.keep("b", b);
    kept.keep("c", c);
    expect(a.dispose).toHaveBeenCalledOnce();
    expect(kept.take("a")).toBeUndefined();
    expect(kept.take("b")).toBe(b);
    expect(kept.take("c")).toBe(c);
  });

  it("disposes the older screen of one shell, and all of them on clear", () => {
    const kept = createKeptScreens(2);
    const [older, newer] = [screen(), screen()];
    kept.keep("a", older);
    kept.keep("a", newer);
    expect(older.dispose).toHaveBeenCalledOnce();
    kept.clear();
    expect(newer.dispose).toHaveBeenCalledOnce();
    expect(kept.take("a")).toBeUndefined();
  });
});
