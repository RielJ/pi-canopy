import { describe, expect, it } from "vitest";
import {
  OUTSIDE_READ_REQUEST_KIND,
  OutsideReadDecisionSchema,
  OutsideReadRequestDetailsSchema,
} from "../outside-read";

describe("outside-read tool result details", () => {
  it("parses the details the server puts on the tool result", () => {
    const details = { kind: OUTSIDE_READ_REQUEST_KIND, path: "../x/a.txt", dir: "/home/x" };
    expect(OutsideReadRequestDetailsSchema.parse(details)).toEqual(details);
  });

  it("rejects another kind and a relative folder", () => {
    const base = { kind: OUTSIDE_READ_REQUEST_KIND, path: "a", dir: "/x" };
    expect(OutsideReadRequestDetailsSchema.safeParse({ ...base, kind: "other" }).success).toBe(
      false,
    );
    expect(OutsideReadRequestDetailsSchema.safeParse({ ...base, dir: "x" }).success).toBe(false);
  });

  it("knows allow and deny", () => {
    expect(OutsideReadDecisionSchema.options).toEqual(["allow", "deny"]);
  });
});
