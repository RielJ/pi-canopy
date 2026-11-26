import { describe, expect, it } from "vitest";
import { GlobalSettingsSchema, ProjectSettingsSchema, skillMode } from "./settings";

const project = { name: "pi-chat", baseBranch: "main" };

describe("skill modes", () => {
  it("reads a switch written before modes: true is auto, false is off", () => {
    const parsed = GlobalSettingsSchema.parse({ skills: { tdd: true, design: false } });
    expect(parsed.skills).toEqual({ tdd: "auto", design: "off" });
  });

  it("keeps a stored mode and rejects an unknown one", () => {
    expect(ProjectSettingsSchema.parse({ ...project, skills: { tdd: "manual" } }).skills).toEqual({
      tdd: "manual",
    });
    expect(ProjectSettingsSchema.safeParse({ ...project, skills: { tdd: "always" } }).success).toBe(
      false,
    );
  });

  it("takes the project mode, else the global one, else manual", () => {
    const global = { skills: { tdd: "auto", design: "off" } } as const;
    const own = { skills: { tdd: "off" } } as const;
    expect(skillMode({ name: "tdd", global, project: own })).toBe("off");
    expect(skillMode({ name: "design", global, project: own })).toBe("off");
    expect(skillMode({ name: "design", global })).toBe("off");
    expect(skillMode({ name: "fresh", global, project: own })).toBe("manual");
  });
});
