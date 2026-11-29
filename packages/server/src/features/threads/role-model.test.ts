import type { ModelRef, RunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import { defaultRunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import { type ThreadDoc, ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import { describe, expect, it } from "vitest";
import { roleModel, roleTier, setMode } from "./role-model";
import { effectiveSettings, runSettingsDefaults } from "./run-settings";

const ROOT = "root";

function doc(fields: Partial<ThreadDoc>): ThreadDoc {
  return ThreadDocSchema.parse({
    kind: "fork",
    title: "node",
    rootId: ROOT,
    parentId: ROOT,
    forkGroupId: null,
    anchorEntryId: null,
    brief: null,
    mode: "build",
    lifecycle: "active",
    archived: false,
    dependsOn: [],
    summary: null,
    dropReason: null,
    createdAt: 0,
    ...fields,
  });
}

describe("roleTier (K9, tree-roles FR-RL1)", () => {
  it("gives the HEAD the large size and Build nodes the mid size", () => {
    expect(roleTier("feature_head", undefined)).toBe("large");
    expect(roleTier("feature_build", undefined)).toBe("mid");
  });

  it("lets the plan node pick a Build node's size", () => {
    expect(roleTier("feature_build", "large")).toBe("large");
    expect(roleTier("feature_build", "small")).toBe("small");
  });

  it("gives a sub-head the large size and a helper only its plan's size", () => {
    expect(roleTier("sub_head", undefined)).toBe("large");
    expect(roleTier("helper", undefined)).toBeUndefined();
    expect(roleTier("helper", "small")).toBe("small");
  });

  it("has no size outside a HEAD-led tree", () => {
    expect(roleTier("plain_root", undefined)).toBeUndefined();
    expect(roleTier("plain_build", "large")).toBeUndefined();
    expect(roleTier("driver", undefined)).toBeUndefined();
  });
});

const large: ModelRef = { provider: "p", id: "large" };
const mid: ModelRef = { provider: "p", id: "mid" };
const projectDefault: ModelRef = { provider: "p", id: "default" };

describe("roleModel", () => {
  it("keeps the usual settings for a size that is not configured", () => {
    const input = { role: "feature_build" as const, modelTier: undefined };
    expect(roleModel({ ...input, models: { large } })).toBeUndefined();
    expect(roleModel({ ...input, models: { mid } })).toEqual(mid);
  });
});

describe("effectiveSettings with role models", () => {
  const base = (): RunSettingsView => ({ ...defaultRunSettingsView(), model: projectDefault });

  function settingsOf(node: ThreadDoc, root: ThreadDoc): RunSettingsView {
    const docs = new Map([
      [ROOT, { doc: root }],
      ["node", { doc: node }],
    ]);
    const defaults = runSettingsDefaults({
      base,
      defaultModels: undefined,
      roleModels: () => ({ large, mid }),
    });
    return effectiveSettings({ thread: (id) => docs.get(id) }, { doc: node }, defaults);
  }

  const root = doc({ kind: "head", parentId: null, mode: "discuss", lead: "head" });

  it("puts the role's model above the root's and the project's", () => {
    const rootWithModel = { ...root, settings: { model: { provider: "p", id: "root" } } };
    expect(settingsOf(doc({}), rootWithModel).model).toEqual(mid);
  });

  it("lets the thread's own model win", () => {
    const own = { provider: "p", id: "own" };
    expect(settingsOf(doc({ settings: { model: own } }), root).model).toEqual(own);
  });

  it("leaves a thread outside a feature tree on the project's default", () => {
    const plainRoot = doc({ kind: "head", parentId: null, mode: "discuss" });
    expect(settingsOf(doc({}), plainRoot).model).toEqual(projectDefault);
  });
});

describe("setMode (tree-roles FR-SH3)", () => {
  const head = doc({ kind: "head", parentId: null, mode: "discuss", lead: "head" });
  const lookup = (id: string) => (id === ROOT ? head : undefined);

  it("drops the plan's model size when the new mode changes the role", () => {
    // A plan-launched Build node picked "small"; as a sub-head it plans and judges.
    const row = doc({ planId: "p1", modelTier: "small" });
    setMode(row, "discuss", lookup);
    expect(row.mode).toBe("discuss");
    expect(row.modelTier).toBeUndefined();
    expect(roleTier("sub_head", row.modelTier)).toBe("large");
  });

  it("keeps it when the role stays the same", () => {
    const row = doc({ mode: "build", modelTier: "small" });
    setMode(row, "build", lookup);
    expect(row.modelTier).toBe("small");
  });
});
