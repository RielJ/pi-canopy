import {
  defaultRunSettingsView,
  type RunSettingsView,
} from "@pi-canopy/shared/settings/run-settings";
import { describe, expect, it } from "vitest";
import {
  draftOf,
  hasRunningTurn,
  modelKey,
  modelOptions,
  modelShortName,
  settingsPatch,
  submitPlan,
  type RunSettingsThread,
} from "../run-settings";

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

  it("never sends the model or thinking level: the composer's model chip owns them", () => {
    const before = thread({ model: { provider: "anthropic", id: "opus" }, thinkingLevel: "high" });
    const draft = { ...draftOf(before), buildExecution: "off_queue" as const };
    // The chip changed the model and thinking level while the panel was open.
    const after = thread({ model: { provider: "openai", id: "gpt-5" }, thinkingLevel: null });
    const body = settingsPatch(after, draft);
    expect(body).toEqual({ settings: { buildExecution: "off_queue" } });
  });

  it("trims extra instructions before comparing", () => {
    const current = thread({ extraInstructions: "Be brief." });
    expect(
      settingsPatch(current, { ...draftOf(current), extraInstructions: "  Be brief.  " }),
    ).toBeUndefined();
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
      settingsPatch(current, { ...draftOf(current), autoComplete: true, needsYouMode: "ask_user" }),
    ).toEqual({ settings: { autoComplete: true, needsYouMode: "ask_user" } });
  });
});

describe("modelKey", () => {
  it("joins provider and id", () => {
    expect(modelKey({ provider: "openrouter", id: "google/gemini-3" })).toBe(
      "openrouter/google/gemini-3",
    );
  });
});

const LISTED = [
  {
    provider: "anthropic",
    id: "claude-opus-4-5",
    name: "Claude Opus 4.5",
    shortName: "opus-4-5",
    thinkingLevels: ["off", "low", "high"],
  },
];

describe("modelShortName", () => {
  it("uses the listed short name, else drops claude- like the server", () => {
    expect(modelShortName({ provider: "anthropic", id: "claude-opus-4-5" }, LISTED)).toBe(
      "opus-4-5",
    );
    expect(modelShortName({ provider: "anthropic", id: "claude-haiku-4" }, [])).toBe("haiku-4");
    expect(modelShortName({ provider: "openai", id: "gpt-5" }, [])).toBe("gpt-5");
  });
});

describe("modelOptions", () => {
  it("lists the models, and puts an unlisted current model first", () => {
    expect(modelOptions(null, LISTED).map((o) => o.key)).toEqual(["anthropic/claude-opus-4-5"]);
    expect(
      modelOptions({ provider: "openai", id: "gpt-5" }, LISTED).map((o) => [o.key, o.label]),
    ).toEqual([
      ["openai/gpt-5", "gpt-5"],
      ["anthropic/claude-opus-4-5", "Claude Opus 4.5"],
    ]);
  });
});

describe("hasRunningTurn", () => {
  it("is true only while a turn runs", () => {
    expect(hasRunningTurn({ kind: "discussing" })).toBe(true);
    expect(hasRunningTurn({ kind: "building" })).toBe(true);
    expect(hasRunningTurn({ kind: "idle" })).toBe(false);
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
      // Canopy starts it later; "Start." is refused while a dependency is open.
      { kind: "waiting_on_sibling" },
    ] as const) {
      expect(submitPlan({ ...current, status }, draft)).toEqual({
        kind: "save",
        body: { mode: "build" },
      });
    }
  });
});
