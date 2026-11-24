import {
  defaultRunSettingsView,
  type RunSettingsView,
} from "@pi-canopy/shared/threads/run-settings";
import { describe, expect, it } from "vitest";
import {
  draftOf,
  modelKey,
  settingsPatch,
  submitPlan,
  type RunSettingsThread,
} from "./run-settings";

function thread(settings: Partial<RunSettingsView> = {}): RunSettingsThread {
  return { mode: "discuss", settings: { ...defaultRunSettingsView(), ...settings } };
}

describe("settingsPatch", () => {
  it("is undefined when nothing changed", () => {
    const current = thread({ model: { provider: "anthropic", id: "opus" } });
    expect(settingsPatch(current, draftOf(current))).toBeUndefined();
  });

  it("sends only the changed fields, mode beside the settings", () => {
    const current = thread();
    expect(
      settingsPatch(current, { ...draftOf(current), mode: "build", buildExecution: "off_queue" }),
    ).toEqual({ mode: "build", settings: { buildExecution: "off_queue" } });
  });

  it("compares models by provider and id, not identity", () => {
    const current = thread({ model: { provider: "anthropic", id: "opus" } });
    const same = { ...draftOf(current), model: { provider: "anthropic", id: "opus" } };
    expect(settingsPatch(current, same)).toBeUndefined();
    const other = { ...draftOf(current), model: { provider: "openai", id: "opus" } };
    expect(settingsPatch(current, other)).toEqual({
      settings: { model: { provider: "openai", id: "opus" } },
    });
  });

  it("clears the thinking level with null and trims extra instructions", () => {
    const current = thread({ thinkingLevel: "high", extraInstructions: "Be brief." });
    expect(
      settingsPatch(current, {
        ...draftOf(current),
        thinkingLevel: null,
        extraInstructions: "  Be brief.  ",
      }),
    ).toEqual({ settings: { thinkingLevel: null } });
  });

  it("sends null when the extra instructions are emptied", () => {
    const current = thread({ extraInstructions: "Be brief." });
    expect(settingsPatch(current, { ...draftOf(current), extraInstructions: " " })).toEqual({
      settings: { extraInstructions: null },
    });
  });

  it("sends auto-complete and needs-you changes", () => {
    const current = thread();
    expect(
      settingsPatch(current, { ...draftOf(current), autoComplete: true, needsYouMode: "text" }),
    ).toEqual({ settings: { autoComplete: true, needsYouMode: "text" } });
  });
});

describe("modelKey", () => {
  it("joins provider and id", () => {
    expect(modelKey({ provider: "openrouter", id: "google/gemini-3" })).toBe(
      "openrouter/google/gemini-3",
    );
  });
});

describe("submitPlan", () => {
  const idle = { kind: "idle" } as const;

  it("is nothing to do when nothing changed and Build isn't selected", () => {
    const current = thread();
    expect(submitPlan({ ...current, status: idle }, draftOf(current))).toEqual({ kind: "none" });
  });

  it("saves the changes when Build isn't selected", () => {
    const current = thread();
    expect(
      submitPlan({ ...current, status: idle }, { ...draftOf(current), autoComplete: true }),
    ).toEqual({ kind: "save", body: { settings: { autoComplete: true } } });
  });

  it("starts a build on an idle thread with Build selected, the PATCH without the mode", () => {
    const current = thread();
    expect(
      submitPlan(
        { ...current, status: idle },
        { ...draftOf(current), mode: "build", buildExecution: "off_queue" },
      ),
    ).toEqual({ kind: "startBuild", body: { settings: { buildExecution: "off_queue" } } });
  });

  it("starts a build with no PATCH when only the phase changed, or nothing did", () => {
    const current = thread();
    expect(
      submitPlan({ ...current, status: idle }, { ...draftOf(current), mode: "build" }),
    ).toEqual({ kind: "startBuild", body: undefined });
    const building = { ...current, mode: "build" as const };
    expect(submitPlan({ ...building, status: idle }, draftOf(building))).toEqual({
      kind: "startBuild",
      body: undefined,
    });
  });

  it("only saves when the thread isn't idle", () => {
    const current = thread();
    const draft = { ...draftOf(current), mode: "build" as const };
    for (const status of [
      { kind: "building" },
      { kind: "queued", position: 1 },
      { kind: "needs_you", cause: "ask_user" },
      { kind: "ready" },
    ] as const) {
      expect(submitPlan({ ...current, status }, draft)).toEqual({
        kind: "save",
        body: { mode: "build" },
      });
    }
  });
});
