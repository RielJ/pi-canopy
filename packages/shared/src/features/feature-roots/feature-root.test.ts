import { describe, expect, it } from "vitest";
import { featureMergeBlocker } from "./feature-root";

describe("featureMergeBlocker", () => {
  it("lets a feature merge once every node is completed", () => {
    expect(featureMergeBlocker({ done: 3, total: 3, needsYou: 0 })).toBeUndefined();
  });

  it("waits for nodes that are not completed", () => {
    expect(featureMergeBlocker({ done: 1, total: 3, needsYou: 0 })).toBe("1 of 3 nodes completed.");
  });

  it("names nodes that need you before nodes still running", () => {
    expect(featureMergeBlocker({ done: 1, total: 3, needsYou: 1 })).toBe("1 node needs you.");
    expect(featureMergeBlocker({ done: 0, total: 3, needsYou: 2 })).toBe("2 nodes need you.");
  });

  it("waits while the feature has no nodes", () => {
    expect(featureMergeBlocker({ done: 0, total: 0, needsYou: 0 })).toBe(
      "The feature has no nodes yet.",
    );
  });
});
