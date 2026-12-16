import { describe, expect, it } from "vitest";
import { ThreadDocSchema } from "../thread-doc";
import {
  applyRunSettingsPatch,
  defaultRunSettingsView,
  type RunSettingsOverrides,
  resolveRunSettings,
} from "../run-settings";

const global = {
  ...defaultRunSettingsView(),
  model: { provider: "anthropic", id: "claude-opus-5-5" },
};

describe("resolveRunSettings (W10.3, §12.3: global → root → thread)", () => {
  it("is the global value for every field with no overrides", () => {
    expect(resolveRunSettings({ global })).toEqual(global);
  });

  it("a root override is the default of a thread without its own", () => {
    const root: RunSettingsOverrides = {
      buildExecution: "off_queue",
      autoComplete: true,
      extraInstructions: "Use pnpm.",
      thinkingLevel: "high",
      needsYouMode: "text",
      model: { provider: "openai-codex", id: "gpt-6-luna" },
    };
    expect(resolveRunSettings({ global, root, thread: {} })).toEqual({
      model: { provider: "openai-codex", id: "gpt-6-luna" },
      thinkingLevel: "high",
      needsYouMode: "text",
      buildExecution: "off_queue",
      autoComplete: true,
      extraInstructions: "Use pnpm.",
    });
  });

  it("a thread override masks the root's, field by field", () => {
    const root: RunSettingsOverrides = { buildExecution: "off_queue", autoComplete: true };
    const thread: RunSettingsOverrides = { buildExecution: "queued", extraInstructions: "Mine." };
    expect(resolveRunSettings({ global, root, thread })).toEqual({
      ...global,
      buildExecution: "queued",
      autoComplete: true,
      extraInstructions: "Mine.",
    });
  });
});

describe("applyRunSettingsPatch", () => {
  it("sets given fields, clears null ones, and leaves undefined ones", () => {
    const before: RunSettingsOverrides = { autoComplete: true, thinkingLevel: "low" };
    expect(
      applyRunSettingsPatch(before, { autoComplete: null, buildExecution: "off_queue" }),
    ).toEqual({ thinkingLevel: "low", buildExecution: "off_queue" });
    expect(before).toEqual({ autoComplete: true, thinkingLevel: "low" });
  });

  it("works from no overrides", () => {
    expect(applyRunSettingsPatch(undefined, { needsYouMode: "text" })).toEqual({
      needsYouMode: "text",
    });
  });
});

describe("ThreadDoc settings", () => {
  const row = {
    kind: "head",
    title: "t",
    rootId: "1",
    parentId: null,
    forkGroupId: null,
    anchorEntryId: null,
    brief: null,
    mode: "discuss",
    lifecycle: "active",
    archived: false,
    dependsOn: [],
    summary: null,
    dropReason: null,
    createdAt: 1,
  };

  it("parses a row stored before settings existed", () => {
    expect(ThreadDocSchema.parse(row).settings).toBeUndefined();
  });

  it("parses stored overrides and refuses a bad value", () => {
    expect(ThreadDocSchema.parse({ ...row, settings: { autoComplete: true } }).settings).toEqual({
      autoComplete: true,
    });
    expect(ThreadDocSchema.safeParse({ ...row, settings: { buildExecution: "now" } }).success).toBe(
      false,
    );
  });
});
