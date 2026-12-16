import { describe, expect, it } from "vitest";
import {
  GlobalSettingsSchema,
  ProjectSettingsSchema,
  RunCommandSchema,
  skillMode,
  withRunCommand,
} from "../settings";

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

describe("run commands", () => {
  it("defaults to none and adds an argv once", () => {
    expect(ProjectSettingsSchema.parse(project).runCommands).toEqual([]);
    const once = withRunCommand([], ["pnpm", "test"]);
    expect(withRunCommand(once, ["pnpm", "test"])).toEqual([["pnpm", "test"]]);
    expect(withRunCommand(once, ["pnpm", "lint"])).toEqual([
      ["pnpm", "test"],
      ["pnpm", "lint"],
    ]);
  });

  it("rejects an empty argv, an empty token and a NUL byte", () => {
    expect(RunCommandSchema.safeParse([]).success).toBe(false);
    expect(RunCommandSchema.safeParse(["pnpm", ""]).success).toBe(false);
    expect(RunCommandSchema.safeParse(["pnpm", "a\0b"]).success).toBe(false);
  });
});
