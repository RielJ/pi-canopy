import { type ThreadDoc, ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import { describe, expect, it } from "vitest";
import { liveTrees } from "./tree-upkeep-service";

function head(id: string, fields: Partial<ThreadDoc>): { id: string; doc: ThreadDoc } {
  const doc = ThreadDocSchema.parse({
    kind: "head",
    title: id,
    rootId: id,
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
    ...fields,
  });
  return { id, doc };
}

const repo = { path: "/code", baseBranch: "canopy/feat-x", baseSha: "abc1234" };

describe("liveTrees (U4b)", () => {
  it("lists feature roots with a repo that are not archived", () => {
    const threads = [
      head("1", { featureOf: "9", featureBranch: "canopy/feat-x", featureBase: "main", repo }),
      head("2", {
        featureOf: "9",
        featureBranch: "canopy/feat-y",
        featureBase: "main",
        repo,
        archived: true,
      }),
      head("3", { repo }),
    ];
    const projection = {
      threads: () => threads,
      thread: (id: string) => threads.find((thread) => thread.id === id),
    };
    expect(liveTrees(projection)).toEqual([
      { rootId: "1", target: { repoPath: "/code", branch: "canopy/feat-x" }, base: "main" },
    ]);
  });
});
