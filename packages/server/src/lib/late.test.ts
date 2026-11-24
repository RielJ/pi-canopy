import { describe, expect, it } from "vitest";
import { late } from "./late";

describe("late", () => {
  it("throws a named not-ready error when read before set", () => {
    const cell = late<number>("threads projection");
    expect(() => cell.get()).toThrow(
      "threads projection is not ready: read before the Harness opened",
    );
    expect(cell.peek()).toBeUndefined();
  });

  it("returns the value once set", () => {
    const cell = late<{ id: string }>("plans");
    const value = { id: "a" };
    cell.set(value);
    expect(cell.get()).toBe(value);
    expect(cell.peek()).toBe(value);
  });

  it("keeps a falsy value", () => {
    const cell = late<number>("count");
    cell.set(0);
    expect(cell.get()).toBe(0);
  });

  it("refuses a second set and keeps the first value", () => {
    const cell = late<string>("feature merge");
    cell.set("first");
    expect(() => cell.set("second")).toThrow("feature merge is already set");
    expect(cell.get()).toBe("first");
  });
});
