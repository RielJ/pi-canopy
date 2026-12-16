import { describe, expect, it } from "vitest";
import { runsOnPi } from "../node-id";

describe("runsOnPi", () => {
  it("is true for a pt_ and a uuid", () => {
    expect(runsOnPi("pt_3f2a9c1e-0b7d-4e55-9a10-6c2d8e4f7b13")).toBe(true);
  });

  it.each(["84a3", "12345", "pt_", "pt_not-a-uuid", "xpt_3f2a9c1e-0b7d-4e55-9a10-6c2d8e4f7b13"])(
    "is false for %j",
    (id) => {
      expect(runsOnPi(id)).toBe(false);
    },
  );
});
