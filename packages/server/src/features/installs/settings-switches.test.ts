import {
  GlobalSettingsSchema,
  ProjectSettingsSchema,
  type GlobalSettings,
  type ProjectSettings,
} from "@pi-canopy/shared/projects/settings";
import { describe, expect, it } from "vitest";
import { settingsSwitches, type SwitchSettings } from "./settings-switches";

function fakeService(project: Partial<ProjectSettings> = {}, global: Partial<GlobalSettings> = {}) {
  const state = {
    project: ProjectSettingsSchema.parse({ name: "demo", baseBranch: "main", ...project }),
    global: GlobalSettingsSchema.parse(global),
    projectWrites: 0,
    globalWrites: 0,
  };
  const service: SwitchSettings = {
    projectSettings: async (id) => (id === "p1" ? state.project : undefined),
    putProjectSettings: async (id, settings) => {
      if (id !== "p1") return { kind: "not_found", message: `No project ${id}` };
      state.project = settings;
      state.projectWrites += 1;
      return { kind: "ok" };
    },
    globalSettings: async () => state.global,
    putGlobalSettings: async (settings) => {
      state.global = settings;
      state.globalWrites += 1;
      return settings;
    },
  };
  return { state, switches: settingsSwitches(() => service) };
}

const project = { scope: "project", projectId: "p1" } as const;
const global = { scope: "global" } as const;

describe("settingsSwitches", () => {
  it("writes a project skill switch and keeps the other settings", async () => {
    const { state, switches } = fakeService({ skills: { keep: true }, buildLimit: 2 });
    await switches.setSkill({ target: project, name: "lint", enabled: false });
    expect(state.project.skills).toEqual({ keep: true, lint: false });
    expect(state.project.buildLimit).toBe(2);
  });

  it("deletes the key for enabled: undefined", async () => {
    const { state, switches } = fakeService({}, { extensions: { a: true, b: false } });
    await switches.setExtension({ target: global, id: "a", enabled: undefined });
    expect(state.global.extensions).toEqual({ b: false });
  });

  it("reads an extension switch per scope", async () => {
    const { switches } = fakeService({ extensions: { x: true } }, { extensions: { x: false } });
    expect(await switches.getExtension({ target: project, id: "x" })).toBe(true);
    expect(await switches.getExtension({ target: global, id: "x" })).toBe(false);
    expect(await switches.getExtension({ target: global, id: "none" })).toBeUndefined();
  });

  it("skips the write when the value is already set", async () => {
    const { state, switches } = fakeService({ skills: { lint: false } });
    await switches.setSkill({ target: project, name: "lint", enabled: false });
    await switches.setSkill({ target: global, name: "gone", enabled: undefined });
    expect(state.projectWrites).toBe(0);
    expect(state.globalWrites).toBe(0);
  });

  it("throws for an unknown project", async () => {
    const { switches } = fakeService();
    const target = { scope: "project", projectId: "nope" } as const;
    await expect(switches.setSkill({ target, name: "x", enabled: false })).rejects.toThrow(
      "No such project: nope",
    );
  });
});
