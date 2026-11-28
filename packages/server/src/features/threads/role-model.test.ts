import type { ModelRef, RunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import { defaultRunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import { type ThreadDoc, ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import { describe, expect, it } from "vitest";
import { roleModel, roleTier } from "./role-model";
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

const feature = { featureOf: "driver" };
const headLed = { featureOf: "driver", lead: "head" as const };

describe("roleTier (K9)", () => {
  it("gives heads the large size and Build nodes the mid size", () => {
    expect(roleTier({ kind: "head", mode: "discuss" }, feature)).toBe("large");
    expect(roleTier({ kind: "fork", mode: "build" }, feature)).toBe("mid");
  });

  it("lets the plan node pick a Build node's size", () => {
    expect(roleTier({ kind: "fork", mode: "build", modelTier: "large" }, feature)).toBe("large");
    expect(roleTier({ kind: "fork", mode: "build", modelTier: "small" }, feature)).toBe("small");
  });

  it("gives a HEAD-led tree's area sub-head the large size, other Discuss nodes none", () => {
    expect(roleTier({ kind: "fork", mode: "discuss" }, headLed)).toBe("large");
    // A launched plan's Discuss node is a side quest, and it leads its area all the same.
    expect(roleTier({ kind: "side_quest", mode: "discuss" }, headLed)).toBe("large");
    expect(roleTier({ kind: "fork", mode: "discuss" }, feature)).toBeUndefined();
  });

  it("has no role outside a feature tree", () => {
    expect(roleTier({ kind: "head", mode: "discuss" }, {})).toBeUndefined();
    expect(roleTier({ kind: "fork", mode: "build" }, undefined)).toBeUndefined();
  });
});

const large: ModelRef = { provider: "p", id: "large" };
const mid: ModelRef = { provider: "p", id: "mid" };
const projectDefault: ModelRef = { provider: "p", id: "default" };

describe("roleModel", () => {
  it("keeps the usual settings for a size that is not configured", () => {
    const thread = { kind: "fork" as const, mode: "build" as const };
    expect(roleModel({ thread, root: feature, models: { large } })).toBeUndefined();
    expect(roleModel({ thread, root: feature, models: { mid } })).toEqual(mid);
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

  const root = doc({ kind: "head", parentId: null, mode: "discuss", featureOf: "driver" });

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
