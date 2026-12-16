import { describe, expect, it } from "vitest";
import { skillState, withChange } from "../switches";

describe("skillState", () => {
  it("is manual by default, then global, then the project's own mode", () => {
    expect(skillState({ name: "tdd", global: {} })).toEqual({ mode: "manual", source: "default" });
    expect(skillState({ name: "tdd", global: { tdd: "auto" } })).toEqual({
      mode: "auto",
      source: "global",
    });
    expect(skillState({ name: "tdd", global: { tdd: "auto" }, project: { tdd: "off" } })).toEqual({
      mode: "off",
      source: "project",
    });
  });
});

describe("withChange", () => {
  const settings = { skills: { tdd: "auto" as const }, extensions: { e1: true } };

  it("writes a skill mode and leaves the extensions alone", () => {
    expect(withChange(settings, { kind: "skills", name: "design", value: "off" })).toEqual({
      skills: { tdd: "auto", design: "off" },
      extensions: { e1: true },
    });
  });

  it("removes the key for undefined, so the level above decides", () => {
    expect(withChange(settings, { kind: "skills", name: "tdd", value: undefined }).skills).toEqual(
      {},
    );
    expect(
      withChange(settings, { kind: "extensions", name: "e1", value: undefined }).extensions,
    ).toEqual({});
  });
});
