import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { describe, expect, it } from "vitest";
import { featureBaseOf } from "./feature-base";

const FEATURE = "canopy/feat-paging";

function doc(overrides: Partial<ThreadDoc>): ThreadDoc {
  return {
    kind: "head",
    title: "t",
    rootId: "r",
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
    ...overrides,
  };
}

const repo = (baseBranch: string) => ({ path: "/code", baseBranch, baseSha: "abc1234" });

describe("featureBaseOf", () => {
  const improve = doc({ rootId: "improve", repo: repo("main") });
  const driver = doc({ kind: "side_quest", rootId: "improve", parentId: "improve" });
  const threads: Record<string, ThreadDoc> = { improve, driver };
  const thread = (id: string) => threads[id];

  it("uses featureBase when the root has one", () => {
    const root = doc({ featureBranch: FEATURE, featureBase: "develop", repo: repo(FEATURE) });
    expect(featureBaseOf(root, thread)).toBe("develop");
  });

  it("falls back to the driver's Improve root for roots launched before featureBase", () => {
    const root = doc({ featureBranch: FEATURE, featureOf: "driver", repo: repo(FEATURE) });
    expect(featureBaseOf(root, thread)).toBe("main");
  });

  it("is undefined when the only base left is the feature branch itself", () => {
    const root = doc({ featureBranch: FEATURE, featureOf: "gone", repo: repo(FEATURE) });
    expect(featureBaseOf(root, thread)).toBeUndefined();
  });
});
