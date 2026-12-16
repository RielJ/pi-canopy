import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useRequestId } from "../use-request-id";

describe("useRequestId", () => {
  it("reuses the id for the same values and makes a new one when they change", () => {
    const { result } = renderHook(() => useRequestId());
    const first = result.current({ a: 1 });
    expect(result.current({ a: 1 })).toBe(first);
    expect(result.current({ a: 2 })).not.toBe(first);
  });

  it("returns an id for undefined values on the first call", () => {
    const { result } = renderHook(() => useRequestId());
    const id = result.current(undefined);
    expect(id).toEqual(expect.any(String));
    expect(result.current(undefined)).toBe(id);
  });
});
