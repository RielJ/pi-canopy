import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { describe, expect, it } from "vitest";
import { createMaskingExtension, maskingEnabledFromEnv } from "./masking-extension";

const noLog = { step: () => {}, writeFailed: () => {}, blocked: () => {} };

describe("maskingEnabledFromEnv", () => {
  it("is on unless PI_CANOPY_MASKING is off", () => {
    expect(maskingEnabledFromEnv({})).toBe(true);
    expect(maskingEnabledFromEnv({ PI_CANOPY_MASKING: "on" })).toBe(true);
    expect(maskingEnabledFromEnv({ PI_CANOPY_MASKING: " OFF " })).toBe(false);
  });
});

describe("createMaskingExtension", () => {
  it("installs the cold-request trigger and the placeholder guard", () => {
    const { extension } = createMaskingExtension({
      conversation: async () => undefined,
      context: BACKGROUND_CONTEXT,
      log: noLog,
    });
    const tasks = (extension.hooks ?? []).map((registration) => registration.task);
    expect(tasks).toEqual(["pi.generation", "pi.tool"]);
  });
});
