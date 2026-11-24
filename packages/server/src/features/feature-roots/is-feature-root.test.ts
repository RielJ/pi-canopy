import { ThreadDocSchema, type ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { describe, expect, it } from "vitest";
import { isFeatureRoot } from "./is-feature-root";

const head: ThreadDoc = ThreadDocSchema.parse({
  kind: "head",
  title: "Login",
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
  createdAt: 0,
});

describe("isFeatureRoot (F43)", () => {
  it("needs a HEAD with both featureOf and featureBranch", () => {
    const both = { featureOf: "42", featureBranch: "canopy/feat-login" };
    expect(isFeatureRoot({ ...head, ...both })).toBe(true);
    expect(isFeatureRoot({ ...head, featureBranch: both.featureBranch })).toBe(false);
    expect(isFeatureRoot({ ...head, featureOf: both.featureOf })).toBe(false);
    expect(isFeatureRoot(head)).toBe(false);
    expect(isFeatureRoot({ ...head, ...both, kind: "fork" })).toBe(false);
  });
});
