import { describe, expect, it } from "vitest";
import { APP_NAME } from "@/app/app-name";

describe("APP_NAME", () => {
  it("is pi-canopy", () => {
    expect(APP_NAME).toBe("pi-canopy");
  });
});
