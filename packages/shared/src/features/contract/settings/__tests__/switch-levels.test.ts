import { describe, expect, it } from "vitest";
import { effectiveDefaultModel, isExtensionEnabled, skillMode } from "../project-settings";

describe("skillMode", () => {
  it("reads the project's mode, else the global one, else manual", () => {
    const global = { skills: { tdd: "auto", design: "off" } } as const;
    const own = { skills: { tdd: "off" } } as const;
    expect(skillMode({ name: "tdd", global, project: own })).toBe("off");
    expect(skillMode({ name: "design", global, project: own })).toBe("off");
    expect(skillMode({ name: "tdd", global })).toBe("auto");
    expect(skillMode({ name: "fresh", global, project: own })).toBe("manual");
  });
});

describe("isExtensionEnabled", () => {
  it("reads the project switch, else the global one, else off", () => {
    const global = { extensions: { a: true, b: true } };
    const own = { extensions: { b: false } };
    expect(isExtensionEnabled({ name: "b", global, project: own })).toBe(false);
    expect(isExtensionEnabled({ name: "a", global, project: own })).toBe(true);
    expect(isExtensionEnabled({ name: "c", global, project: own })).toBe(false);
  });
});

describe("effectiveDefaultModel", () => {
  const model = { provider: "anthropic", id: "claude" };
  const other = { provider: "openai", id: "gpt" };

  it("takes the project default, else the global one, else null", () => {
    expect(
      effectiveDefaultModel({ global: { defaultModel: other }, project: { defaultModel: model } }),
    ).toEqual(model);
    expect(effectiveDefaultModel({ global: { defaultModel: other }, project: {} })).toEqual(other);
    expect(effectiveDefaultModel({ global: {}, project: {} })).toBeNull();
  });
});
