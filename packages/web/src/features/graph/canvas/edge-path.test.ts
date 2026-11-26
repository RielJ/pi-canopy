import { describe, expect, it } from "vitest";
import { routePath } from "./edge-path";

describe("routePath", () => {
  it("draws a straight route as one line", () => {
    expect(
      routePath([
        { x: 10, y: 0 },
        { x: 10, y: 50 },
      ]),
    ).toBe("M 10 0 L 10 50");
  });

  it("rounds each bend of an orthogonal route", () => {
    const path = routePath([
      { x: 0, y: 0 },
      { x: 0, y: 40 },
      { x: 100, y: 40 },
      { x: 100, y: 80 },
    ]);
    expect(path).toBe("M 0 0 L 0 32 Q 0 40 8 40 L 92 40 Q 100 40 100 48 L 100 80");
  });

  it("shrinks a corner to half its shorter run", () => {
    const path = routePath([
      { x: 0, y: 0 },
      { x: 0, y: 6 },
      { x: 50, y: 6 },
    ]);
    expect(path).toBe("M 0 0 L 0 3 Q 0 6 3 6 L 50 6");
  });

  it("draws nothing for an empty route", () => {
    expect(routePath([])).toBe("");
  });
});
